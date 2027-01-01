/**
 * What the calendar's sidebar holds, and the sheet over it on a phone: a small month to pick seven days from, or the
 * year's months beside the month board, with a green dot wherever something went live. And what to show, by status and by
 * campaign.
 */

"use client";

import { useId, useState, type CSSProperties, type ReactNode } from "react";

import { OmaIcon } from "@/components/shared/oma-icons";
import type { CalendarPublication } from "@/lib/server/publications/agent-publications";
import { boardStatusLabels, type BoardStatus, type CampaignLook } from "./calendar-board";
import { CalendarLink } from "./calendar-link";
import { miniMonth, monthHref, monthName, shiftMonth, weekHref, type CalendarMode } from "./calendar-range";
import { usePublishedDays } from "./use-published-days";

function Pager({ label, unit, onStep }: { label: string; unit: string; onStep: (by: number) => void }) {
  return <div className="cal-mini-head">
    <button type="button" aria-label={`Previous ${unit}`} onClick={() => onStep(-1)}><OmaIcon name="chevL" /></button>
    <strong aria-live="polite">{label}</strong>
    <button type="button" aria-label={`Next ${unit}`} onClick={() => onStep(1)}><OmaIcon name="chevR" /></button>
  </div>;
}

type Dots = { publications: CalendarPublication[]; today: string | null; day: Intl.DateTimeFormat };

/** Any day starts a week of seven from it. */
function PickDays({ week, days, daysMonth, today, ...dots }: { week: string; days: string[]; daysMonth: string | null } & Dots) {
  // The month the person turned to, or picked a day in. Moving to days that aren't on its page brings the days' own back.
  const [own, setOwn] = useState<{ week: string; month: string }>();
  if (own && own.week !== week) setOwn(miniMonth(own.month).flat().includes(week) ? { week, month: own.month } : undefined);
  const month = own?.month ?? daysMonth ?? days[3].slice(0, 7);
  const published = usePublishedDays({ months: [month], today, ...dots });
  // While the days' own month isn't known yet, this keeps its place but stays unseen, so it never turns from one to another.
  return <nav className="cal-mini" aria-label="Pick a week" data-waiting={(!own && !daysMonth) || undefined}>
    <Pager label={`${monthName(`${month}-01`)}, ${month.slice(0, 4)}`} unit="month" onStep={(by) => setOwn({ week, month: shiftMonth(month, by) })} />
    <div className="cal-mini-days" aria-hidden="true">{["M", "T", "W", "T", "F", "S", "S"].map((name, index) => <span key={index}>{name}</span>)}</div>
    {miniMonth(month).map((row) => {
      // The seven days shown may start mid-row and run into the next: the band covers this row's share of them.
      const from = row.findIndex((day) => days.includes(day));
      const to = row.findLastIndex((day) => days.includes(day));
      return <div key={row[0]} className="cal-mini-week">
        {row.map((day) => <CalendarLink key={day} href={weekHref(day)} onClick={() => setOwn({ week, month })} aria-current={day === today ? "date" : undefined}
          aria-label={`7 days from ${day}${day === today ? ", today" : ""}${published.has(day) ? ", something went live" : ""}`}
          data-outside={!day.startsWith(month) || undefined} data-end={day === days[0] || day === days.at(-1) || undefined}
          data-today={day === today || undefined} data-published={published.has(day) || undefined}>
          <span>{day.startsWith(month) ? Number(day.slice(8)) : day.slice(8)}</span>
        </CalendarLink>)}
        {from >= 0 && <i className="cal-mini-band" aria-hidden="true" style={{ "--from": from, "--to": to } as CSSProperties}
          data-open-start={row[from] !== days[0] || undefined} data-open-end={row[to] !== days.at(-1) || undefined} />}
      </div>;
    })}
  </nav>;
}

