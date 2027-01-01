/** Settings → Agents in the desktop app: it says when the agents' safe space isn't on, and shows no switch the app hides. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { afterEach, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { prerenderToNodeStream } from "react-dom/static";

const require = createRequire(import.meta.url);
const selection = { provider: "", modelId: "auto", baseUrl: "", reasoningEffort: "" };
let sandbox: object = { state: "on" };
const saved = { records: { standaloneModels: {
  revision: "a".repeat(64), default: selection, maintenance: selection, composioUrl: "", hasComposioKey: false } } };
let workspace: object = saved;
let asked: string[] = [];
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "server-only": {},
  "next/navigation": { redirect() {}, usePathname: () => "/settings/agents", useRouter: () => ({ refresh() {} }) },
  "../app/actions/workspace.ts": { saveStandaloneModelAction: async () => ({}) },
  "../lib/auth/dal.ts": { requireUser: async () => ({ id: "owner" }) },
  "../lib/server/agent/page-workspace.ts": { loadPageWorkspace: async () => workspace },
  "../lib/server/settings/apps-http.ts": { readMaintenance: async () => { asked.push("maintenance"); return { enabled: false }; } },
  "../lib/server/settings/host-keys.ts": { hostSuppliesKeys: () => true },
  "../lib/server/sandbox/sandbox.ts": { readSandbox: async () => { asked.push("sandbox"); return sandbox; } },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".css"] = (module) => { module.exports = {}; };
const { default: AgentSettingsPage } = require("../app/(console)/(workspace)/settings/agents/page") as { default: () => ReactElement };
const { DesktopMode } = require("../components/shell/desktop-mode") as typeof import("../components/shell/desktop-mode");

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

async function settings(desktop: boolean, state: object, system = "darwin") {
  Object.defineProperty(process, "platform", { ...platform, value: system });
  if (desktop) process.env.OMA_DESKTOP = "1"; else delete process.env.OMA_DESKTOP;
  sandbox = state;
  asked = [];
  const { prelude } = await prerenderToNodeStream(createElement(DesktopMode.Provider, { value: desktop }, createElement(AgentSettingsPage)));
  let html = "";
  for await (const part of prelude) html += String(part);
  return html;
}
afterEach(() => { delete process.env.OMA_DESKTOP; workspace = saved; Object.defineProperty(process, "platform", platform); });

const line = "Your agents’ safe space isn’t on, so they can’t run commands yet. Try again in a moment.";
const times = (html: string, words: string) => html.split(words).length - 1;

test("the app says when the agents' safe space isn't on, with Try again and never a switch", async () => {
  for (const state of [{ state: "off", editable: true }, { state: "unavailable", reason: "The broker container exited." }]) {
    const html = await settings(true, state);
    assert.equal(times(html, line), 1);
    assert.equal(times(html, "Try again</button>"), 1);
    assert.doesNotMatch(html, /role="switch"|Command sandbox|broker|container|oma sandbox/);
  }
  const unread = await settings(true, { state: "unknown" });
  assert.equal(times(unread, "OMA can’t see whether your agents’ safe space is on. Try again in a moment."), 1);
  assert.doesNotMatch(unread, /still starting/, "the settings below it were read, so OMA runs");
  const on = await settings(true, { state: "on" });
  assert.doesNotMatch(on, /safe space|still starting|Command sandbox/);
});

test("on Windows, where agents can't run commands yet, nothing says that it helps to wait", async () => {
  const windows = await settings(true, { state: "unavailable", reason: "OMA has no sandbox on Windows yet." }, "win32");
  assert.match(windows, /can’t run commands on Windows yet/);
  assert.doesNotMatch(windows, /safe space|Try again|How much of your computer/);
});

test("the Maintenance tile says nothing about a switch the app doesn't show", async () => {
  const app = await settings(true, { state: "on" });
  assert.match(app, /Maintenance/);
  assert.doesNotMatch(app, /Switched o/);
  assert.deepEqual(asked, ["sandbox"], "nothing asks for a switch that isn't there");
  const server = await settings(false, { state: "off", editable: true });
  assert.match(server, /Switched off[\s\S]*Command sandbox[\s\S]*role="switch"/);
  assert.doesNotMatch(server, /safe space/);
});

test("the page says still starting only while OMA doesn't answer", async () => {
  const starting = "OMA is still starting. Try again in a moment.";
  for (const [answer, words] of [
    [{ error: starting }, starting],
    [{ error: "Something went wrong. Try again." }, "Something went wrong. Try again."],
    // The agent leaves the models out when it can't read their file.
    [{ records: {} }, "OMA can’t read your agents’ settings."],
  ] as const) {
    workspace = answer;
    const html = await settings(true, { state: "on" });
    assert.equal(times(html, words), 1);
    assert.equal(times(html, starting), words === starting ? 1 : 0);
    assert.equal(times(html, "Try again</button>"), 1);
  }
  workspace = { records: {} };
  assert.match(await settings(false, { state: "on" }), /<p class="ds-warn" role="status">Start the full Open Marketing Agency stack/);
});
