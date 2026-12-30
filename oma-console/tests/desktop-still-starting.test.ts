/** The desktop app while OMA doesn't answer: one plain line and one button, no server words. Without OMA_DESKTOP=1 every text stays. */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import Module, { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const directory = mkdtempSync(join(tmpdir(), "oma-still-"));
process.env.OMA_DATA_DIR = join(directory, "data");
delete process.env.OMA_DESKTOP;
delete process.env.OMA_WORKSPACE_SOCKET;

const require = createRequire(import.meta.url);
const actions = new Proxy({}, { get: () => async () => ({}) });
/** Stand-ins for what only runs inside Next.js: the server marker, server actions and the router. */
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "server-only": {},
  "../lib/auth/dal.ts": { getSessionUser: async () => ({ id: "user-1" }) },
  ...Object.fromEntries(readdirSync(new URL("../app/actions/", import.meta.url)).map((file) => ["../app/actions/" + file, actions])),
  "next/navigation": { usePathname: () => "/home", useRouter: () => ({ refresh() {}, push() {}, replace() {} }), useSearchParams: () => new URLSearchParams() },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".css"] = (module) => { module.exports = {}; };

const { plainWords, stillStarting } = require("../lib/desktop/plain-words") as typeof import("../lib/desktop/plain-words");
const { recordHostKeys } = require("../lib/server/settings/host-keys") as typeof import("../lib/server/settings/host-keys");
const { loadAgentWorkspace, WorkspaceRequestError } = require("../lib/server/agent/agent-workspace") as typeof import("../lib/server/agent/agent-workspace");
const { agentStatus } = require("../lib/server/agent/agent-chat") as typeof import("../lib/server/agent/agent-chat");
const { loadChatHistory } = require("../lib/server/chat/chat-history") as typeof import("../lib/server/chat/chat-history");
const { getDb } = require("../lib/db") as typeof import("../lib/db");
const { DesktopMode } = require("../components/shell/desktop-mode") as typeof import("../components/shell/desktop-mode");
const { Problem, StillStarting } = require("../components/shell/still-starting") as typeof import("../components/shell/still-starting");
const { CampaignLibrary } = require("../components/campaigns/campaign-library") as typeof import("../components/campaigns/campaign-library");
const { ApprovalQueue } = require("../app/(console)/(workspace)/approvals/approval-queue") as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
const { CampaignOverviewPanel } = require("../components/campaigns/campaign-overview") as typeof import("../components/campaigns/campaign-overview");
const { ChatProblem, HermesChat } = require("../components/chat/hermes-chat") as typeof import("../components/chat/hermes-chat");
const { ChannelsSettings } = require("../components/channels/channels-settings") as typeof import("../components/channels/channels-settings");
const { HomeView } = require("../app/(console)/(workspace)/home/home-view") as typeof import("../app/(console)/(workspace)/home/home-view");
const { plain } = require("../lib/server/desktop/plain") as typeof import("../lib/server/desktop/plain");
const { readCampaignTasks } = require("../lib/server/campaigns/blocked-tasks") as typeof import("../lib/server/campaigns/blocked-tasks");
const { callMcpAppTool } = require("../lib/server/chat/mcp-apps") as typeof import("../lib/server/chat/mcp-apps");
const activity = require("../app/api/campaigns/[id]/activity/route") as { GET: (request: Request, context: object) => Promise<Response> };

const technical = /OMA_|oma-agent|gateway|API key|agent workspace|kanban|docker|HTTP/i;
const names = ["OMA_DESKTOP", "OMA_AGENT_URL", "OMA_AGENT_API_KEY", "OMA_WORKSPACE_URL", "OMA_WORKSPACE_API_KEY"];
const user = "user-1";
let closed = "";

/** An address where nothing listens, as while the app's agent still starts. */
before(async () => {
  const server: Server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  closed = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await new Promise((done) => server.close(done));
  getDb();
});
afterEach(() => { for (const name of names) delete process.env[name]; });
after(() => {
  getDb().close();
  rmSync(directory, { recursive: true, force: true });
});

