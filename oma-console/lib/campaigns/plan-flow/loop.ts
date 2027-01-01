/**
 * Where a plan that repeats starts over, how often, and that in words. Set-up is done once, so the work never goes back to
 * a card marked "First", and a round never opens with the owner's approval: something is made for it first. The drawing
 * and the line under it on the Plan tab both read it here, so they name the same card.
 */

import { isApproval, PERSON, type PlanFlow } from "./spec";

const setUp = (when = "") => /^(first|once)$/i.test(when);
const onCalendar = (when = "") => /^(hourly|daily|weekly|fortnightly|monthly|quarterly|every .+)$/i.test(when);
const units: Record<string, string> = {
  hourly: "hour", daily: "day", weekly: "week", fortnightly: "fortnight", monthly: "month", quarterly: "quarter",
};
const small = (text: string) => text[0].toLowerCase() + text.slice(1);
const large = (text: string) => text[0].toUpperCase() + text.slice(1);

/** The position of the card the loop goes back to: the first one that isn't set-up or the approval. */
export function loopStart({ steps }: Pick<PlanFlow, "steps">): number {
  return Math.max(0, steps.findIndex((step) => !setUp(step.when) && !isApproval(step)));
}

/** How often a loop's own label says it comes round: "Next week" is weekly, "Every Monday" is just that. */
function said(loop = ""): string | undefined {
  if (onCalendar(loop)) return small(loop);
  return Object.entries(units).find(([, unit]) => new RegExp(`\\b${unit}\\b`, "i").test(loop))?.[0];
}

/** How often the loop comes round: as its label says, or else as often as its first card happens, or its last, when that goes by the calendar. */
export function loopRhythm(flow: PlanFlow): string | undefined {
  const cards = [flow.steps[loopStart(flow)], flow.steps[flow.steps.length - 1]];
  const when = cards.map((step) => step.when).find((each) => onCalendar(each));
  return said(flow.loop) ?? (when && small(when));
}

/** "Next week" and "Next Monday" say when the next round comes, "Next article" what it is about. */
const times = "hour|day|morning|week|weekend|fortnight|month|quarter|season|year|(?:mon|tues|wednes|thurs|fri|satur|sun)day";
const nextTime = new RegExp(`^next (?:${times})$`, "i");
const nextThing = new RegExp(`^next (?!(?:${times})\\b)(.+)$`, "i");

/**
 * How the sentence opens: with when the next round comes, as "The next week," or "Every Monday,". A label that says it in
 * another way opens it as it is, such as "Twice a week:" or "New release:"; "Next article" is told further on.
 */
function opens(loop: string): string {
  if (nextTime.test(loop)) return `The ${small(loop)},`;
  const often = onCalendar(loop) ? small(loop) : undefined;
  if (often) return `${units[often] ? `Every ${units[often]}` : large(often)},`;
  return nextThing.test(loop) ? "Then" : `${large(loop)}:`;
}

/**
 * What comes after the last card, in one sentence: who starts the next round and with what, or that the plan runs once.
 * `label` is the name of the agent on the card it starts over at.
 */
export function afterLast(flow: PlanFlow, label: string): string {
  if (!flow.loop) return `It runs once, and ends with “${flow.steps[flow.steps.length - 1].title}”.`;
  const { title, text, agent } = flow.steps[loopStart(flow)];
  const thing = (nextThing.exec(flow.loop) ?? nextThing.exec(title))?.[1];
  const you = agent === PERSON;
  // "the team lead", but "the SEO writer".
  const who = you ? "you" : `the ${/^\p{Lu}{2}/u.test(label) ? label : small(label)}`;
  const starts = !thing ? `${you ? "go" : "goes"} back to “${title}”`
    : /^picks?\b/i.test(text) ? `${you ? "pick" : "picks"} the next ${thing}` : `${you ? "move" : "moves"} on to the next ${thing}`;
  return `${opens(flow.loop)} ${who} ${starts}, and it starts again.`;
}

/** The loop's label with its rhythm, unless it says that itself: "Next article · daily", "Next week". */
export function loopLabel(flow: PlanFlow): string | undefined {
  const often = loopRhythm(flow);
  return !flow.loop || !often || said(flow.loop) ? flow.loop : `${flow.loop} · ${often}`;
}
