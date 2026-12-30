/** The desktop app while OMA doesn't answer: one plain line and one button, no server words. Without OMA_DESKTOP=1 every text stays. */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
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
const { loadAgentWorkspace, WorkspaceRequestError } = require("../lib/server/agent/agent-workspace") as typeof import("../lib/server/agent/agent-workspace");
const { agentStatus } = require("../lib/server/agent/agent-chat") as typeof import("../lib/server/agent/agent-chat");
const { loadChatHistory } = require("../lib/server/chat/chat-history") as typeof import("../lib/server/chat/chat-history");
const { getDb } = require("../lib/db") as typeof import("../lib/db");
const { DesktopMode } = require("../components/shell/desktop-mode") as typeof import("../components/shell/desktop-mode");
const { Problem } = require("../components/shell/still-starting") as typeof import("../components/shell/still-starting");
const { CampaignLibrary } = require("../components/campaigns/campaign-library") as typeof import("../components/campaigns/campaign-library");
const { ApprovalQueue } = require("../app/(console)/(workspace)/approvals/approval-queue") as typeof import("../app/(console)/(workspace)/approvals/approval-queue");
const { CampaignOverviewPanel } = require("../components/campaigns/campaign-overview") as typeof import("../components/campaigns/campaign-overview");
const { HermesChat } = require("../components/chat/hermes-chat") as typeof import("../components/chat/hermes-chat");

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
    ["The gateway could not start this channel. Check the credentials and agent logs.", "OMA could not start this channel. Check the credentials."],
  ]) assert.equal(plainWords(text), plain);
  // Words the code compares, and an app's own names, stay as they are.
  for (const text of ["Unknown workspace request.", "Campaign not found.", "Bot → Privileged Gateway Intents", stillStarting]) assert.equal(plainWords(text), text);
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
