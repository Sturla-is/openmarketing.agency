/** Who the running card names: the agent at work and the one after it, from the campaign's board and its plan. */

import type { PlanFlow } from "@/lib/campaigns/plan-flow";
import { PERSON } from "@/lib/campaigns/plan-flow";
import { workNames, workWords } from "@/lib/campaigns/work-words";
import type { CampaignProgressSnapshot } from "@/lib/server/campaigns/campaign-progress";

type Board = CampaignProgressSnapshot["board"];
/** "First" is the plan's order, for when nobody can tell who is at work. */
export type Turn = { agent: string; text: string; state: "Now" | "Done" | "Starting" | "First" | "Next" };

/** At most two turns. `same` says whether a name of the plan and an id of the board are one agent. */
export function runningTurns(flow: PlanFlow | undefined, team: string[], board: Board | undefined, same: (a: string, b: string) => boolean): Turn[] {
  const work = flow?.steps.filter(({ agent }) => agent !== PERSON) ?? [];
  const tasks = board?.state === "ready" ? board.tasks.filter(({ assignee }) => team.includes(assignee)) : [];
  const running = tasks.filter(({ status }) => status === "running").sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  const last = tasks.filter(({ status, completedAt }) => status === "done" && completedAt).sort((a, b) => b.completedAt! - a.completedAt!)[0];
  const names = workNames(undefined, board?.state === "ready" ? board.tasks : undefined);
  // The plan says it in the owner's words; the board's title stands in for an agent the plan leaves out.
  const turn = ({ assignee, title }: { assignee: string; title: string }, state: "Now" | "Done"): Turn =>
    ({ agent: assignee, text: work.find(({ agent }) => same(agent, assignee))?.text ?? workWords(title, state === "Now" ? "now" : "done", names), state });
  const busy = running.filter(({ assignee }, index) => running.findIndex((each) => each.assignee === assignee) === index).slice(0, 2);
  const turns = busy.length ? busy.map((task) => turn(task, "Now")) : last ? [turn(last, "Done")]
    : work.slice(0, 1).map(({ agent, text }): Turn => ({ agent, text, state: board && board.state !== "ready" ? "First" : "Starting" }));
  if (turns.length !== 1) return turns;
  // An agent can have several steps in a row, and what comes next is someone else's.
  const at = work.findIndex(({ agent }) => same(agent, turns[0].agent));
  const next = at < 0 ? undefined : work.slice(at + 1).find(({ agent }) => !same(agent, turns[0].agent));
  return next ? [...turns, { agent: next.agent, text: next.text, state: "Next" }] : turns;
}
