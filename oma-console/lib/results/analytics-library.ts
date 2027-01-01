/** Selects the OpenUI dashboard components used by generated workspace reports, and adds what the console says in them. */

import { library } from "@openuidev/dashboard-library";
import { createLibrary, useIsQueryLoading, useIsStreaming, useRendererQuery } from "@openuidev/react-lang";
import { createContext, createElement, useContext, type ComponentType } from "react";

import { noValuesNotes } from "@/lib/results/analytics";

const components = library.components;
type Props = Record<string, unknown>;
type View = ComponentType<{ props: Props }>;

/** One sentence per KPI label or card title, saying what it shows. The console reads it from the plan. */
export const AnalyticsTooltips = createContext<Record<string, string>>({});

/** When the campaign's numbers start, in one sentence, while nothing it makes is out yet: no date range has any before. */
export const NumbersStart = createContext<string | undefined>(undefined);

const emptyNotes: unknown[] = Object.values(noValuesNotes);

/**
 * The same component with a ⓘ in its corner that explains it on hover or focus. It keeps the library's schema
 * and ref, so the dashboard language and every slot that holds it are unchanged.
 */
function explained<T extends typeof components.Kpi | typeof components.Card>(base: T, nameOf: (props: Props) => unknown): T {
  const View = base.component as unknown as View;
  function Explained(input: { props: Props }) {
    const tips = useContext(AnalyticsTooltips);
    const start = useContext(NumbersStart);
    const name = nameOf(input.props);
    const tip = typeof name === "string" ? tips[name.trim()] : undefined;
    // While nothing is out, the chart says when its numbers start, and a note about "this period" would send the reader to another one.
    const inner = createElement(View, start && emptyNotes.includes(input.props.subtitle)
      ? { ...input, props: { ...input.props, subtitle: undefined } } : input);
    if (!tip) return inner;
    return createElement("div", { className: "analytics-info" }, inner,
      createElement("span", { className: "analytics-info-icon", tabIndex: 0, role: "img", "aria-label": tip, "data-tip": tip }, "i"));
  }
  return { ...base, component: Explained } as T;
}

/** Whether no series of a chart, or column of a table, holds a value. */
function hasNothing(props: Props) {
  const parts = [props.series ?? props.columns].flat() as ({ props?: { values?: unknown } } | undefined)[];
  return !parts.some((part) => [part?.props?.values].flat().some((value) => value !== null && value !== undefined));
}

/**
 * The same chart, which says when its numbers start for as long as it has none and nothing of the campaign is out. At any
 * other time the library speaks: the numbers load, they couldn't be read, or there are none in the chosen period.
 */
function startsLater<T extends typeof components.Bars | typeof components.TimeSeries | typeof components.Table>(base: T): T {
  const View = base.component as unknown as View;
  function StartsLater(input: { props: Props }) {
    const start = useContext(NumbersStart);
    const streaming = useIsStreaming();
    const loading = useIsQueryLoading();
    const failed = useRendererQuery().errors.some(({ source }) => source === "query");
    if (!start || streaming || loading || failed || !hasNothing(input.props)) return createElement(View, input);
    // The library's own markup for a chart without numbers, so it looks the same.
    return createElement("div", { className: "openui-dashboard-empty", "data-state": "empty", role: "status" },
      createElement("span", { className: "openui-dashboard-state-icon" }),
      createElement("span", { className: "openui-dashboard-state-text" },
        createElement("span", { className: "openui-dashboard-state-title" }, "No numbers yet"),
        createElement("span", { className: "openui-dashboard-state-hint" }, start)));
  }
  return { ...base, component: StartsLater } as T;
}

export const analyticsLibrary = createLibrary({
  root: "Dashboard",
  components: [
    components.Dashboard, components.FilterBar, components.SelectFilter,
    components.Section, components.Row, explained(components.Card, (props) => props.title),
    components.Kpis, explained(components.Kpi, (props) => props.label), components.Stat,
    startsLater(components.Bars), startsLater(components.TimeSeries), components.Series,
    startsLater(components.Table), components.Column,
  ],
});
