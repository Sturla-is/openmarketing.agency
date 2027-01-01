/**
 * How the Agents tab describes a campaign's team: each agent's short name, its place in the flow of work, what it's
 * doing now, when it runs, its status and what it did this week, worked out from the saved agents, the Kanban board,
 * the schedules and the activity.
 */

import { roleLabel } from "@/components/design-system/crew";
import { activityText, type ActivityRow } from "./campaign-overview";
import { describeSchedule } from "./job-schedule";
import { quoted, workNames, workWords, type WorkNames } from "./work-words";
import { agentRole } from "@/lib/onboarding/onboarding-progress";
import type { CampaignProgressSnapshot } from "@/lib/server/campaigns/campaign-progress";

export type TeamAgent = {
  id: string;
  /** The saved name, such as "Authority & Digital PR Writer". */
  name: string;
  description: string;
  toolsets: string[];
  jobs: { id?: string; name: string; schedule: string; timezone?: string; repeat?: number }[];
  revision?: string;
};

/** An agent's short name: "Team lead" for the campaign's coordinator, otherwise its role, such as "Researcher". */
export function agentLabel(id: string, orchestrator: string | undefined) {
  return id === orchestrator ? "Team lead" : roleLabel(agentRole(id));
}

/** The role that picks an agent's face: the coordinator is always the lead. */
export function agentFaceRole(id: string, orchestrator: string | undefined) {
  return id === orchestrator ? "lead" : agentRole(id);
}

type Stage = "find" | "lead" | "make" | "publish" | "aside";

function stage(id: string, orchestrator: string | undefined): Stage {
  if (id === orchestrator) return "lead";
  const role = agentRole(id);
  if (/analy|report|metric/i.test(role)) return "aside";
  if (/publish|schedul|distribut|send/i.test(role)) return "publish";
  if (/research|scout|prospect|monitor|listen|find/i.test(role)) return "find";
  if (/lead|orchestrat|coordinat/i.test(role)) return "lead";
  return "make";
}

export type AgentStatus = "working" | "waiting" | "stuck" | "idle" | "paused";
export const statusLabels: Record<AgentStatus, string> = {
  working: "Working", waiting: "Waiting for you", stuck: "Stuck", idle: "Idle", paused: "Paused",
};

const nextRunFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", hour: "numeric", minute: "2-digit" });

/** What an agent is doing now and its status, from its Kanban tasks, its schedule and the drafts waiting for approval. */
export function agentNow(agent: TeamAgent, { snapshot, running, waiting, orchestrator, names }: {
  snapshot?: CampaignProgressSnapshot;
  /** Whether the campaign is running; a paused campaign's agents are paused too. */
  running: boolean;
  /** Drafts waiting for the reviewer's approval, which the publisher holds. */
  waiting: number;
  orchestrator?: string;
  /** What the posts and tasks its cards are about are called. */
  names?: WorkNames;
}): { status: AgentStatus; now: string } {
  const tasks = snapshot?.board.state === "ready" ? snapshot.board.tasks.filter(({ assignee }) => assignee === agent.id) : [];
  const busy = tasks.find(({ status }) => status === "running");
  const blocked = tasks.find(({ status }) => status === "blocked" || status === "failed");
  const queued = tasks.filter(({ status }) => ["todo", "ready", "triage"].includes(status)).length;
  const next = (snapshot?.schedule.jobs ?? []).filter((job) => job.agent === agent.id && job.nextRun)
    .map(({ nextRun }) => new Date(nextRun)).filter((date) => !Number.isNaN(date.getTime()))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const holding = stage(agent.id, orchestrator) === "publish" && waiting > 0;
  const now = busy ? workWords(busy.title, "now", names) || "Working on a task"
    : blocked ? `Needs you on ${quoted(workWords(blocked.title, "next", names) || "a task")}`
      : holding ? `Holding ${waiting} until you approve`
        : queued ? `${queued} ${queued === 1 ? "task" : "tasks"} queued`
          : next ? `Next run ${nextRunFormat.format(next)}`
            : "Nothing queued";
  const status: AgentStatus = !running ? "paused" : busy ? "working" : blocked ? "stuck" : holding ? "waiting" : "idle";
  return { status, now };
}