function configure({ desktop, address = closed }: { desktop: boolean; address?: string }) {
  if (desktop) process.env.OMA_DESKTOP = "1";
  else delete process.env.OMA_DESKTOP;
  Object.assign(process.env, { OMA_AGENT_URL: address, OMA_AGENT_API_KEY: "test-key", OMA_WORKSPACE_URL: address, OMA_WORKSPACE_API_KEY: "a".repeat(64) });
}

const render = (desktop: boolean, node: ReactElement) => renderToStaticMarkup(createElement(DesktopMode.Provider, { value: desktop }, node));
const times = (html: string, part: string) => html.split(part).length - 1;
const words = (html: string) => html.replace(/<[^>]+>/g, " ");

test("messages for someone who runs a server become plain ones", () => {
  for (const [text, plain] of [
    ["Set OMA_AGENT_URL and OMA_AGENT_API_KEY to connect the oma-agent gateway.", stillStarting],
    ["Couldn’t reach the agent workspace. Check that oma-agent is running.", stillStarting],
    ["The Kanban board is unavailable. Refresh to try again.", stillStarting],
    ["The model provider’s API key has expired. Replace it in Settings, then try again.", "OMA can’t use its AI model right now. Try again in a moment."],
    ["The agent workspace returned invalid records.", "Something went wrong. Try again."],
    ["oma-agent couldn’t read this app view (HTTP 500).", "OMA couldn’t read this app view."],
    ["Share a website or GitHub repository so oma-agent has context to plan your campaigns.", "Share a website or GitHub repository so OMA has context to plan your campaigns."],
    ["Could not read the campaign’s Kanban board.", stillStarting],
    ["Couldn’t read campaign activity from oma-agent. Try refreshing.", stillStarting],
    ["This account requires a passkey. Use the local Hermes WhatsApp setup to link it.", "This account needs a passkey, so OMA can’t link it."],
    ["Couldn’t check whether Maintenance asked to change the host. Reload the page to try again.", stillStarting],
    ["Channels requires a running OMA Agent with channel settings support.", "Update OMA to use Channels."],
    ["Linking WhatsApp requires an updated, running OMA Agent.", "Update OMA to use Channels."],
    ["Publication reviews require oma-agent 20.", "Update OMA to review publications here."],
    ["The gateway could not start this channel. Check the credentials and agent logs.", "OMA could not start this channel. Check the credentials."],
  ]) assert.equal(plainWords(text), plain);
  // Words the code compares, and an app's own names, stay as they are.
  for (const text of ["Unknown workspace request.", "Campaign not found.", "Bot → Privileged Gateway Intents", stillStarting]) assert.equal(plainWords(text), text);
});

test("a model that fails asks to wait only when the app brings its key; an owner's own key is checked in Settings", (t) => {
  const failures = ["The model provider’s API key has expired. Replace it in Settings, then try again.",
    "The model provider rejected authentication. Check the provider API key in Settings.",
    "The model provider could not serve the selected model. Check the model ID in Settings.",
    "oma-agent could not connect to the model provider. Check the provider base URL in Settings."];
  t.after(() => { getDb().prepare("DELETE FROM host_keys").run(); });
  for (const text of failures) {
    configure({ desktop: true });
    getDb().prepare("DELETE FROM host_keys").run();
    assert.equal(plain(text), "OMA can’t use your AI model. Check the model and its key in Settings.");
    recordHostKeys();
    assert.equal(plain(text), "OMA can’t use its AI model right now. Try again in a moment.");
    configure({ desktop: false });
    assert.equal(plain(text), text);
  }
});

