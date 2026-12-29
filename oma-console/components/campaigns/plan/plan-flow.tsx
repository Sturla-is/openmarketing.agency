/**
 * What a campaign does, as the Plan tab's "What it does": its goal, its main loop on the cards the setup chat showed
 * before it started, then how the loop comes back round. When the drawing first scrolls into view each card lights in
 * turn and each line as the work passes it; then it rests. Opening a card shows the part of the plan it stands for.
 */

"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { Pause, Play, RotateCcw, X } from "lucide-react";

import { agentOf, PlanGraph, toolOf, usePlanLayout, useRoom, type PlanDrawing } from "@/components/campaigns/plan/plan-graph";
import { MarkdownInline } from "@/components/documents/workspace-document";
import type { PlanStep } from "@/lib/campaigns/campaign-plan";
import { approvalsPath, campaignToolsPath } from "@/lib/shared/console-links";
import { GRAPH_WIDTH, graphWidth, isApproval, loopStart, PERSON, planTimeline, stepTools, type PlanFlowStep } from "@/lib/campaigns/plan-flow";

type State = "still" | "armed" | "playing" | "paused";
type Run = "waiting" | "playing" | "paused" | "done";

const calmQuery = "(prefers-reduced-motion: reduce)";
function subscribeCalm(change: () => void) {
  const query = window.matchMedia(calmQuery);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

/** The cards read well down to this much of their size. On a narrower page fewer stand side by side instead. */
const SMALLEST = 0.8;

const list = new Intl.ListFormat("en");

/** The goal's target, as the design draws it. */
function GoalIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <circle cx="9" cy="9" r="6.75" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="9" cy="9" r="3.75" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="9" cy="9" r="1.2" fill="currentColor" />
    </svg>
  );
}

/** The loop coming back round, as the design draws it. */
function LoopIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path d="M3 9a6 6 0 0 1 10.27-4.2L15 6.53M11.48 6.53H15V3M15 9a6 6 0 0 1-10.27 4.2L3 11.48M6.53 11.48H3V15"
        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A step's card, and what it opens: what the step does and passes on, then the plan's own words on it. */
function StepDialog({ campaignId, step, plan, items, children }: {
  campaignId: string; step: PlanFlowStep; plan: PlanDrawing; items: PlanStep[]; children: ReactElement;
}) {
  const tools = stepTools(step);
  const names = (ids: string[]) => ids.map((id) => toolOf(id, plan.tools).name);
  const groups = plan.chooseOne?.filter((group) => group.tools.some((id) => tools.includes(id))) ?? [];
  const missing = names(tools.filter((id) => plan.unconnected?.includes(id) && !groups.some((group) => group.tools.includes(id))));
  const approval = isApproval(step);
  const quoted = (step.from ?? []).filter((item) => items[item - 1]);
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="plan-graph-scrim" />
        <Dialog.Content className="plan-graph-dialog pf-dialog">
          <div className="plan-graph-dialog-head">
            <div>
              <Dialog.Title>{step.title}</Dialog.Title>
              <Dialog.Description>{[agentOf(step, plan.agents).label, step.when, names(tools).join(", ")].filter(Boolean).join(" · ")}</Dialog.Description>
            </div>
            <Dialog.Close className="plan-graph-dialog-close" aria-label="Close"><X size={20} strokeWidth={2.16} aria-hidden="true" /></Dialog.Close>
          </div>
          <div className="pf-says">
            <p>{step.text}{!approval && step.handoff && <> Passes on: {step.handoff}.</>}</p>
            {(missing.length > 0 || groups.length > 0) && (
              <p>{missing.length > 0 && <>{list.format(missing)} {missing.length === 1 ? "isn’t" : "aren’t"} connected yet. </>}
                {groups.map(({ name }) => `${name}: connect one. `)}<Dialog.Close asChild><Link href={campaignToolsPath(campaignId)}>Connect in Setup</Link></Dialog.Close></p>
            )}
            {approval && plan.approves !== false && <p><Link href={approvalsPath(campaignId)}>Open Approvals</Link></p>}
          </div>
          {quoted.length > 0 && (
            <div className="pf-quotes" tabIndex={0} role="group" aria-label="In the plan">
              <h3>In the plan</h3>
              <ul>
                {quoted.map((item) => {
                  const { title, who, times, body } = items[item - 1];
                  const meta = [...who.map(({ label }) => label), ...times].join(" · ");
                  return (
                    <li key={item}>
                      {title && <b><MarkdownInline text={title} /></b>}
                      {meta && <small>{meta}</small>}
                      <div><MarkdownInline text={body} /></div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function PlanFlowView({ campaignId, plan, items, heading, intro }: {
  campaignId: string;
  plan: PlanDrawing;
  /** The plan's own steps, which an opened card quotes by number. */
  items: PlanStep[];
  /** The section's title, and the line under it. */
  heading: string;
  intro?: ReactNode;
}) {
  const { flow, agents } = plan;
  const { ref, width } = useRoom({ width: GRAPH_WIDTH, height: 0 });
  const layout = usePlanLayout(plan, [GRAPH_WIDTH, graphWidth(2)].find((needed) => width >= needed * SMALLEST) ?? width);
  const timeline = useMemo(() => planTimeline(layout), [layout]);
  // People who ask for less motion, and the server render, get the finished picture.
  const calm = useSyncExternalStore(subscribeCalm, () => window.matchMedia(calmQuery).matches, () => true);
  const [phase, setPhase] = useState<Run>("waiting");
  const state: State = calm || phase === "done" ? "still" : phase === "waiting" ? "armed" : phase;
  const [run, setRun] = useState(0);
  const title = useId();

  // Wait until the drawing is well on screen, then run once.
  useEffect(() => {
    const element = ref.current;
    if (calm || !element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setPhase((current) => (current === "waiting" ? "playing" : current));
    }, { rootMargin: "0px 0px -30% 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, calm]);

  // Pausing freezes the CSS run where it is; the run ends when the last card has had its turn.
  function toggle() {
    if (state === "playing") setPhase("paused");
    else {
      if (state === "still") setRun((count) => count + 1);
      setPhase("playing");
    }
  }

  const again = flow.steps[loopStart(flow)];
  const back = flow.loop && `${flow.loop} brings the work back to ${again.title}, with ${again.agent === PERSON ? "you" : agentOf(again, agents).label}.`;

  return (
    <section className="pf" data-state={state} aria-labelledby={title}>
      <div className="pf-head">
        <div className="pf-head-text">
          <h2 id={title}>{heading}</h2>
          {intro && <p>{intro}</p>}
        </div>
        {!calm && (
          <button type="button" className="pf-play" onClick={toggle}>
            {state === "playing" ? <><Pause size={14} aria-hidden="true" />Pause</>
              : state === "still" ? <><RotateCcw size={14} aria-hidden="true" />Replay</>
                : <><Play size={14} aria-hidden="true" />Play</>}
          </button>
        )}
      </div>
      <div className="pf-goal">
        <GoalIcon />
        <b>Goal</b>
        <p>{flow.goal}</p>
      </div>
      <div className="pf-board">
        <div ref={ref}>
          {/* A replay draws it anew, which starts every animation over. */}
          <PlanGraph key={run} plan={plan} layout={layout} scale={Math.min(1, width / layout.width)} live={{
            timeline, onEnd: () => setPhase("done"),
            open: (step, card) => <StepDialog campaignId={campaignId} step={step} plan={plan} items={items}>{card}</StepDialog>,
          }} />
        </div>
      </div>
      {back && (
        <div className="pf-back">
          <LoopIcon />
          <p>{back}</p>
        </div>
      )}
    </section>
  );
}