/** The roles whose work the Assets tab shows. What a writer drafts waits in Approvals instead. */
const makesAssets = /design|illustrat|visual|photo|image|video|film|animat|producer/i;

/**
 * Who is making something for the Assets tab right now, the one longest at it first, and the words for it: "Designer is
 * making the cover image for the spring guide", or "the first asset" when its task's title doesn't say what it makes.
 */
export function assetMaker(board: CampaignProgressSnapshot["board"] | undefined, orchestrator: string | undefined) {
  if (board?.state !== "ready") return undefined;
  const task = board.tasks.filter(({ status, assignee }) => status === "running" && makesAssets.test(agentRole(assignee)))
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))[0];
  if (!task) return undefined;
  const made = /^make (.+)$/i.exec(workWords(task.title, "now", workNames(undefined, board.tasks)))?.[1];
  // A title with a second step, such as "Make the gallery and check its order", doesn't fit into the sentence.
  const fits = made && !/ and (?!the |an? |its |your |\d)/i.test(made);
  return { agent: task.assignee, words: `${agentLabel(task.assignee, orchestrator)} is making ${fits ? made : "the first asset"}` };
}

/** A run that broke off before it was done, such as a scheduled check whose session was cut. */
export const brokeOff = ({ stuck, entry }: ActivityRow) => stuck || /incomplete/i.test(entry.status);

/**
 * An agent's week as its card shows it: three different pieces of its latest work, and how many there were. `rows` are
 * its sessions, newest first. All sessions of one task are one piece, and so are all tries to send one post; each scheduled
 * run is one of its own. Left out are runs that used no tool, as they did nothing, and the sessions without a title, which
 * are helpers and short tries on the way to one that has it. The team lead's checks of others' work count only when there
 * is nothing else.
 */
export function agentWeek(rows: ActivityRow[], names?: WorkNames): { latest: ActivityRow[]; count: number } {
  const worked = rows.filter(({ live, entry }) => live || entry.tools > 0);
  const titled = worked.filter(({ entry }) => entry.title.trim() || entry.category === "cron");
  const pieces = [titled.filter(({ check }) => !check), titled, worked].find(({ length }) => length) ?? [];
  // The same words as it goes on and once it is done, so a task picked up again isn't two.
  const piece = ({ entry, delivery }: ActivityRow) => delivery?.id ?? activityText(entry, false, names);
  const told = new Set<string>();
  const latest = pieces.filter((row) => !told.has(piece(row)) && told.add(piece(row)));
  return { latest: latest.slice(0, 3), count: new Set(pieces.map((row) => row.entry.category === "cron" ? row.entry.ref : piece(row))).size };
}

/** When an agent runs: its schedules in words, or on demand. */
export function agentRuns(agent: TeamAgent, orchestrator: string | undefined, approves: boolean) {
  const schedules = agent.jobs.map(({ schedule }) => schedule && describeSchedule(schedule)).filter(Boolean);
  if (schedules.length) return [...new Set(schedules)].join(" · ");
  if (approves && stage(agent.id, orchestrator) === "publish") return "When you approve";
  return agent.id === orchestrator ? "When work comes in" : "When given a task";
}

const toolsetLabels: Record<string, string> = {
  web: "Web", browser: "Browser", camofox: "Browser", kanban: "Task board", image_gen: "Images", vision: "Images",
  tts: "Voice", email: "Email", delegation: "Other agents", code_execution: "Code",
};

/** The tools an agent works with, in words, leaving out the plumbing every agent has (files, memory, terminal…). */
export function agentTools(toolsets: string[]) {
  return [...new Set(toolsets.map((toolset) => toolsetLabels[toolset]).filter(Boolean))];
}
