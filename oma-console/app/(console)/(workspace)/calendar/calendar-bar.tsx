/**
 * The row over the calendar on a phone, which has no room for the sidebar: the days shown, the way back and forward from
 * them, and the filters, which open in a sheet with the small calendar under them.
 */

"use client";

import { SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition, type MouseEvent, type ReactNode } from "react";

import { OmaIcon } from "@/components/shared/oma-icons";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CalendarLink } from "./calendar-link";
import { monthHref, monthName, runName, shiftMonth, shiftWeek, weekHref, weekParam, type CalendarMode } from "./calendar-range";

export function CalendarBar({ mode, week, month, days, today, hidden, filters, picker }: {
  mode: CalendarMode; week: string; month: string; days: string[]; today: string | null;
  /** How many statuses and campaigns have no tick. */
  hidden: number;
  filters: ReactNode; picker: ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [going, go] = useTransition();
  const monthly = mode === "month";
  const unit = monthly ? "month" : "7 days";
  const step = (by: number) => monthly ? monthHref(shiftMonth(month, by)) : weekHref(shiftWeek(week, by));
  const home = monthly ? monthHref(today?.slice(0, 7) ?? month) : weekHref(today ? weekParam(undefined, undefined, today) : week);

  /** Today may be on the board already, only out of sight. */
  function toToday(event: MouseEvent) {
    if (!today || !(monthly ? today.startsWith(month) : days.includes(today))) return;
    event.preventDefault();
    document.querySelector(".cal-board :is(.cal-day, .cal-month-day)[data-today]")?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "start" });
  }
  /** Days picked in the sheet close it at once, and the board dims until they are here, as it does for the links in this row. */
  function pick(event: MouseEvent) {
    const link = (event.target as Element).closest("a");
    if (!link) return;
    event.preventDefault();
    setOpen(false);
    go(() => router.push(link.href));
  }

  return <div className="cal-bar">
    <strong aria-live="polite">{monthly ? `${monthName(`${month}-01`)} ${month.slice(0, 4)}` : runName(days)}</strong>
    <nav className="cal-steps" aria-label="Go to other days">
      <CalendarLink href={step(-1)} aria-label={`Previous ${unit}`}><OmaIcon name="chevL" /></CalendarLink>
      <CalendarLink href={home} onClick={toToday}>Today</CalendarLink>
      <CalendarLink href={step(1)} aria-label={`Next ${unit}`}><OmaIcon name="chevR" /></CalendarLink>
    </nav>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger className="cal-filters-open">
        <SlidersHorizontal size={14} strokeWidth={2} aria-hidden="true" />Filters
        {hidden > 0 && <b><span className="sr-only">, </span>{hidden}<span className="sr-only"> in use</span></b>}
      </SheetTrigger>
      <SheetContent side="bottom" className="cal-sheet">
        <SheetTitle>Filters</SheetTitle>
        <SheetDescription className="sr-only">Choose what the calendar shows, or pick other days.</SheetDescription>
        <div className="cal-sheet-body" onClickCapture={pick}>{filters}{picker}</div>
      </SheetContent>
    </Sheet>
    {going && <i data-going="" hidden />}
  </div>;
}
