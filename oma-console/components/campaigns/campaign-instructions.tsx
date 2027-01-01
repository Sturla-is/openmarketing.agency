/**
 * Lets the owner write standing instructions for a campaign, with the same ready-made rules to add as its setup offered.
 * The team lead gets them as written and updates the instructions of the teammates they affect; every save is a version
 * the owner can inspect, undo or apply again.
 */

"use client";

import { useActionState, useState } from "react";
import { saveCampaignInstructionsAction, type InstructionsResult } from "@/app/actions/workspace";
import { teamAgents } from "@/components/design-system";
import { InstructionsHistory } from "@/components/campaigns/instructions-history";
import { InstructionReaders, StarterRules } from "@/components/campaigns/instructions-parts";
import { instructionsStatus, type Tone } from "@/lib/campaigns/campaign-instructions";
import type { CampaignInstructions as SavedInstructions } from "@/lib/server/agent/agent-workspace";
import { Problem } from "@/components/shell/still-starting";
import "./campaign-instructions.css";

const statusState: Record<Tone, string | undefined> = { good: "connected", working: "working", attention: "attention", idle: undefined };

export function CampaignInstructions({ campaignId, instructions, error, rules, team }: {
  campaignId: string;
  /** The saved instructions; undefined when they couldn't be read. */
  instructions?: SavedInstructions;
  error?: string;
  /** Ready-made rules that suit this campaign (`starterRules`). */
  rules: string[];
  /** The campaign's agents, the lead first, for who reads the instructions. */
  team?: { name: string; role: string; lead: boolean }[];
}) {
  // The newest instructions known: the page's, or what a save, undo or apply returned since.
  const [saved, setSaved] = useState(instructions);
  // The saved instructions the editor's text started from; a save sends their revision.
  const [base, setBase] = useState(instructions);
  const [text, setText] = useState(instructions?.text ?? "");
  const [page, setPage] = useState(instructions);
  if (instructions !== page) {
    // The page refreshed: follow it, keeping any edits the owner hasn't saved.
    setPage(instructions);
    if (instructions) {
      setSaved(instructions);
      if (!base || text === base.text) { setBase(instructions); setText(instructions.text); }
    }
  }
  /** Our own save, undo or apply went through: the editor shows what is now in effect. */
  function adopt(next: SavedInstructions) {
    setSaved(next);
    setBase(next);
    setText(next.text);
  }
  const [result, save, pending] = useActionState(async (previous: InstructionsResult, form: FormData) => {
    const next = await saveCampaignInstructionsAction(campaignId, previous, form);
    if (next.saved) adopt(next.saved);
    return next;
  }, {});

  if (!saved || !base) {
    return (
      <section className="ins-card" aria-labelledby="set-instructions">
        <div className="ins-intro"><h2 id="set-instructions">Instructions</h2></div>
        <Problem error={error}><p className="cmp-problem" role="alert">{error ?? "Couldn’t load the campaign’s instructions. Refresh to try again."}</p></Problem>
      </section>
    );
  }
  const status = instructionsStatus(saved);
  const changed = text !== base.text;
  const over = text.length > saved.maxLength;
  // The instructions changed elsewhere (another tab, an undo) while the owner was editing an older text.
  const stale = changed && base.revision !== saved.revision;
  const faces = team && teamAgents(team);

  return (
    <>
      <section className="ins-card" aria-labelledby="set-instructions">
        <div className="ins-intro">
          <h2 id="set-instructions">Instructions</h2>
          <p>Tell OMA how you want this campaign run. These win over the playbook’s rules. Approvals and the campaign’s mode
            still apply.</p>
        </div>
        {status && (
          <div className="ins-now">
            <p className="set-status" role="status" data-state={statusState[status.tone]}>
              <i aria-hidden="true" />{status.label}
              {status.note && <span className="set-fine" suppressHydrationWarning> · {status.note}</span>}
            </p>
            {status.summary && <p className="ins-summary"><b>Team lead’s note</b>{status.summary}</p>}
          </div>
        )}
        <form action={save} className="ins-form">
          <input type="hidden" name="revision" value={base.revision} />
          <StarterRules rules={rules} text={text} maxLength={saved.maxLength} disabled={pending} onChange={setText} />
          <div className="ins-field">
            <label className="sr-only" htmlFor="campaign-instructions-text">Your instructions</label>
            <textarea id="campaign-instructions-text" name="text" value={text}
              disabled={pending} aria-describedby="campaign-instructions-help campaign-instructions-count"
              aria-invalid={over || undefined}
              placeholder={"Write how this campaign should run…\n\nFor example: never mention pricing in public posts. Post on Instagram on weekdays only."}
              onChange={(event) => setText(event.target.value)} />
            <p className="sr-only" id="campaign-instructions-help">
              Don’t put passwords, API keys or other secrets here. Connect tools on the Setup tab instead.
            </p>
            <div className="ins-field-foot">
              <p id="campaign-instructions-count" aria-live="polite" data-over={over || undefined}>
                {result.error && !pending ? <span className="cmp-problem" role="alert">{result.error}</span>
                  : `${text.length.toLocaleString()} / ${saved.maxLength.toLocaleString()}`}
              </p>
              <button type="submit" className="ins-save" disabled={pending || !changed || over}>
                {pending ? "Saving…" : "Save instructions"}
              </button>
            </div>
          </div>
          {stale && (
            <p className="ds-warn ins-stale">
              The instructions changed while you were editing, so saving these edits will be refused.{" "}
              <button type="button" className="set-quiet" onClick={() => adopt(saved)}>Discard my edits</button>
            </p>
          )}
        </form>
        {faces && faces.length > 0 && <InstructionReaders team={faces.map((mascot, index) => ({ name: team[index].name, mascot }))} />}
      </section>
      <InstructionsHistory campaignId={campaignId} instructions={saved} dirty={changed} onChanged={adopt} />
    </>
  );
}
