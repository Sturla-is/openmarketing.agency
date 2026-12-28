/**
 * `read_today`: one short answer to "what's new, and what needs me?". It says the same as Approvals and the Calendar,
 * from the same reads and in the same words, but each item is a few plain lines: agents' own notes, previews and
 * accounts stay in list_approvals and read_publication.
 */

import { loadApprovalQueue } from "@/app/(console)/(workspace)/approvals/load-queue";
import {
  approvesWithAll, blockedLine, cardState, cardWhen, fixLabel, isSubmission, plainWords, queueRows, rowSummary, type Row,
} from "@/app/(console)/(workspace)/approvals/queue";
import { missedTime } from "@/lib/campaigns/campaign-overview";
import { approvalPath, blockedTaskPath } from "@/lib/shared/console-links";
import { shapeLabel } from "@/lib/publications/draft-identity";
import { isLaunchFilm } from "@/lib/publications/launch-film";
import { platformName, sentListing, sentListingLine } from "@/lib/publications/publication-labels";
import { savedTimeZone } from "@/lib/settings/time-zone";
import { loadPublicationCalendar, type CalendarPublication, type CampaignPublication } from "@/lib/server/publications/agent-publications";
import { workspaceRequest } from "@/lib/server/agent/agent-workspace";
import { readSandboxApprovals } from "@/lib/server/sandbox/sandbox-approvals";
import { defineTool, type ToolContext } from "../registry";
import { ownerOrigin } from "./ask-owner";
import { ensureAgentSetup } from "./chat-shared";

const DAY_MS = 86_400_000;
/** Items a list shows. More than this isn't a short answer; `more` counts the rest. */
const SHOWN = 10;

