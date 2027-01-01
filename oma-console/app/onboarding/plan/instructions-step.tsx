/**
 * The step for the owner's own rules: a numbered page to write them on, one per line. Going on saves them, and coming
 * back opens them again. Once the owner went on, they stay in the chat as they were.
 */

"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Maximize2, X } from "lucide-react";
import { useId, useState } from "react";

import { InstructionReaders, StarterRules } from "@/components/campaigns/instructions-parts";
import { flowAgents } from "@/lib/campaigns/campaign-plan";
import type { GuidedCampaign } from "@/lib/onboarding/first-campaign";
import { starterRules } from "@/lib/onboarding/starter-rules";

import { Stepper } from "./steps";

/** The campaign's agents by their role and the character each wears everywhere, the lead first. */
function readers({ team, agentIds, orchestrator }: GuidedCampaign) {
  const faces = flowAgents(agentIds, orchestrator);
  return [...team.filter(({ id }) => id === orchestrator), ...team.filter(({ id }) => id !== orchestrator)]
    .map(({ id, role }) => ({ name: role, mascot: faces[id.slice(id.indexOf("__") + 2)]?.mascot ?? "stone" as const }));
}

/** The numbered page. A hidden copy of the text wraps the way the box does, so each number stands at its own line. */
function Lines({ id, text, tall, onChange }: { id: string; text: string; tall?: boolean; onChange?: (text: string) => void }) {
  const lines = text.split("\n");
  // An empty page shows where the second rule goes too.
  const rows = onChange && lines.length < 2 ? [...lines, ""] : lines;
  return (
    <div className="fc-lines" data-tall={tall || undefined}>
      <ol aria-hidden={onChange ? true : undefined}>
        {rows.map((line, index) => <li key={index}><span>{index + 1}.</span><p>{line || "\u200b"}</p></li>)}
      </ol>
      {onChange && <textarea id={id} value={text} spellCheck rows={2} aria-describedby={`${id}-help`}
        placeholder="For example: never mention pricing in public posts." onChange={(event) => onChange(event.target.value)} />}
    </div>
  );
}

export function InstructionsStep({ campaign, text, maxLength = 4000, done, onChange }: {
  campaign: GuidedCampaign; text: string; maxLength?: number;
  /** The person went on, so this shows what they wrote. */
  done: boolean;
  onChange: (text: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  // Only once the end is near: until then it is one more thing to read.
  const count = text.length > maxLength * 0.8 && (
    <span className="fc-count" data-over={text.length > maxLength || undefined} role={text.length > maxLength ? "alert" : undefined}>
      {text.length.toLocaleString("en-GB")} / {maxLength.toLocaleString("en-GB")}
    </span>
  );
  return (
    <>
      <Stepper step="instructions" />
      <p>Is there anything I must know before I start?{!done && " Write your rules below, one per line."}</p>
      {(!done || text.trim()) && (
        <section className="fc-rules">
          <div className="fc-rules-page">
            <div className="fc-rules-bar">
              <label htmlFor={done ? undefined : id}>Your instructions</label>
              {!done && count}
              {!done && (
                <Dialog.Root open={open} onOpenChange={setOpen}>
                  <Dialog.Trigger className="fc-expand"><Maximize2 size={14} strokeWidth={1.4} aria-hidden="true" />Expand</Dialog.Trigger>
                  <Dialog.Portal>
                    <Dialog.Overlay className="plan-graph-scrim" />
                    <Dialog.Content className="plan-graph-dialog fc-rules-dialog" aria-describedby={undefined}>
                      <div className="plan-graph-dialog-head">
                        <div><Dialog.Title>Your instructions</Dialog.Title></div>
                        {count}
                        <Dialog.Close className="plan-graph-dialog-close" aria-label="Close"><X size={20} strokeWidth={2.16} aria-hidden="true" /></Dialog.Close>
                      </div>
                      <label className="sr-only" htmlFor={`${id}-large`}>Your instructions</label>
                      <Lines id={`${id}-large`} text={text} tall onChange={onChange} />
                    </Dialog.Content>
                  </Dialog.Portal>
                </Dialog.Root>
              )}
            </div>
            <Lines id={id} text={text} onChange={done ? undefined : onChange} />
          </div>
          {!done && <StarterRules rules={starterRules(campaign)} text={text} maxLength={maxLength} onChange={onChange} />}
          {!done && <p className="fc-secrets" id={`${id}-help`}>Don’t put passwords, API keys or other secrets here. You connect tools in the next step.</p>}
          <InstructionReaders team={readers(campaign)} />
        </section>
      )}
    </>
  );
}
