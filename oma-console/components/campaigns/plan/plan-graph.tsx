/**
 * A campaign's plan as cards: each step with its tool, what it does, who does it (an agent with the character it wears
 * on the Agents tab) and how often, joined by lines. The setup chat draws it before the campaign starts: `PlanWindow` is
 * the peek in the chat, which opens the whole plan in a dialog. The Plan tab (components/campaigns/plan/plan-flow.tsx)
 * draws the same cards, and there each opens its part of the plan.
 */

"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { MessageSquare, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";

import { agents as mascots, roleLabel, type AgentName } from "@/components/design-system";
import { glyphIcons } from "@/components/campaigns/plan/plan-flow-glyphs";
import { ToolLogo } from "@/components/campaigns/tool-logo";
import {
  GRAPH_WIDTH, layoutPlanGraph, loopRhythm, loopStart, PERSON, stepTools, type GraphNode, type PlanFlow, type PlanFlowStep, type PlanGraphLayout, type PlanTimeline,
} from "@/lib/campaigns/plan-flow";
import "./plan-graph.css";

/** How the campaign names an agent role used in the flow, such as "technical-auditor", and the mascot it wears. */
export type PlanFlowAgent = { label: string; face: string; mascot?: AgentName };
/** A campaign tool by id: its name and Composio toolkit. */
export type PlanFlowTool = { name: string; slug: string | null };

export type PlanDrawing = {
  flow: PlanFlow;
  /** The campaign's agents by the role names the flow uses. */
  agents: Record<string, PlanFlowAgent>;
  tools: Record<string, PlanFlowTool>;
  /** Tools the campaign uses that aren't connected yet: their steps say so. */
  unconnected?: string[];
  /** Those of them that are alternatives for one job: connecting one is enough. */
  chooseOne?: { name: string; tools: string[] }[];
  /** Nothing goes out before the owner approves it. */
  approves?: boolean;
};

/** What the Plan tab adds to the drawing: its cards open, and light one after the other as the work passes. */
export type LiveGraph = {
  timeline: PlanTimeline;
  /** Gives a step's card, a button, something to open. */
  open: (step: PlanFlowStep, card: ReactElement) => ReactNode;
  /** The last card has had its turn. */
  onEnd: () => void;
};

