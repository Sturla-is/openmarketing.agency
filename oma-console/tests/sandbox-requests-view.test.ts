/** Verifies how Approvals draws the session sandbox's requests, and Settings the sandbox's state. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SandboxSettings } from "../components/settings/sandbox-settings";
import type { SandboxApproval } from "../lib/sandbox/sandbox-approvals";

const require = createRequire(import.meta.url);
const now = Date.parse("2026-12-26T09:00:00Z");
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "../app/actions/workspace.ts": { updateCampaignPublicationAction: async () => ({}), updateAppLoginAction: async () => ({}) },
  "../app/actions/tasks.ts": { answerBlockedTask: async () => ({}), operateTask: async () => ({}) },
  "../app/actions/chat.ts": { sendChatMessage: async () => ({ ok: true }) },
  "../components/shared/use-now.ts": { useNow: () => now },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
const { ApprovalQueue } = require("../app/(console)/(workspace)/approvals/approval-queue.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/approval-queue");
const { timeLeft } = require("../app/(console)/(workspace)/approvals/sandbox-requests.tsx") as
  typeof import("../app/(console)/(workspace)/approvals/sandbox-requests");

function render(element: ReactElement) {
  const noop = () => {};
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, {
    value: { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" },
  }, element));
}

const request = (fields: Partial<SandboxApproval> = {}): SandboxApproval => ({
  source: "campaign", id: "a1", agent: "default", target: "acme", action: "mode",
  summary: "Change the campaign acme to Yolo.", details: ["Command: hermes mode acme yolo"], irreversible: false,
  createdAt: "2026-12-26T08:00:00Z", expiresAt: "2026-12-26T09:45:00Z", state: "pending", result: null, ...fields,
});
const groups = [{ id: "acme", name: "Acme launch", skipped: 0, items: [] }];
const page = (items?: SandboxApproval[], errors: string[] = []) =>
  render(createElement(ApprovalQueue, { groups, ...(items && { sandbox: { items, errors } }) }));

test("without requests Approvals is what it was", () => {
  assert.equal(page([]), page());
  assert.match(page([]), /All caught up/);
  assert.doesNotMatch(page([]), /sbx/);
});

test("a request says who asks, what happens, until when, and offers both answers", () => {
  const html = page([request()]);
  assert.match(html, /<strong>Default<\/strong> asks<span>Acme launch<\/span>/);
  for (const words of ["Change the campaign acme to Yolo.", "The exact request", "Command: hermes mode acme yolo", "another 45 min", ">Refuse<", ">Approve<"]) assert.ok(html.includes(words), words);
  assert.doesNotMatch(html, /All caught up|can’t be undone/);
});

test("a loss is named, and approving it opens another step", () => {
  const html = page([request({ source: "host", agent: "maintenance", target: "wordpress", summary: "Restore wordpress from backup 1a2b",
    details: ["Replace all data. Newer changes are lost"], irreversible: true })]);
  assert.match(html, /This can’t be undone\.[^]*What will happen[^]*<ol[^]*Newer changes are lost/);
  assert.match(html, /<strong>Maintenance<\/strong> asks<span>Your server/);
  assert.match(html, />Approve…</);
});

test("an answered request shows its result and no buttons", () => {
  for (const [state, words] of [["running", "OMA is doing it now"], ["done", "it’s done"], ["failed", "it didn’t work"], ["refused", "You refused this"],
    ["expired", "This wasn’t answered"], ["unknown", "may or may not have happened"]] as const) {
    const html = page([request({ state, result: "exit 0 <b>ok</b>" })]);
    assert.ok(html.includes(words), state);
    // A refusal has no result of its own.
    if (state !== "refused") assert.match(html, /exit 0 &lt;b&gt;ok&lt;\/b&gt;/);
    assert.doesNotMatch(html, />(Approve|Refuse)</);
  }
  const late = page([request({ expiresAt: "2026-12-26T08:59:00Z" })]);
  assert.match(late, /This wasn’t answered/);
  assert.doesNotMatch(late, />(Approve|Refuse)</);
});

test("the time left is rounded down", () => {
  assert.equal(timeLeft("2026-12-26T09:00:30Z", now), "less than a minute");
  assert.equal(timeLeft("2026-12-26T10:59:00Z", now), "1 hour");
  assert.equal(timeLeft("2026-12-29T08:00:00Z", now), "2 days");
});

test("Settings shows the sandbox's state, with a switch only where the host allows it and the command otherwise", () => {
  const card = (status: Parameters<typeof SandboxSettings>[0]["status"]) => render(createElement(SandboxSettings, { status }));
  assert.match(card({ state: "off" }), />Off<[^]*oma sandbox enable/);
  assert.match(card({ state: "on" }), />On<[^]*oma sandbox disable/);
  assert.match(card({ state: "unavailable", reason: "Docker isn’t running." }), /Not available[^]*Docker isn’t running\.[^]*oma sandbox status/);
  assert.match(card({ state: "unknown" }), /oma sandbox status/);
  assert.doesNotMatch(card({ state: "off" }), /role="switch"/);
  const on = card({ state: "on", editable: true });
  assert.match(on, /role="switch"[^>]*aria-checked="true"/);
  assert.doesNotMatch(on, /oma sandbox disable/);
  assert.match(card({ state: "off", editable: true }), /role="switch"[^>]*aria-checked="false"/);
  assert.doesNotMatch(card({ state: "unknown", editable: true }), /role="switch"/);
});

test("the card follows a change until the agents are back, and says why one failed", () => {
  const card = (status: Parameters<typeof SandboxSettings>[0]["status"]) => render(createElement(SandboxSettings, { status }));
  const checking = card({ state: "off", editable: true, operation: { enabled: true, state: "running", stage: "checking" } });
  assert.match(checking, /aria-checked="true"[^>]*disabled=""[^]*Your agents keep working/);
  assert.match(card({ state: "on", editable: true, operation: { enabled: false, state: "queued", stage: "restarting" } }), /Restarting your agents with the sandbox off/);
  const failed = { enabled: true, state: "failed", stage: "checking", message: "Docker 27.1 is too old for the sandbox." } as const;
  assert.match(card({ state: "off", editable: true, operation: failed }), /Couldn’t turn it on\.[^]*Docker 27\.1 is too old/);
  // It was turned on another way since.
  assert.doesNotMatch(card({ state: "on", editable: true, operation: failed }), /too old/);
});
