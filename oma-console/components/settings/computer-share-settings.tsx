/** Settings in the desktop app: how much of the owner's computer OMA may use. A choice is saved the moment it is made. */

"use client";

import { useId, useState } from "react";
import { Check } from "lucide-react";

import { askHeavyWork } from "@/components/shell/use-heavy-work";
import { choiceSaver, computerShares, type ShareChoice } from "@/lib/desktop/computer-share";
import "./computer-share-settings.css";

async function save(percent: number) {
  const answer = await askHeavyWork({ action: "share", percent });
  return typeof answer === "object" && answer.cpuPercent === percent;
}

export function ComputerShareSettings({ saved }: { saved: number }) {
  const id = useId();
  const [choice, setChoice] = useState<Omit<ShareChoice, "state"> & Partial<ShareChoice>>({ percent: saved });
  const [choose] = useState(() => choiceSaver(saved, save, setChoice));
  return <section className="hst-card computer-share" aria-labelledby={`${id}-title`}>
    <div className="hst-card-top">
      <div>
        <h3 id={`${id}-title`}>How much of your computer may OMA use?</h3>
        <p id={`${id}-hint`}>When OMA does something big, like making a video, your own apps go first.</p>
      </div>
      {/* Always there, so a screen reader hears it change. */}
      <span className="computer-share-saved" role="status">
        {choice.state === "saved" && <><Check size={15} strokeWidth={3} aria-hidden="true" />Saved</>}
      </span>
    </div>
    {/* The page is in the document twice for a moment while it loads. Only a form of their own keeps the choices of one copy
        from unchecking the other's. */}
    <form onSubmit={(event) => event.preventDefault()}>
      <fieldset className="agt-speed" role="radiogroup" aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}>
        <div>
          {computerShares.map(({ percent, label, line }) => (
            <label key={percent} className="agt-option" data-selected={choice.percent === percent || undefined}>
              <input type="radio" name={id} value={percent} checked={choice.percent === percent} onChange={() => void choose(percent)} />
              <b>{label}</b>
              <span>{line}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </form>
    {choice.state === "failed" && <p className="agt-problem" role="alert">OMA couldn’t save your choice. Try again.</p>}
  </section>;
}
