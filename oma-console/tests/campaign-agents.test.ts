/** Verifies a campaign's Agents tab: the team's cards, each agent's current work, week, schedule and status, and its page. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { crewFace } from "../components/design-system/crew";
import {
  agentLabel, agentNow, agentRuns, agentTools, agentWeek, assetMaker, brokeOff, type TeamAgent,
} from "../lib/campaigns/campaign-agents";
import { activityDays } from "../lib/campaigns/campaign-overview";
import type { CampaignActivityEntry } from "../lib/server/campaigns/campaign-activity";
import type { CampaignProgressSnapshot } from "../lib/server/campaigns/campaign-progress";

// The campaign page draws the Approvals cards, whose server actions need a request; these tests render without one.
const require = createRequire(import.meta.url);
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "../app/actions/workspace.ts": { updateCampaignPublicationAction: async () => ({}), updateAppLoginAction: async () => ({}) },
  "../app/actions/tasks.ts": { answerBlockedTask: async () => ({}), operateTask: async () => ({}) },
  "../app/actions/chat.ts": { sendChatMessage: async () => ({ ok: true }) },
})) {
  const resolved = require.resolve(path);
  if (require.cache[resolved]) continue;
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
const { CampaignAgentsPanel } = require("../components/campaigns/campaign-agents.tsx") as typeof import("../components/campaigns/campaign-agents");

const agent = (id: string, fields: Partial<TeamAgent> = {}): TeamAgent =>
  ({ id: `bil__${id}`, name: `Buying-Intent ${id}`, description: `Does ${id} work.`, toolsets: [], jobs: [], ...fields });
const lead = agent("orchestrator", { description: "Keeps the search list sharp.", jobs: [{ id: "review", name: "campaign-review", schedule: "8 9 * * 1" }],
  toolsets: ["file", "web", "kanban", "browser", "camofox"], revision: "a".repeat(64) });
const scout = agent("researcher");
const writer = agent("writer");
const publisher = agent("publisher");
const analyst = agent("analyst");
const orchestrator = lead.id;

const task = (assignee: string, status: string, title: string, startedAt: number | null = null) => ({ id: `t-${assignee}-${status}`, title, status,
  assignee, createdAt: null, startedAt, completedAt: null, summary: "", failure: "" });
const snapshot = (tasks: ReturnType<typeof task>[], jobs: { agent: string; nextRun: string }[] = []) => ({
  board: { state: "ready", tasks },
  schedule: { state: "ready", jobs: jobs.map((job, index) => ({ id: String(index), name: "", schedule: "", state: "scheduled",
    lastRun: "", lastStatus: "", ...job })) },
  publications: { state: "ready", items: [], skipped: 0 },
}) as unknown as CampaignProgressSnapshot;

test("names the coordinator Team lead and other agents by role", () => {
  assert.equal(agentLabel(lead.id, orchestrator), "Team lead");
  assert.equal(agentLabel("bil__seo-specialist", orchestrator), "SEO specialist");
});

test("gives each role its mascot by whole words, so a researcher isn't taken for search work", () => {
  assert.equal(crewFace("Researcher"), "stone");
  assert.equal(crewFace("AI search specialist"), "clover");
  assert.equal(crewFace("Partner outreach"), "flower");
  assert.equal(crewFace("Art director"), "flower");
  assert.equal(crewFace("Founder Posts Orchestrator"), "blob");
  assert.equal(crewFace("Founder Posts Writer"), "cloud");
});

test("says what each agent is doing from its tasks, schedule and the drafts waiting", () => {
  const next = new Date(2026, 11, 9, 9, 0).toISOString();
  const board = snapshot([task(writer.id, "running", "Shortening the r/selfhosted reply"), task(scout.id, "todo", "Find threads"),
    task(scout.id, "ready", "Check rules"), task(analyst.id, "blocked", "Weekly report")], [{ agent: lead.id, nextRun: next }]);
  const context = { snapshot: board, running: true, waiting: 4, orchestrator };
  assert.deepEqual(agentNow(writer, context), { status: "working", now: "Shortening the r/selfhosted reply" });
  assert.deepEqual(agentNow(scout, context), { status: "idle", now: "2 tasks queued" });
  assert.deepEqual(agentNow(publisher, context), { status: "waiting", now: "Holding 4 until you approve" });
  assert.deepEqual(agentNow(analyst, context), { status: "stuck", now: "Needs you on “Weekly report”" });
  assert.match(agentNow(lead, context).now, /^Next run Wednesday/);
  assert.equal(agentNow(writer, { ...context, running: false }).status, "paused", "a paused campaign's agents are paused");
  assert.deepEqual(agentNow(scout, { ...context, snapshot: undefined }), { status: "idle", now: "Nothing queued" });
});

test("says who is making something for the Assets tab, and what it is when its task's title says so", () => {
  const made = (title: string, role = "designer") => assetMaker(snapshot([task(`bil__${role}`, "running", title)]).board, orchestrator)?.words;
  assert.equal(made("Make the cover image for the ad spy tools comparison"), "Designer is making the cover image for the ad spy tools comparison");
  assert.equal(made("Make the launch film, its cover and the 9:16 cut", "video-maker"), "Video maker is making the launch film, its cover and the 9:16 cut");
  // A title that has another step, or none that makes something, only says who.
  assert.equal(made("Make the gallery and check its order"), "Designer is making the first asset");
  assert.equal(made("Capture the live product and make the gallery"), "Designer is making the first asset");
  // Research, drafts and deliveries aren't for this tab.
  for (const role of ["researcher", "writer", "publisher", "orchestrator"]) assert.equal(made("Make the first article draft", role), undefined, role);
  const { board } = snapshot([task("bil__designer", "done", "Make the cover"), task("bil__designer", "todo", "Make the banner")]);
  assert.equal(assetMaker(board, orchestrator), undefined, "only what goes on now counts");
  const two = [task("bil__designer", "running", "Make the cover", 20), task("bil__video-maker", "running", "Make the film", 10)];
  assert.deepEqual(assetMaker(snapshot(two).board, orchestrator), { agent: "bil__video-maker", words: "Video maker is making the film" });
  assert.equal(assetMaker({ state: "unavailable" }, orchestrator), undefined);
  assert.equal(assetMaker(undefined, orchestrator), undefined);
});

test("describes when each agent runs and the tools it works with", () => {
  assert.equal(agentRuns(lead, orchestrator, true), "Every Monday at 09:08");
  assert.equal(agentRuns(publisher, orchestrator, true), "When you approve");
  assert.equal(agentRuns(publisher, orchestrator, false), "When given a task");
  assert.equal(agentRuns(scout, orchestrator, true), "When given a task");
  assert.deepEqual(agentTools(lead.toolsets), ["Web", "Task board", "Browser"]);
});

const noon = new Date(2027, 0, 1, 12, 0);
const session = (minutesAgo: number, title: string, fields: Partial<CampaignActivityEntry> = {}): CampaignActivityEntry =>
  ({ kind: "session", category: "worker", profile: lead.id, ref: `s-${minutesAgo}`, parent: null, title, at: noon.getTime() / 1000 - minutesAgo * 60,
    status: "ws_orphan_reap", messages: 40, tools: 20, ...fields });
const weekOf = (entries: CampaignActivityEntry[], tasks: Record<string, string> = {}) => {
  const rows = activityDays(entries, {}, noon, { tasks }).flatMap(({ rows: day }) => day);
  const { latest, count } = agentWeek(rows, { tasks });
  return { work: latest.map(({ what }) => what), count, rows: latest };
};

test("an agent's week is three different pieces of real work, each task once however often it was picked up", () => {
  const tasks = { t_1a2b3c: "Draft the G2 listing", t_4d5e6f: "Plan the next posts", t_7a8b9c: "Make the cover" };
  const week = weekOf([
    session(40, "Follow up on completed task t_1a2b3c"), session(60, "Plan the next posts #3"), session(80, "Plan the next posts #2"),
    session(90, "Plan the next posts"), session(100, "Follow up on completed task t_7a8b9c"), session(120, "Pick today’s directories"),
    session(130, "", { messages: 24, tools: 13 }), session(140, "Save the brief", { messages: 2, tools: 0 }),
    session(150, "Set up the activity watcher for umami"), session(160, "Build the site record"),
  ], tasks);
  assert.deepEqual(week.work, ["Plan the next posts", "Pick today’s directories", "Set up the activity watcher for Umami"]);
  assert.equal(week.count, 4, "the checks, the run that did nothing, the one without a title and the same task again don’t count");
});

test("a post is one piece of an agent's week however many tries it took, and two posts with the same words are two", () => {
  const [x, linkedin] = ["1", "2"].map((digit) => digit.repeat(32));
  const publications = Object.fromEntries([x, linkedin].map((id) => [id, { act: "post" as const, title: "Dark mode", out: true, outAt: noon.getTime() / 1000 - 3000 }]));
  const entries = [session(20, `Publish publication ${linkedin}`), session(40, `Publish publication ${x} #2`), session(90, `Publish publication ${x}`)];
  const rows = activityDays(entries, {}, noon, { publications }).flatMap(({ rows: day }) => day);
  const { latest, count } = agentWeek(rows, { publications });
  assert.deepEqual([latest.map(({ entry, what }) => `${entry.ref}: ${what}`), count], [["s-20: Posted “Dark mode”", "s-40: Posted “Dark mode”"], 2]);
});

test("the team lead's checks show only when there is nothing else, and so do sessions without a title", () => {
  const tasks = { t_1a2b3c: "Draft the G2 listing", t_7a8b9c: "Make the cover" };
  const checks = weekOf([session(40, "Follow up on completed task t_1a2b3c"), session(50, "Follow up on completed task t_7a8b9c"), session(55, "")], tasks);
  assert.deepEqual([checks.work, checks.count], [["Checked “Draft the G2 listing”", "Checked “Make the cover”"], 2]);
  assert.deepEqual(weekOf([session(40, ""), session(50, "")]), { work: ["Worked on a task"], count: 1, rows: weekOf([session(40, "")]).rows });
  assert.deepEqual(weekOf([session(40, "Save the brief", { tools: 0 })]), { work: [], count: 0, rows: [] });
});

test("scheduled runs count one by one and show once, and work that goes on or broke off isn't taken for done", () => {
  const review = (minutesAgo: number, fields: Partial<CampaignActivityEntry> = {}) =>
    session(minutesAgo, "oma:campaign-review · Jan 01 10:02", { category: "cron", status: "cron_complete", ...fields });
  const week = weekOf([session(5, "Draft the G2 listing", { status: "" }), session(45, "Draft the G2 listing"),
    review(60, { status: "cron_incomplete_no_output" }), review(1500), review(2900), review(4300, { status: "cron_suppressed", messages: 0, tools: 0 })]);
  assert.deepEqual([week.work, week.count], [["Draft the G2 listing", "Campaign review"], 4]);
  assert.deepEqual(week.rows.map((row) => [row.live, brokeOff(row)]), [[true, false], [false, true]]);
});

function render(props: Partial<ComponentProps<typeof CampaignAgentsPanel>> & { query?: string }) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, createElement(SearchParamsContext.Provider, { value: new URLSearchParams(props.query ?? "view=agents") as never },
    createElement(CampaignAgentsPanel, {
      campaign: { id: "bil", orchestrator, running: true, approves: true, editable: [lead.id] },
      agents: [scout, writer, lead, publisher, analyst], missing: ["bil__ghost"], waiting: 4, ...props,
    }))));
}

test("lists the team as cards, lead first, each turning over to its week and opening the agent's page", () => {
  const html = render({});
  assert.match(html, /<h2 class="agc-title">Your agents<\/h2><p>Six agents run this campaign\. Tap a card to see what they did this week\.<\/p>/);
  const cards = [...html.matchAll(/<b class="agc-name">([^<]+)<\/b>/g)].map(([, name]) => name);
  assert.deepEqual(cards, ["Team lead", "Researcher", "Writer", "Publisher", "Analyst", "Ghost"], "the lead first, then the saved order");
  // The lead wears the crown, and nobody has a number.
  assert.match(html, /<span class="agc-lead" title="Team lead"><svg[^>]*lucide-crown.*?<b class="agc-name">Team lead<\/b>/);
  assert.equal(html.match(/lucide-crown/g)?.length, 1);
  assert.doesNotMatch(html, />0\d</);
  assert.doesNotMatch(render({ agents: [lead], missing: [] }), /lucide-crown/, "an agent on its own leads nobody");
  assert.match(html, /aria-label="Researcher: see their work"/);
  assert.match(html, /<a class="agc-back-name" href="\/campaigns\/bil\?view=agents&amp;agent=bil__researcher">Researcher<\/a>/);
  assert.match(html, /<span class="agc-role">Keeps the search list sharp\.<\/span>/);
  assert.match(html, /No profile is saved for this agent yet\./);
  // The back's week is read only once a card is turned.
  assert.doesNotMatch(html, /agc-work/);
});

test("an agent's page shows who it is, its schedule to edit and a way back", () => {
  const html = render({ query: `view=agents&agent=${lead.id}` });
  assert.match(html, /href="\/campaigns\/bil\?view=agents"[^>]*>.*All agents</);
  assert.match(html, /Agents <span aria-hidden="true">\/<\/span> <strong>Team lead<\/strong>/);
  // It wears the same mascot as its card: the team lead is the blob.
  assert.match(html, /<article class="agt-card agt-hero" data-mascot="blob"[^>]*><span class="agt-fig"><img class="agc-mascot" src="\/design-system\/agents\/blob\.webp"/);
  assert.match(html, /<div class="agt-title"><h2 id="agt-h" class="agt-h">Team lead<\/h2><span class="agt-pill" data-status="idle">/);
  assert.match(html, /<p class="agt-d">Keeps the search list sharp\.<\/p>/);
  assert.match(html, /Runs: Every Monday at 09:08/);
  assert.match(html, /Uses: Web, Task board, Browser/);
  assert.match(html, /href="\/workspace\/agents\/bil__orchestrator"/);
  // Each schedule says what it is and when it runs, with its Edit schedule beside it.
  assert.match(html, /<li class="agt-schedule"><span class="agt-schedule-text"><strong>Campaign review<\/strong><span>Every Monday at 09:08<\/span><\/span>/);
  assert.match(html, /aria-label="Edit schedule for Campaign review \(Team lead\)"/);
  assert.match(html, /aria-current="true"[^>]*>.*?Team lead<\/a>/);
  assert.match(html, /Everything Team lead did, newest first/);
  // Another campaign's agents' schedules aren't editable here.
  assert.doesNotMatch(render({ query: `view=agents&agent=${scout.id}` }), /Edit schedule/);
});