/** The twelve months of a year. */
function PickMonth({ month, today, ...dots }: { month: string } & Dots) {
  const [shown, setShown] = useState({ month, year: Number(month.slice(0, 4)) });
  if (shown.month !== month) setShown({ month, year: Number(month.slice(0, 4)) });
  const months = Array.from({ length: 12 }, (_, index) => `${shown.year}-${String(index + 1).padStart(2, "0")}`);
  const published = usePublishedDays({ months, own: month, today, ...dots });
  return <nav className="cal-mini" data-months="" aria-label="Pick a month">
    <Pager label={String(shown.year)} unit="year" onStep={(by) => setShown({ month, year: shown.year + by })} />
    <div className="cal-mini-months">
      {months.map((entry) => {
        const live = [...published].some((day) => day.startsWith(entry));
        const name = monthName(`${entry}-01`);
        return <CalendarLink key={entry} href={monthHref(entry)} aria-current={entry === month ? "page" : undefined}
          aria-label={`${name} ${shown.year}${live ? ", something went live" : ""}`} data-published={live || undefined}>{name.slice(0, 3)}</CalendarLink>;
      })}
    </div>
  </nav>;
}

/** A status as its cards draw it: the same edge, small. */
function StatusSwatch({ status }: { status: BoardStatus }) {
  return <svg className="cal-swatch" data-status={status} viewBox="0 0 16 12" width={16} height={12} aria-hidden="true">
    <rect x=".75" y=".75" width="14.5" height="10.5" rx="3.25" /></svg>;
}

/** Ticks a value in a set, or takes its tick away. */
const flipped = <T,>(set: Set<T>, value: T) => {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
};

function Filter({ title, className, children }: { title: string; className: string; children: ReactNode }) {
  const id = useId();
  const [folded, setFolded] = useState(false);
  return <section className="cal-filter" aria-labelledby={id}>
    <button type="button" className="cal-filter-head" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
      <span id={id}>{title}</span><OmaIcon name="chevD" />
    </button>
    {!folded && <ul className={className}>{children}</ul>}
  </section>;
}

function Tick({ on, onChange, children }: { on: boolean; onChange: () => void; children: ReactNode }) {
  return <li><label>
    <input type="checkbox" className="sr-only" checked={on} onChange={onChange} />
    <span className="cal-check" data-on={on || undefined} aria-hidden="true">{on && <OmaIcon name="tick" />}</span>
    {children}
  </label></li>;
}

/** Picks the days: a small month beside the week, the year's months beside the month. */
export function CalendarPicker({ mode, month, week, days, daysMonth, ...dots }: {
  mode: CalendarMode; month: string; week: string; days: string[];
  /** The month the seven days are shown under, or null until the browser says what day it is. */
  daysMonth: string | null;
} & Dots) {
  return mode === "month" ? <PickMonth month={month} {...dots} /> : <PickDays week={week} days={days} daysMonth={daysMonth} {...dots} />;
}

/** What to show, by status and by campaign. */
export function CalendarFilters({ looks, campaigns, counts, listed, statuses, ticked, onStatuses, onTicked }: {
  looks: Map<string, CampaignLook>; campaigns: { id: string; name: string }[];
  counts: { byStatus: Map<BoardStatus, number>; byCampaign: Map<string, number> };
  listed: BoardStatus[]; statuses: Set<BoardStatus>; ticked: Set<string>;
  onStatuses: (statuses: Set<BoardStatus>) => void; onTicked: (ticked: Set<string>) => void;
}) {
  return <>
    <Filter title="SHOW BY STATUS" className="cal-status-list">
      {listed.map((status) => <Tick key={status} on={statuses.has(status)} onChange={() => onStatuses(flipped(statuses, status))}>
        <StatusSwatch status={status} />
        <span>{boardStatusLabels[status]}</span>
        <b className="cal-count" data-status={status}>{counts.byStatus.get(status) ?? 0}</b>
      </Tick>)}
    </Filter>
    {campaigns.length > 0 && <Filter title="SHOW BY CAMPAIGN" className="cal-campaign-list">
      {campaigns.map(({ id, name }) => <Tick key={id} on={ticked.has(id)} onChange={() => onTicked(flipped(ticked, id))}>
        <i className="cal-tint" data-tint={looks.get(id)?.tone} aria-hidden="true" />
        <span>{name}</span>
        <b>{counts.byCampaign.get(id) ?? 0}</b>
      </Tick>)}
    </Filter>}
  </>;
}