test("the Channels page never says that OMA itself is still starting when only the channels don't run", () => {
  const off = { configured: false, disabled: false, state: null, allowedUsers: "", savedFields: [] };
  const initial = { connections: { telegram: { ...off, configured: true }, whatsapp: off, whatsapp_cloud: off }, phoneNumberId: "", routes: [],
    chats: { telegram: [], whatsapp_cloud: [], whatsapp: [], slack: [] }, profiles: ["default"], gatewayRunning: false, servedProfiles: null };
  const page = (desktop: boolean) => render(desktop, createElement(ChannelsSettings, { initial }));
  const app = page(true);
  assert.equal(times(app, "Channels aren’t running yet. Saved changes apply when they start."), 1);
  assert.ok(app.includes('aria-label="Telegram: Not running yet"') && app.includes("Saved. It connects when channels start."));
  assert.doesNotMatch(words(app), /still starting|Starting|gateway/i);
  const server = page(false);
  assert.ok(server.includes("The gateway is offline. Saved changes apply when it starts."));
  assert.ok(server.includes('aria-label="Telegram: Gateway offline"') && server.includes("Saved. It connects when the gateway starts."));
});

test("a closed agent port reads as still starting in the app, and as before on a server", async () => {
  configure({ desktop: true });
  assert.deepEqual(await agentStatus("default"), { ready: false, message: stillStarting });
  assert.equal((await loadAgentWorkspace()).error, stillStarting);
  assert.equal((await loadChatHistory(user)).error, stillStarting);

  configure({ desktop: false });
  const status = await agentStatus("default");
  assert.match(status.ready ? "" : status.message ?? "", /oma-agent/);
  assert.equal((await loadAgentWorkspace()).error, "Couldn’t reach the agent workspace. Check that oma-agent is running.");
  assert.match((await loadChatHistory(user)).error ?? "", /^Couldn’t load conversation history from oma-agent\. /);
  const message = "The agent workspace returned an error.";
  assert.equal(new WorkspaceRequestError(502, message).message, message);
});

test("a page shows that one line with one button, and any other problem as it was", () => {
  const problem = (error: string) => createElement(Problem, { error } as Parameters<typeof Problem>[0], createElement("p", { role: "alert" }, "Campaign not found."));
  assert.equal(render(false, problem("Campaign not found.")), '<p role="alert">Campaign not found.</p>');
  const line = render(true, problem(stillStarting));
  assert.ok(line.includes(stillStarting) && !line.includes("Campaign not found"));
  assert.equal(times(line, "<button"), 1);

  const campaigns = (desktop: boolean, error?: string) => render(desktop, createElement(CampaignLibrary, { setup: { needsRetry: false }, error }));
  const app = campaigns(true, stillStarting);
  assert.doesNotMatch(words(app), technical);
  assert.equal(times(app, stillStarting), 1);
  assert.equal(times(app, "Try again</button>"), 1);
  const server = campaigns(false);
  assert.ok(server.includes("Campaign workspace unavailable") && server.includes("Start the full Docker stack to access saved campaigns."));
  assert.ok(server.includes("so oma-agent has context to plan your campaigns."));
});

test("the chat says it once, with Try again", async () => {
  const chat = async (desktop: boolean) => {
    configure({ desktop });
    const [status, history] = [await agentStatus("default"), await loadChatHistory(user)];
    return render(desktop, createElement(HermesChat, { status, history }));
  };
  const app = await chat(true);
  assert.doesNotMatch(words(app), technical);
  assert.equal(times(app, stillStarting), 1);
  assert.equal(times(app, "Try again</button>"), 1);
  const server = await chat(false);
  assert.ok(server.includes("Couldn’t load conversation history from oma-agent.") && server.includes("Check connection</button>"));
  assert.ok(!server.includes(stillStarting));
});