const words = (id: string) => id.replace(/[-_]+/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
const steps = (count: number) => `${count} ${count === 1 ? "step" : "steps"}`;
/** When the work gets to a part of the drawing, for the run in plan-flow.css. */
const at = (time: number) => ({ "--pf-at": `${time}ms` }) as CSSProperties;

/** Who does a step: the campaign's name for the agent, or "You" for the owner. */
export function agentOf({ agent }: PlanFlowStep, agents: PlanDrawing["agents"]): { label: string; mascot: AgentName | typeof PERSON } {
  if (agent === PERSON) return { label: "You", mascot: PERSON };
  const { label, mascot } = agents[agent] ?? { label: roleLabel(words(agent)) };
  return { label, mascot: mascot ?? "stone" };
}

/** A tool as the campaign names it. */
export const toolOf = (id: string, tools: PlanDrawing["tools"]): PlanFlowTool => tools[id] ?? { name: words(id), slug: null };

function Tile({ step, tools }: { step: PlanFlowStep; tools: PlanDrawing["tools"] }) {
  const [id, ...more] = stepTools(step);
  if (!id) {
    const Icon = glyphIcons[step.glyph!];
    return <span className="plan-graph-tile"><Icon size={18} strokeWidth={2} aria-hidden="true" /></span>;
  }
  const { name, slug } = toolOf(id, tools);
  return (
    <span className="plan-graph-tile" data-more={more.length ? `+${more.length}` : undefined}>
      <ToolLogo row={{ id, name, composio: slug }} letterClass="plan-graph-letter" />
    </span>
  );
}

/** Who does a step: an agent with its character, or the owner. Pointing at it gives the whole name when the card cuts it off. */
function Doer({ step, agents }: { step: PlanFlowStep; agents: PlanDrawing["agents"] }) {
  const { label, mascot } = agentOf(step, agents);
  return (
    <span className="plan-graph-doer" title={label}>
      {mascot === PERSON ? <i aria-hidden="true">{label.slice(0, 1)}</i>
        // eslint-disable-next-line @next/next/no-img-element -- the agent's mascot from public/
        : <img src={mascots[mascot].src ?? undefined} alt="" />}
      <b>{label}</b>
    </span>
  );
}

function Card({ node: { step, index, approval, needs }, plan, live }: { node: GraphNode; plan: PlanDrawing; live?: LiveGraph }) {
  // Before it starts, the first step is what happens now. Once it runs, any step can be: they are numbered instead.
  const turn = live ? <span className="plan-graph-turn" aria-hidden="true">{index + 1}</span>
    : <span className="plan-graph-turn">{index === 0 ? "Now" : "Next"}</span>;
  const inside = approval ? (
    <>
      <span className="plan-graph-review-top">
        <span className="plan-graph-you" aria-hidden="true">You</span>
        <span className="plan-graph-review-say">
          <b>{step.title}</b>
          <small>{!live ? "In Approvals · nothing goes out" : plan.approves === false ? "Approved automatically" : "Waits in Approvals"}</small>
        </span>
        {live && turn}
      </span>
      <span className="plan-graph-review-ways"><span>Approve</span><span>Ask for changes</span></span>
    </>
  ) : (
    <>
      <span className="plan-graph-head">
        <Tile step={step} tools={plan.tools} />
        <b>{step.title}</b>
        {turn}
      </span>
      <span className="plan-graph-text">{step.text}</span>
      {needs && <span className="plan-graph-needs">{live ? "Not connected" : "Connect in step 4"}</span>}
      <span className="plan-graph-foot">
        <Doer step={step} agents={plan.agents} />
        {step.when && <span className="plan-graph-when">{step.when}</span>}
      </span>
    </>
  );
  const look = { className: approval ? "plan-graph-review" : "plan-graph-step", "data-needs": needs || undefined };
  if (!live) return <div {...look} data-first={index === 0 || undefined}>{inside}</div>;
  const last = index === live.timeline.nodes.length - 1;
  return live.open(step, (
    <button type="button" {...look} onAnimationEnd={last ? ({ animationName }) => { if (animationName === "pf-wake") live.onEnd(); } : undefined}>
      {inside}
    </button>
  ));
}

/** Lays a plan out at `width`, with room on a card for saying that its tool isn't connected. */
export function usePlanLayout({ flow, unconnected }: PlanDrawing, width: number) {
  return useMemo(() => {
    const missing = new Set(unconnected);
    return layoutPlanGraph(flow, width, (step) => stepTools(step).some((id) => missing.has(id)));
  }, [flow, unconnected, width]);
}

/** A laid-out plan, drawn at `scale`. */
export function PlanGraph({ plan, layout, scale, live }: { plan: PlanDrawing; layout: PlanGraphLayout; scale: number; live?: LiveGraph }) {
  const { flow } = plan;
  const timeline = live?.timeline;
  const passes = (after: number) => timeline && at(timeline.lines[after]);
  // The card a repeat starts over at.
  const again = live && flow.loop !== undefined ? loopStart(flow) : undefined;
  return (
    <div className="plan-graph" style={{ width: layout.width * scale, height: layout.height * scale }}>
      <div className="plan-graph-host" style={{ width: layout.width, height: layout.height, scale } as CSSProperties}>
        <div className="plan-graph-count">{steps(layout.nodes.length)}<span aria-hidden="true">&nbsp;&nbsp;·&nbsp;&nbsp;</span>{flow.loop ? ["repeats", loopRhythm(flow)].filter(Boolean).join(" ") : "runs once"}</div>
        {/* Keyed by the card it follows, a line stays the same one when the window changes how many cards stand side by side: the run goes on. */}
        <svg className="plan-graph-lines" width={layout.width} height={layout.height} aria-hidden="true">
          {layout.edges.map(({ path, tone, after }, i) => <path key={i} d={path} data-tone={tone} style={passes(after)} />)}
        </svg>
        <ol>
          {layout.nodes.map((node) => (
            <li key={node.index} data-again={node.index === again || undefined}
              style={{ left: node.x, top: node.y, width: node.w, height: node.h, ...(timeline && at(timeline.nodes[node.index].arrive)) }}>
              <Card node={node} plan={plan} live={live} />
            </li>
          ))}
        </ol>
        <svg className="plan-graph-lines" data-ends width={layout.width} height={layout.height} aria-hidden="true">
          {layout.edges.map(({ tone, ends, after }, i) => tone !== "loop" && ends.map(({ x, y }, end) => <circle key={`${i} ${end}`} cx={x} cy={y} r={3.6} data-tone={tone} style={passes(after)} />))}
        </svg>
        {layout.pills.map(({ x, y, text, tone, side, after }) => (
          <span key={`${after} ${text}`} className="plan-graph-pill" data-tone={tone} data-side={side} style={{ left: x, top: y, ...passes(after) }}>
            {text}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The drawing in the chat, scaled down to `width` (and `height`, when it must fit one). It never grows past its own size. */
function ChatGraph({ plan, width, height }: { plan: PlanDrawing; width: number; height?: number }) {
  // Under two thirds of its size the words are too small to read, so the steps stand in one column instead.
  const layout = usePlanLayout(plan, width >= GRAPH_WIDTH * 0.62 ? GRAPH_WIDTH : width);
  const wide = layout.columns > 1 || layout.nodes.length === 1;
  return <PlanGraph plan={plan} layout={layout} scale={Math.min(1, width / layout.width, wide && height ? height / layout.height : 1)} />;
}

/** The room an element has, as it changes with the window. */
export function useRoom(first: { width: number; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(first);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setRoom((last) => last.width === width && last.height === height ? last : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, ...room };
}

/** Two arrows pulling apart, as the design draws them. */
function OpenIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.17" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11.67 5.83v-3.5h-3.5M11.67 2.33 7.88 6.13M2.33 8.17v3.5h3.5M2.33 11.67l3.8-3.8" />
    </svg>
  );
}

/** The plan's peek in the chat: its first steps on a card that fades out. Pressing it anywhere opens all of it. */
export function PlanWindow({ name, plan }: { name: string; plan: PlanDrawing }) {
  const { ref, width } = useRoom({ width: 598, height: 0 });
  const [open, setOpen] = useState(false);
  return (
    <div className="plan-graph-window">
      <div className="plan-graph-window-card"><div ref={ref}><ChatGraph plan={plan} width={width} /></div></div>
      <span className="plan-graph-window-fade" aria-hidden="true" />
      <PlanDialog name={name} plan={plan} open={open} onOpenChange={setOpen}
        trigger={<button type="button" className="plan-graph-open"><span><OpenIcon />Open full plan <small>· {steps(plan.flow.steps.length)}</small></span></button>} />
    </div>
  );
}

/** The whole plan, as large as the screen allows. */
export function PlanDialog({ name, plan, open, onOpenChange, trigger }: {
  name: string; plan: PlanDrawing; open: boolean; onOpenChange: (open: boolean) => void; trigger: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="plan-graph-scrim" />
        <Dialog.Content className="plan-graph-dialog">
          <div className="plan-graph-dialog-head">
            <div>
              <Dialog.Title>Full plan · {name}</Dialog.Title>
              <Dialog.Description>
                {steps(plan.flow.steps.length)}. Your team runs them in order{plan.approves ? ", and nothing goes out until you approve." : "."}
              </Dialog.Description>
            </div>
            <Dialog.Close className="plan-graph-dialog-close" aria-label="Close"><X size={20} strokeWidth={2.16} aria-hidden="true" /></Dialog.Close>
          </div>
          <Canvas plan={plan} />
          <p className="plan-graph-dialog-foot"><MessageSquare size={16} strokeWidth={1.6} aria-hidden="true" />Want to change a step? Close this and tell OMA in the chat.</p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Canvas({ plan }: { plan: PlanDrawing }) {
  const { ref, width, height } = useRoom({ width: 950, height: 498 });
  return <div className="plan-graph-canvas" tabIndex={0} role="group" aria-label="The plan’s steps"><div ref={ref}><ChatGraph plan={plan} width={width} height={height} /></div></div>;
}
