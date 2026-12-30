/**
 * The bar across the top of the desktop app while OMA does heavy work, such as rendering a video: the task, how far it
 * is, why it waits, and one button. Nothing shows while there is no such work.
 */

"use client";

import { Cushion } from "@/components/design-system/cushion";
import { useHeavyWork } from "@/components/shell/use-heavy-work";
import { heavyWorkBar, type HeavyWorkRequest, type HeavyWorkStatus } from "@/lib/desktop/heavy-work";
import "./heavy-work.css";

const labels = { pause: "Pause", resume: "Resume", start: "Start now" } as const;

export function HeavyWorkBar({ status, sending = false, failed = false, send }: {
  status: HeavyWorkStatus; sending?: boolean; failed?: boolean; send: (request: HeavyWorkRequest) => void;
}) {
  const bar = heavyWorkBar(status);
  if (!bar) return null;
  const { task, more, running, note, button } = bar;
  const percent = task.progress === null ? undefined : Math.round(task.progress);
  return (
    <section className="heavy-work" aria-label="What OMA is working on">
      <span className={running ? "ds-live" : "heavy-work-still"} aria-hidden="true" />
      <p>
        <strong title={task.title}>{task.title}</strong>
        {task.campaign && <span className="heavy-work-for" title={task.campaign}>{task.campaign}</span>}
      </p>
      {percent !== undefined && <span className="heavy-work-track" role="progressbar" aria-label={task.title} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={percent}><i style={{ width: `${percent}%` }} data-on={running || undefined} /></span>}
      {percent !== undefined && <span className="heavy-work-percent">{percent}%</span>}
      {note && <span className="heavy-work-note" role="status">{note}</span>}
      {more.length > 0 && <span className="heavy-work-more" title={more.map(({ title }) => title).join("\n")}>+{more.length} more</span>}
      <span className="heavy-work-end">
        {failed && <span className="heavy-work-problem" role="alert">That didn’t work. Try again.</span>}
        {button && <Cushion type="button" size="xs" tone={button === "pause" ? "white" : "navy"} disabled={sending}
          onClick={() => send(button === "start" ? { action: "start", id: task.id } : { action: button })}>{labels[button]}</Cushion>}
      </span>
    </section>
  );
}

export function HeavyWork() {
  const { status, sending, failed, send } = useHeavyWork();
  return status ? <HeavyWorkBar status={status} sending={sending} failed={failed} send={(request) => void send(request)} /> : null;
}