/** The owner's saved time zone, or UTC when none is saved or it can't be read. */
async function ownerTimeZone(): Promise<string> {
  try {
    const { timezone } = savedTimeZone.parse(await workspaceRequest("/workspace/agents/default/timezone"));
    new Intl.DateTimeFormat("en-GB", { timeZone: timezone || "UTC" });
    return timezone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Cut at a word, and never inside a Markdown link: half an address is worse than none. */
function shorten(text: string, limit: number) {
  const words = text.trim();
  if (words.length <= limit) return words;
  return words.slice(0, limit).replace(/\s+\S*$/, "").replace(/!?\[[^\]]*(?:\]\([^)]*)?$/, "").trimEnd() + "…";
}

/** What the owner should know before a yes, and "" when a yes is all it takes. */
function beforeYes(item: CampaignPublication, now: number) {
  if (isLaunchFilm(item)) return "Watch the film first, then say if you like it.";
  if (item.accountChoice === "choose") return "Choose the account it goes out from.";
  if (missedTime(item, now) !== null) return "Its time has passed. Post it now, or pick a new time.";
  if (!item.content.text.trim() && !item.content.media.length) return "It has no words or pictures yet. Open it first.";
  return item.platformWait?.reason ?? "";
}

type Format = (at: Date) => string;

function draftOut(row: Extract<Row, { type: "draft" }>, now: number, format: Format, link: (path: string) => string) {
  const { campaignId, campaignName, publication: item } = row.entry;
  const note = beforeYes(item, now);
  return {
    title: rowSummary(row), kind: shapeLabel(item), platform: platformName(item.platform), campaign: campaignName,
    text: shorten(plainWords(item.content.text), 280), when: cardWhen(row, now, format), ...(note && { note }),
    /** A plain yes sends it as it is. Otherwise `note` says what has to be settled first. */
    canApprove: approvesWithAll(item, now),
    link: link(approvalPath(campaignId, item.id)),
    ids: { campaign_id: campaignId, publication_id: item.id, revision: item.revision, schedule_version: item.scheduleVersion },
  };
}

function needOut(row: Row, now: number, format: Format, link: (path: string) => string) {
  if (row.type === "task") {
    const { task } = row;
    const answers = task.stopped ? [] : task.block?.options ?? [];
    return {
      title: task.title, ask: shorten(task.summary || blockedLine(row), 400), campaign: task.campaign?.name ?? task.boardName,
      when: cardWhen(row, now, format), ...(answers.length ? { answers } : { button: fixLabel(row) }),
      link: link(blockedTaskPath(task.board, task.id)),
      ids: { board: task.board, task_id: task.id, ...(task.block && { block_event: task.block.event }) },
    };
  }
  const { campaignId, campaignName, publication: item } = row.entry;
  const ready = cardState(row) === "ready";
  return {
    title: rowSummary(row), ask: ready ? "Approved. Post it from your own account." : shorten(blockedLine(row), 400), campaign: campaignName,
    when: cardWhen(row, now, format), button: ready ? "Post it" : fixLabel(row), link: link(approvalPath(campaignId, item.id)),
    ids: { campaign_id: campaignId, publication_id: item.id },
  };
}

function calendarOut(item: CalendarPublication, format: Format) {
  const platform = platformName(item.platform);
  return {
    // Every listing of a brand has the brand's name as its title, so the directory is what tells them apart.
    title: sentListing(item) ? sentListingLine(platform)
      : isSubmission(item) ? `${item.kind === "product-launch" ? "Launch" : "Listing"} on ${platform}`
        : shorten(plainWords(item.title || item.excerpt), 80) || platform,
    platform, campaign: item.campaignName, when: item.at ? format(new Date(item.at)) : "",
    ...(item.status === "published" ? item.url && { url: item.url } : { ids: { campaign_id: item.campaignId, publication_id: item.id } }),
  };
}

const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`;

/** The answer in a sentence or two: "5 drafts wait for your yes. 11 things need you." */
function headline(yes: number, needs: number, asked: number, sent: number) {
  const waiting = [yes && `${count(yes, "draft waits", "drafts wait")} for your yes.`, needs && `${count(needs, "thing needs", "things need")} you.`,
    asked && `${count(asked, "request from your agents waits", "requests from your agents wait")} for you in the Console.`]
    .filter(Boolean).join(" ") || "Nothing waits for you.";
  return sent ? `${waiting} ${count(sent, "thing", "things")} went out in the last 24 hours.` : waiting;
}

async function readToday(context: ToolContext, now: number) {
  const range = { start: new Date(now - DAY_MS).toISOString(), end: new Date(now + DAY_MS).toISOString() };
  const [queue, calendar, timeZone, sandbox] = await Promise.all([
    loadApprovalQueue({}), loadPublicationCalendar(range).catch(() => null), ownerTimeZone(), readSandboxApprovals(),
  ]);
  // Only how many: what they ask is for the owner in the Console, and no client may answer them.
  const asked = sandbox.items.filter((item) => item.state === "pending").length;
  const dayTime = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const format: Format = (at) => dayTime.format(at).replace(",", "");
  const link = (path: string) => ownerOrigin(context) + path;

  const { drafts, blockers } = queueRows(queue.groups, queue.blocked.items);
  const yes = drafts.filter((row): row is Extract<Row, { type: "draft" }> => row.type === "draft" && cardState(row) === "approval");
  const needs = [...drafts.filter((row) => cardState(row) !== "approval"), ...blockers];
  const at = (item: CalendarPublication) => item.at ? Date.parse(item.at) : NaN;
  const went = (calendar?.publications ?? []).filter((item) => item.status === "published" && at(item) <= now && at(item) >= now - DAY_MS)
    .sort((a, b) => at(b) - at(a));
  // One the owner posts from their own account never goes out by itself.
  const going = (calendar?.publications ?? []).filter((item) => (item.status === "approved" || item.status === "publishing")
    && item.delivery !== "person" && item.deliveryState !== "blocked" && at(item) > now && at(item) <= now + DAY_MS).sort((a, b) => at(a) - at(b));

  // A list that couldn't be read is said, so an empty answer never passes for "nothing waits".
  const problems = [
    queue.error, queue.blocked.error, ...queue.groups.flatMap(({ name, error }) => error ? [`${name}: ${error}`] : []),
    sandbox.errors.length && "Couldn’t check whether your agents asked for something.",
    !calendar && "Couldn’t read what went out and what goes out next.",
    (calendar?.unavailableCampaigns.length || calendar?.truncated) && "Some posts are missing from what went out and what goes out next.",
  ].filter((problem): problem is string => Boolean(problem));
  const needsCount = needs.length + queue.blocked.more;
  const more = {
    ...(yes.length > SHOWN && { toApprove: yes.length - SHOWN }), ...(needsCount > SHOWN && { needsYou: needsCount - Math.min(needs.length, SHOWN) }),
    ...(went.length > SHOWN && { wentOut: went.length - SHOWN }), ...(going.length > SHOWN && { goesOut: going.length - SHOWN }),
  };
  return {
    line: !queue.groups.length && !queue.error && !asked ? "No campaigns yet." : headline(yes.length, needsCount, asked, went.length),
    ...(problems.length && { problems }),
    timeZone,
    toApprove: yes.slice(0, SHOWN).map((row) => draftOut(row, now, format, link)),
    needsYou: needs.slice(0, SHOWN).map((row) => needOut(row, now, format, link)),
    wentOut: went.slice(0, SHOWN).map((item) => calendarOut(item, format)),
    goesOut: going.slice(0, SHOWN).map((item) => calendarOut(item, format)),
    ...(Object.keys(more).length && { more }), ...(asked && { agentsAsk: asked }),
    links: { approvals: link("/approvals"), calendar: link("/calendar") },
  };
}

export const readTodayTool = defineTool({
  name: "read_today",
  title: "What needs you today",
  description: "What's new and what needs the owner right now, across every campaign, in one short answer. Start here for \"what's "
    + "new?\", \"what waits for me?\" or a daily check. `toApprove`: drafts to approve. `needsYou`: questions and steps only the "
    + "owner can do. `wentOut` and `goesOut`: the last and next 24 hours. `more` counts what each list leaves out. `agentsAsk`: "
    + "requests only the owner can answer, in the Console's Approvals (`links.approvals`). Times are in "
    + "`timeZone`. When `canApprove` is true, `ids` are the inputs approve_publication takes; otherwise settle `note` first "
    + "(post_publication_now, schedule_publication). `answers` are options for answer_blocked_task: pass `ids` and the answer's "
    + "index as `option`. `text` is shortened: read_publication has all of it, list_approvals the whole queue. `ids` are for tools, not for the owner.",
  access: "read",
  input: {},
  covers: ["page:app/(console)/(workspace)/home/page.tsx", "page:app/(console)/(workspace)/approvals/page.tsx"],
  run: async (_input, context) => {
    ensureAgentSetup(context.user.id);
    return readToday(context, Date.now());
  },
});