test("while OMA isn't ready, the chat still says what happened to the person's own message", () => {
  const problem = (desktop: boolean, props: Partial<Parameters<typeof ChatProblem>[0]>, message = stillStarting) =>
    render(desktop, createElement(ChatProblem, { error: "", status: { ready: false, message }, unsent: false, ...props }));
  const line = (text: string) => `<p class="form-error chat-error" role="alert">${text}</p>`;
  const failed = "Maintenance is busy. Your draft is still in the composer.";
  assert.equal(problem(true, { error: failed, history: stillStarting }), line(failed));
  assert.equal(problem(true, { history: stillStarting }), "", "the composer says that already");
  // The send itself failed because OMA wasn't ready: not the same line twice, but that the message still waits here.
  assert.equal(problem(true, { error: stillStarting, unsent: true }), line("Your message wasn’t sent. You can retry it when OMA is ready."));
  assert.equal(problem(true, { error: stillStarting }), "");
  const ready = { status: { ready: true } } as const;
  assert.equal(problem(true, { ...ready, error: failed, history: stillStarting }), line(failed));
  assert.equal(times(problem(true, { ...ready, history: stillStarting }), "Try again</button>"), 1);
  const offline = "Couldn’t reach oma-agent.";
  for (const props of [{ error: offline, unsent: true }, { history: offline }]) assert.equal(problem(false, props, offline), line(offline), "a server says it as before");
});

test("Approvals says it once, however many of its reads fail", async () => {
  const queue = (desktop: boolean, error: string) => render(desktop, createElement(ApprovalQueue, {
    groups: [{ id: "bluebird", name: "Bluebird blog", tone: "sea", items: [], skipped: 0, error }], error, blocked: { tasks: [], error }, sandbox: { items: [], errors: [error] },
  } as unknown as Parameters<typeof ApprovalQueue>[0]));
  const app = queue(true, stillStarting);
  assert.equal(times(app, stillStarting), 1);
  assert.equal(times(app, "Try again</button>"), 1);
  assert.equal(times(queue(false, "Couldn’t reach the agent workspace."), "Couldn’t reach the agent workspace."), 4);
});

test("A campaign says it once too, and never that nothing waits", () => {
  const panel = (desktop: boolean, error: string) => render(desktop, createElement(CampaignOverviewPanel, {
    campaignId: "bluebird", publications: [], publicationsError: error, missingTools: [], agents: {}, update: async () => ({}),
    blockers: { items: [], more: 0, error },
  } as unknown as Parameters<typeof CampaignOverviewPanel>[0]));
  const app = panel(true, plainWords("Couldn’t load the tasks that need you. Refresh to try again."));
  assert.equal(times(app, stillStarting), 1);
  assert.equal(times(app, "Try again</button>"), 1);
  const old = "Couldn’t load the tasks that need you. Refresh to try again.";
  assert.equal(times(panel(false, old), old), 2);
});

test("a message with a lowercase oma_ name in it stays, and one with a variable's name doesn't", () => {
  for (const text of ["Chat oma_8f3k2 has ended. Start a new one.", "The tool oma_browser_click needs a page first."]) assert.equal(plainWords(text), text);
  assert.equal(plainWords("Set OMA_WORKSPACE_URL first."), stillStarting);
});

test("what OMA itself answered never reads as still starting", () => {
  process.env.OMA_DESKTOP = "1";
  for (const [status, text, words] of [
    [404, "This campaign activity is unavailable. Confirm the workspace service is up to date.", "This campaign activity is unavailable."],
    [500, "Couldn’t load the drafts waiting for you. Refresh to try again.", "Couldn’t load the drafts waiting for you. Try again."],
    [409, "Your link is saved. Check oma-agent and try again.", "Your link is saved. Try again."],
    [422, "OMA_AGENT_MODEL must name a model.", "Something went wrong. Try again."],
    [500, "The Kanban board is unavailable. Refresh to try again.", "Something went wrong. Try again."],
    [409, "This draft changed. Reload it.", "This draft changed. Reload it."],
    [503, "Couldn’t reach the agent workspace. Check that oma-agent is running.", stillStarting],
    [504, "Couldn’t load the campaign’s instructions. Refresh to try again.", stillStarting],
  ] as const) {
    assert.equal(plain(text, { status }), words);
    assert.equal(new WorkspaceRequestError(status, text).message, words);
  }
  assert.equal(plain("Couldn’t load the campaign’s instructions.", new TypeError("x")), "Couldn’t load the campaign’s instructions.", "an answer OMA can't read");
  delete process.env.OMA_DESKTOP;
  const text = "This campaign activity is unavailable. Confirm the workspace service is up to date.";
  assert.equal(plain(text, { status: 404 }), text);
});

