/**
 * What an MCP client reads and shows for "what needs me?" and "how is it going?": read_today, read_results, and the cards
 * a client orders with the show_ tools.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { getDb } from "../lib/db";
import { registerUser } from "../lib/server/identity/users";
import { mcpInstructions } from "../lib/server/mcp/instructions";
import { createMcpApiKey, setMcpServerEnabled } from "../lib/server/mcp/keys";

const require = createRequire(import.meta.url);
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;
let handleMcpRequest!: typeof import("../lib/server/mcp/server").handleMcpRequest;
let allTools!: typeof import("../lib/server/mcp/tools").allTools;

const directory = mkdtempSync(join(tmpdir(), "oma-mcp-results-"));
process.env.OMA_DATA_DIR = directory;
process.env.OMA_CONSOLE_DB_ROLLBACK = "1";
const socket = join(directory, "workspace.sock");

const hour = 3_600_000, day = 24 * hour;
const midnight = Math.floor(Date.now() / day) * day;
const iso = (at: number) => new Date(at).toISOString().replace("Z", "+00:00");
const agentNote = "INTERNAL: verified claims against the brand file.";

const draft = (id: string, extra: object = {}) => ({
  id: id.repeat(32), revision: 2, approval: null, result: null, task_id: null, created_at: "test", updated_at: "test", status: "pending_approval",
  platform: "linkedin", kind: "post", account: { id: "acct", name: "Acme" }, rationale: agentNote,
  content: { text: `Post ${id}. ` + "Scheduling should not take your whole Monday. ".repeat(20) },
  scheduled_at: iso(midnight + 2 * day + 9 * hour), schedule_version: 3, schedule_editable: true, can_post_now: true, ...extra,
});
const calendarItem = (id: string, status: string, at: number, extra: object = {}) => ({
  campaign_id: "blog", campaign_name: "SEO blog", id: id.repeat(32), revision: 1, status, kind: "post", platform: "x", title: `Post ${id}`,
  excerpt: "Text", media_count: 0, schedule_version: 1, schedule_editable: true, calendar_at: iso(at), calendar_basis: "scheduled", ...extra,
});
const campaign = (id: string, name: string, extra: object = {}) => ({
  id, name, description: "", playbookId: "growth", version: "1", orchestrator: `${id}__lead`, agentIds: [`${id}__lead`], goals: [], plans: [], board: "",
  installationState: "installed", lifecycleState: "resumed", mode: "approve",
  configuration: { revision: "a".repeat(64), provider: "", modelId: "", baseUrl: "", hasModelKey: false, mode: "approve", asksBadges: false, badges: null }, ...extra,
});
const measure = (id: string, label: string, unit = "count", headline = true) => ({
  id, label, question: `How many ${label}?`, source: "google-analytics", metric: id, unit, window: "daily", how: "GA4", headline });
const plans: Record<string, unknown> = {
  blog: { summary: "", created_at: iso(midnight), gaps: [{ label: "Leads", reason: "No form yet" }],
    measures: [measure("visits", "Visits"), measure("ctr", "Click rate", "ratio"), measure("scrolls", "Scrolls", "count", false)] },
  posts: { summary: "", created_at: iso(midnight), gaps: [], measures: [measure("visits", "Visits"), measure("likes", "Likes")] },
};
const saved = (id: string, metric: string, values: number[], unit = "count") => values.map((value, index) => ({
  id: index + 1, source: "google-analytics", account: id, metric, unit, dimensions: {}, value,
  period_start: iso(midnight - (values.length - index) * day), period_end: iso(midnight - (values.length - index - 1) * day), collected_at: iso(midnight),
}));
const observations: Record<string, unknown[]> = {
  blog: [...saved("blog", "visits", [10, 20, 30]), ...saved("blog", "ctr", [0.08], "ratio")], posts: saved("posts", "visits", [4, 5]),
};

let calendarFails = false;
let queueEmpty = false;
let asks: object[] = [];
const writes: string[] = [];
const server = createServer(async (request, response) => {
  for await (const chunk of request) void chunk;
  const path = request.url ?? "", json = (value: unknown, status = 200) => response.writeHead(status).end(JSON.stringify(value));
  if (request.method !== "GET") writes.push(path);
  if (path === "/workspace") {
    return json({ brands: [], playbooks: [], agents: [], skipped: 0, campaigns: [campaign("blog", "SEO blog"), campaign("posts", "Founder posts", { lifecycleState: "paused" }),
      campaign("later", "Not started", { installationState: "draft" })] });
  }
  if (path.startsWith("/workspace/campaigns/blog/publications")) {
    return json({ campaign_id: "blog", mode: "approve", publications: queueEmpty ? [] : [draft("a"), draft("b", { scheduled_at: iso(Date.now() - hour) })] });
  }
  if (/^\/workspace\/campaigns\/\w+\/publications/.test(path)) return json({ campaign_id: path.split("/")[3], mode: "approve", publications: [] });
  if (path === "/workspace/sandbox/approvals") return json({ approvals: asks });
  if (path === "/workspace/tasks") {
    return json({ boards: [{ slug: "campaign-blog", name: "SEO blog", unavailable: false, tasks: queueEmpty ? [] : [
      { id: "t1", title: "Pick a cover color", status: "blocked", assignee: "blog__writer", createdAt: 1, summary: "", failure: "", commentCount: 0 }] }] });
  }
  if (path === "/workspace/tasks/campaign-blog/t1") {
    return json({ task: { id: "t1", title: "Pick a cover color", status: "blocked", assignee: "blog__writer", createdAt: 1, summary: "", failure: "" },
      body: agentNote, blockReason: agentNote,
      comments: [{ id: 1, author: "blog__writer", body: agentNote, userSummary: "Which color should the cover have?", at: 1 }],
      block: { event: 7, options: ["Blue", "Green"], at: Math.floor(Date.now() / 1000) - 7200 } });
  }
  if (path.startsWith("/workspace/calendar?")) {
    if (calendarFails) return json({ message: "down" }, 503);
    return json({ start: "s", end: "e", truncated: false, unavailable_campaigns: [], publications: queueEmpty ? [] : [
      calendarItem("c", "published", Date.now() - 2 * hour, { url: "https://x.com/acme/status/1", calendar_basis: "published" }),
      calendarItem("d", "approved", Date.now() + 2 * hour), calendarItem("e", "approved", Date.now() + 3 * hour, { delivery: "person" })] });
  }
  if (path === "/workspace/agents/default/timezone") return json({ timezone: "Asia/Kathmandu" });
  const [, , , id, part] = path.split(/[/?]/);
  if (part === "monitoring") return json({ plan: plans[id] ?? null, planning: false });
  if (part === "analytics") return json({ campaign_id: id, observations: observations[id] ?? [], last_collected_at: iso(midnight), next_cursor: null });
  if (part === "work") {
    return json({ updatedAt: iso(midnight), sections: id === "blog" ? [{ id: "articles", title: "Articles", facts: [],
      stages: [{ id: "live", label: "Live", count: 3 }, { id: "idea", label: "Ideas", count: 0 }] }] : [] });
  }
  json({ message: "Unknown workspace request." }, 404);
});

let writeKey = "", readKey = "";
before(async () => {
  ({ handleMcpRequest } = await import("../lib/server/mcp/server"));
  ({ allTools } = await import("../lib/server/mcp/tools"));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;
  const ownerId = (await registerUser({ email: "owner@example.test", password: "Test-Passw0rd!" })).id;
  getDb().prepare("UPDATE users SET agent_setup_complete = 1 WHERE id = ?").run(ownerId);
  setMcpServerEnabled(true);
  writeKey = createMcpApiKey(ownerId, { name: "Agent" }).key;
  readKey = createMcpApiKey(ownerId, { name: "Reader", scopes: ["oma:read"] }).key;
});
after(async () => {
  delete process.env.OMA_WORKSPACE_SOCKET;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  getDb().close();
  rmSync(directory, { recursive: true, force: true });
});

async function connect(key: string) {
  const client = new Client({ name: "oma-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://oma.test/mcp"), {
    requestInit: { headers: { Authorization: `Bearer ${key}` } }, fetch: (url, init) => handleMcpRequest(new Request(url, init)),
  }));
  return client;
}
async function call(name: string, args: Record<string, unknown> = {}) {
  const client = await connect(readKey);
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  const text = (result.content as Array<{ text: string }>)[0].text;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { failed: result.isError === true, text, json: () => JSON.parse(text), card: result.structuredContent as any };
}

test("a card that shows campaigns brings each one's own colour, and the words beside it don't", async () => {
  const { card, text } = await call("show_approvals");
  assert.deepEqual([card.campaignTones.blog, card.campaignTones.posts], ["mint", "lemon"]);
  assert.equal(new Set(Object.values(card.campaignTones)).size, 3);
  assert.doesNotMatch(text, /campaignTones/);
  assert.doesNotMatch((await call("list_approvals")).text, /"tone"/, "to a model, a campaign's tone is how it speaks");
  assert.deepEqual((await call("show_campaigns")).card.campaignTones, card.campaignTones);
  assert.equal((await call("show_tasks")).card.campaignTones, undefined);
});

test("the guide fits the shortest client limit and only offers what the connection can do", () => {
  const full = mcpInstructions({ scopes: ["oma:read", "oma:write"] }), reader = mcpInstructions({ scopes: ["oma:read"] });
  for (const text of [full, reader]) assert.ok(text.length < 2048, String(text.length));
  assert.match(full, /send_chat_message/);
  assert.doesNotMatch(reader, /send_chat_message|schedule_publication/);
  assert.match(reader, /only read/);
  const names = new Set(allTools().map((tool) => tool.name));
  for (const name of full.match(/\b(?:read|list|show|send|schedule)_[a-z_]*[a-z]\b/g) ?? []) assert.ok(names.has(name), name);
});

test("reading never draws a card: only show_ tools and the forms for a secret have one", () => {
  const drawing = allTools().filter((tool) => tool.app && tool.app !== "secret").map((tool) => tool.name);
  assert.deepEqual(drawing.filter((name) => !name.startsWith("show_")), []);
  assert.ok(allTools().filter((tool) => tool.name.startsWith("show_")).every((tool) => tool.app && tool.access === "read"));
});

test("read_today says what waits and what went out in the owner's time, without agents' notes", async () => {
  const { json, text, card } = await call("read_today");
  assert.equal(card, undefined);
  const today = json();
  assert.equal(today.line, "2 drafts wait for your yes. 1 thing needs you. 1 thing went out in the last 24 hours.");
  assert.equal(today.timeZone, "Asia/Kathmandu");
  const [first, late] = [...today.toApprove].sort((a: { canApprove: boolean }, b: { canApprove: boolean }) => Number(b.canApprove) - Number(a.canApprove));
  assert.equal(first.canApprove, true);
  // 09:00 UTC is 14:45 in Kathmandu.
  assert.match(first.when, /^Goes live \w{3} 14:45$/);
  assert.deepEqual(first.ids, { campaign_id: "blog", publication_id: "a".repeat(32), revision: 2, schedule_version: 3 });
  assert.ok(first.text.length <= 281 && first.text.endsWith("…"));
  assert.equal(late.canApprove, false);
  assert.match(late.note, /time has passed/);
  assert.equal(today.needsYou[0].ask, "Which color should the cover have?");
  assert.deepEqual([today.needsYou[0].answers, today.needsYou[0].ids], [["Blue", "Green"], { board: "campaign-blog", task_id: "t1", block_event: 7 }]);
  assert.deepEqual(today.wentOut.map((item: { url: string }) => item.url), ["https://x.com/acme/status/1"]);
  // The one the owner posts from their own account doesn't go out by itself.
  assert.deepEqual(today.goesOut.map((item: { title: string }) => item.title), ["Post d"]);
  assert.doesNotMatch(text, /INTERNAL/);
});

test("an unread list is said, so it never passes for nothing to do", async () => {
  queueEmpty = true;
  try {
    assert.equal((await call("read_today")).json().line, "Nothing waits for you.");
    calendarFails = true;
    assert.deepEqual((await call("read_today")).json().problems, ["Couldn’t read what went out and what goes out next."]);
  } finally {
    queueEmpty = calendarFails = false;
  }
});

test("read_today counts what agents ask in the sandbox, and says no more about it", async () => {
  const ask = (id: string, state: string) => ({ id, agent: "default", target: "blog", action: "delete", summary: "Delete the campaign blog", details: [],
    irreversible: true, created_at: iso(Date.now() - hour), expires_at: iso(Date.now() + hour), state, result: null });
  queueEmpty = true;
  asks = [ask("one", "pending"), ask("two", "done")];
  try {
    const { json, text } = await call("read_today");
    assert.equal(json().line, "1 request from your agents waits for you in the Console.");
    assert.equal(json().agentsAsk, 1);
    assert.doesNotMatch(text, /Delete the campaign/);
  } finally {
    queueEmpty = false;
    asks = [];
  }
});

test("a show_ tool gives the card everything and the model one line", async () => {
  const { card, json } = await call("show_today");
  assert.equal(card.toApprove.length, 2);
  assert.deepEqual(Object.keys(json()), ["shown"]);
});

test("read_results answers for every started campaign in one call and starts no work", async () => {
  const { campaigns } = (await call("read_results")).json();
  assert.deepEqual(campaigns.map(({ id, state }: { id: string; state: string }) => [id, state]), [["blog", "running"], ["posts", "paused"]]);
  const [blog, posts] = campaigns;
  assert.deepEqual(blog.did, ["Articles: 3 live"]);
  assert.deepEqual(blog.numbers.map(({ number, value, before, format }: Record<string, unknown>) => [number, value, before, format]),
    [["visits", 30, 20, undefined], ["ctr", 0.08, undefined, "ratio"]]);
  assert.deepEqual([blog.otherNumbers, blog.notMeasuredYet], [[{ number: "scrolls", name: "Scrolls" }], ["Leads"]]);
  assert.equal(posts.numbers[1].value, null, "nothing saved is not zero");
  assert.deepEqual((await call("read_results", { campaigns: ["blog"] })).json().campaigns[0].numbers.length, 3);
  assert.match((await call("read_results", { campaigns: ["nope"] })).text, /No started campaign has the id \\?"nope\\?"\. Started campaigns: blog \(SEO blog\)/);
  assert.deepEqual(writes, []);
});

const visits = [{ campaign: "blog", number: "visits" }, { campaign: "posts", number: "visits" }];

test("show_dashboard draws the ordered numbers with OMA's own values", async () => {
  const { card, json } = await call("show_dashboard", { title: "Visits", dateRange: "7d", charts: [
    { kind: "bars", title: "Visits by campaign", numbers: visits }, { kind: "line", title: "Visits by day", numbers: visits },
    { kind: "numbers", title: "Founder posts", numbers: [{ campaign: "posts", number: "likes" }] }] });
  const [bars, line, tile] = card.charts;
  assert.deepEqual(bars.numbers.map(({ name, value }: Record<string, unknown>) => [name, value]), [["SEO blog", 30], ["Founder posts", 5]]);
  // The campaigns share one time axis, and a day one of them didn't save stays empty.
  assert.equal(line.labels.length, 3);
  assert.deepEqual(line.numbers.map(({ values }: { values: unknown }) => values), [[10, 20, 30], [null, 4, 5]]);
  assert.equal(tile.numbers[0].value, null);
  assert.equal(card.dateRange, "7d");
  assert.equal(json().charts[0].numbers[0].value, 30, "the model gets the values for its one line");
});

test("an order OMA can't draw says what it can", async () => {
  const order = (kind: string, numbers: unknown[]) => call("show_dashboard", { title: "T", charts: [{ kind, title: "C", numbers }] });
  const missing = await order("numbers", [{ campaign: "blog", number: "revenue" }]);
  assert.ok(missing.failed);
  assert.match(missing.text, /SEO blog has no number called \\?"revenue\\?"\. It has: visits \(Visits\), ctr \(Click rate\)/);
  assert.match((await order("bars", [{ campaign: "blog", number: "visits" }, { campaign: "blog", number: "ctr" }])).text, /different units/);
  assert.match((await order("bars", [visits[0]])).text, /at least 2/);
  assert.match((await order("line", [...visits, ...visits, visits[0]])).text, /at most 4/);
  assert.match((await order("numbers", [{ campaign: "later", number: "visits" }])).text, /No started campaign/);
});

test("a full key gets the same reads", async () => {
  const client = await connect(writeKey);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  assert.ok(["read_today", "read_results", "show_dashboard", "approve_publication"].every((name) => names.includes(name)));
  await client.close();
});
