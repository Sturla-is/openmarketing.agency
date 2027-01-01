/**
 * Times the one run of a laid-out plan: the work stops on each card while it lights up, then moves on to the next at an
 * even speed, and the lines between them light as it passes. Times are in milliseconds.
 */

import type { PlanGraphLayout } from "./graph";

export type PlanTimeline = {
  /** When the work reaches each card (same order as the layout's) and when it leaves. */
  nodes: { arrive: number; leave: number }[];
  /** When the lines after each card light: halfway to the next one, and after the last one as the run ends. */
  lines: number[];
};

export type Pace = {
  /** Before the work reaches the first card. */
  lead: number;
  /** How long it stays on each card. */
  dwell: number;
  /** Pixels per millisecond, from one card's centre to the next. */
  speed: number;
};

export const PACE: Pace = { lead: 300, dwell: 900, speed: 0.5 };

/**
 * The longest a run takes: a plan with many cards moves faster rather than running longer. It starts by itself and has
 * no button to stop it, so with the last card's glow (`pf-wake` in plan-flow.css) it is over within five seconds.
 */
export const LONGEST_RUN = 4_200;

export function planTimeline({ nodes: cards }: Pick<PlanGraphLayout, "nodes">, pace: Partial<Pace> = {}, longest = LONGEST_RUN): PlanTimeline {
  const { lead, dwell, speed } = { ...PACE, ...pace };
  const centres = cards.map(({ x, y, w, h }) => ({ x: x + w / 2, y: y + h / 2 }));
  const moves = centres.map(({ x, y }, i) => i ? Math.hypot(x - centres[i - 1].x, y - centres[i - 1].y) / speed : 0);
  // Squeeze the stays and the moves alike, so a long plan keeps its rhythm.
  const squeeze = Math.max(1, (cards.length * dwell + moves.reduce((sum, move) => sum + move, 0)) / (longest - lead));
  const nodes: PlanTimeline["nodes"] = [];
  let time = lead;
  for (const move of moves) {
    const arrive = time + move / squeeze;
    time = arrive + dwell / squeeze;
    nodes.push({ arrive: Math.round(arrive), leave: Math.round(time) });
  }
  return { nodes, lines: nodes.map(({ leave }, i) => i + 1 < nodes.length ? Math.round((leave + nodes[i + 1].arrive) / 2) : leave) };
}