test("a campaign's activity and tasks: still starting only while OMA doesn't answer", async () => {
  let status = 404;
  const server = createServer((_request, response) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ message: "Unknown workspace request." })));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const read = async () => (await (await activity.GET(new Request("http://localhost/api/campaigns/bluebird/activity?offset=0"),
    { params: Promise.resolve({ id: "bluebird" }) })).json() as { error: string }).error;
  const tasks = async () => (await readCampaignTasks({ id: "bluebird", board: "bluebird" } as never)).error;
  try {
    configure({ desktop: true, address });
    assert.equal(await read(), "This campaign activity is unavailable.");
    assert.equal(await tasks(), "Couldn’t load the tasks that need you. Try again.");
    status = 500;
    assert.equal(await read(), "Couldn’t read campaign activity from OMA. Try again.");
    configure({ desktop: false, address });
    status = 404;
    assert.equal(await read(), "This campaign activity is unavailable. Confirm the workspace service is up to date.");
    assert.equal(await tasks(), "Couldn’t load the tasks that need you. Refresh to try again.");
  } finally { await new Promise((done) => server.close(done)); }
  configure({ desktop: true });
  assert.equal(await read(), stillStarting);
  assert.equal(await tasks(), stillStarting);
});

test("an app view's tool call that OMA answered with an error isn't still starting", async () => {
  let status = 502;
  const server = createServer((_request, response) => response.writeHead(status, { "Content-Type": "application/json" }).end("{}"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async () => (await callMcpAppTool("call_weather", { name: "refresh" })).body as { error: string };
  try {
    configure({ desktop: true, address });
    for (const [answer, words] of [[502, "Something went wrong. Try again."], [500, "OMA couldn’t complete this tool call."], [503, stillStarting]] as const) {
      status = answer;
      assert.equal((await call()).error, words);
    }
    configure({ desktop: false, address });
    status = 502;
    assert.equal((await call()).error, "oma-agent couldn’t complete this tool call (HTTP 502).");
  } finally { await new Promise((done) => server.close(done)); }
});

test("Home and Campaigns say what is really wrong, with Try again", () => {
  const error = "Something went wrong. Try again.";
  for (const node of [createElement(HomeView, { session: null, error, chat: null } as unknown as Parameters<typeof HomeView>[0]),
    createElement(CampaignLibrary, { error })]) {
    const app = render(true, node);
    assert.ok(app.includes(error) && !app.includes(stillStarting));
    assert.equal(times(app, "Try again</button>"), 1);
    assert.doesNotMatch(words(app), /Technical details/);
  }
});

test("only OMA's own line stands for the other lines of a page", () => {
  assert.match(render(true, createElement(StillStarting)), /class="ds-warn still-starting" data-oma/);
  assert.doesNotMatch(render(true, createElement(StillStarting, { line: "Your agents’ safe space isn’t on." })), /data-oma/);
  const hiding = readFileSync(new URL("../components/shell/still-starting.css", import.meta.url), "utf8").split("\n").filter((rule) => rule.includes("display: none; }"));
  assert.equal(hiding.length, 2);
  for (const rule of hiding) assert.doesNotMatch(rule, /\.still-starting(?!\[data-oma\])/);
});

test("Try again reads a part again that reads by itself", () => {
  const retry = () => {};
  const line = Problem({ error: stillStarting, retry, children: null } as Parameters<typeof Problem>[0]) as ReactElement<{ retry?: unknown }>;
  assert.equal(line.props.retry, retry);
});
