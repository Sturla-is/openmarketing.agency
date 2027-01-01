/**
 * What setup's Instructions step and a campaign's Instructions tab share: ready-made rules to add to the text, and who
 * reads it. Pressing a rule adds it as the next line of the box, pressing it again takes it out. That only changes the
 * text in the box: saving it stays with the person.
 */

"use client";

import { agents as mascots, type AgentName } from "@/components/design-system";
import { hasRule, toggleRule } from "@/lib/onboarding/starter-rules";
import "./instructions-parts.css";

export function StarterRules({ rules, text, maxLength, disabled, onChange }: {
  /** The ones that suit this campaign (`starterRules`). */
  rules: string[];
  /** What the box holds now. */
  text: string;
  maxLength: number;
  disabled?: boolean;
  onChange: (text: string) => void;
}) {
  return (
    <div className="ins-starters" role="group" aria-label="Rules to add">
      <span aria-hidden="true">Tap to add</span>
      {rules.map((rule) => {
        const next = toggleRule(text, rule);
        return (
          // One that no longer fits can't be added, but one in the box can always be taken out.
          <button key={rule} type="button" aria-pressed={hasRule(text, rule)} onClick={() => onChange(next)}
            disabled={disabled || (next.length > maxLength && next.length > text.length)}>{rule}</button>
        );
      })}
    </div>
  );
}

/** The team's characters, its lead first, each with its name when pointed at, and who reads the instructions first. */
export function InstructionReaders({ team }: { team: { name: string; mascot: AgentName }[] }) {
  return (
    <div className="ins-readers">
      <span aria-hidden="true">
        {team.map(({ name, mascot }, index) => (
          // eslint-disable-next-line @next/next/no-img-element -- the agents' mascots from public/
          <img key={name + index} src={mascots[mascot].src ?? undefined} alt="" title={name} />
        ))}
      </span>
      <p>{team.length > 1 ? "The team lead reads this first, then tells the team." : "The team lead reads this and works to it."}</p>
    </div>
  );
}
