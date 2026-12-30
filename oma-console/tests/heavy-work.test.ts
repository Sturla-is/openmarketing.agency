/** The desktop app's bar about heavy work: what it says in each state, and how the owner's choice is saved for the app. */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { HeavyTask, HeavyWorkRequest, HeavyWorkStatus } from "../lib/desktop/heavy-work";
import { heavyWorkResponse, readHeavyWork } from "../lib/server/desktop/heavy-work";

const require = createRequire(import.meta.url);
(require as unknown as { extensions: Record<string, () => void> }).extensions[".css"] = () => {};
// The sign-in proxy reaches `server-only` modules, which load only on the server under Next.js.
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;
const { HeavyWorkBar } = require("../components/shell/heavy-work") as typeof import("../components/shell/heavy-work");

const origin = "http://localhost:3000";
let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oma-heavy-"));
  process.env.OMA_DESKTOP = "1";
  process.env.OMA_DESKTOP_STATE_DIR = dir;
});
afterEach(() => {
  delete process.env.OMA_DESKTOP;
  delete process.env.OMA_DESKTOP_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

const film: HeavyTask = { id: "render-1", title: "Launch film", campaign: "Bluebird launch", state: "running", reason: null, progress: 42.4, starting: false };
const save = (name: string, value: unknown) => writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
const running = (...items: unknown[]) => save("activity.json", { updatedAt: "2026-01-02T03:04:05Z", items });
const control = () => JSON.parse(readFileSync(join(dir, "control.json"), "utf8")) as unknown;

function ask(body?: unknown, { site = origin, user = { id: "owner" } as object | null } = {}) {
  return heavyWorkResponse(new Request(`${origin}/api/desktop/activity`, body === undefined ? {} : {
    method: "POST", headers: { origin: site, "content-type": "application/json" }, body: JSON.stringify(body),
  }), async () => user);
}

/** The bar's words, its button, and what the button asks for. */
function bar(status: { paused?: boolean; items: Partial<HeavyTask>[] }) {
  const asked: HeavyWorkRequest[] = [];
  const full = { paused: false, ...status, items: status.items.map((item) => ({ ...film, ...item })) };
  const props = { status: full, send: (request: HeavyWorkRequest) => { asked.push(request); } };
  const html = renderToStaticMarkup(createElement(HeavyWorkBar, props));
  const button = html.match(/<button[^>]*>([^<]*)<\/button>/)?.[1];
  type Node = { type?: unknown; props?: { children?: unknown; onClick?: () => void } } | null | undefined | false | string;
  const press = (node: Node | Node[]): void => {
    if (Array.isArray(node)) return node.forEach(press);
    if (!node || typeof node !== "object") return;
    if (node.props?.onClick) node.props.onClick();
    press(node.props?.children as Node);
  };
  press(HeavyWorkBar(props) as Node);
  return { html, text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), button, asked };
}

test("without heavy work there is no bar", () => {
  assert.equal(bar({ items: [] }).html, "");
  assert.equal(bar({ paused: true, items: [] }).html, "");
});

test("a running task shows its name, campaign, progress and Pause", () => {
  const { html, text, button, asked } = bar({ items: [film] });
  assert.equal(text, "Launch film Bluebird launch 42% Pause");
  assert.match(html, /role="progressbar"[^>]*aria-valuenow="42"/);
  assert.equal(button, "Pause");
  assert.deepEqual(asked, [{ action: "pause" }]);
  assert.doesNotMatch(bar({ items: [{ progress: null, campaign: null }] }).html, /progressbar|%|null/);
});

test("a task that waits says why, and only battery offers Start now", () => {
  for (const [reason, words, button, request] of [
    ["battery", "Waits until you plug in", "Start now", { action: "start", id: "render-1" }],
    ["queue", "Waits for another video", "Pause", { action: "pause" }],
    ["memory", "Waits for free memory. Close other apps to help", "Pause", { action: "pause" }],
    [null, "Starts soon", "Pause", { action: "pause" }],
  ] as const) {
    const shown = bar({ items: [{ state: "waiting", reason, progress: null }] });
    assert.equal(shown.text, `Launch film Bluebird launch ${words} ${button}`);
    assert.deepEqual(shown.asked, [request]);
  }
  // Unplugged in the middle of a render: it keeps its progress and can go on.
  assert.equal(bar({ items: [{ state: "paused", reason: "battery" }] }).text, "Launch film Bluebird launch 42% Waits until you plug in Start now");
  const starting = bar({ items: [{ state: "waiting", reason: "battery", progress: null, starting: true }] });
  assert.equal(starting.text, "Launch film Bluebird launch Starting");
  assert.equal(starting.button, undefined);
});

test("paused work offers Resume, whatever it waited for", () => {
  for (const status of [
    { items: [{ state: "paused", reason: "user" }] },
    { paused: true, items: [film] },
    { paused: true, items: [{ state: "waiting", reason: "battery" }] },
  ] as const) {
    const shown = bar({ ...status, items: [...status.items] });
    assert.equal(shown.text, "Launch film Bluebird launch 42% Paused Resume");
    assert.deepEqual(shown.asked, [{ action: "resume" }]);
  }
});

test("of several tasks the running one shows, with how many more there are", () => {
  const { text, html } = bar({ items: [{ id: "b", title: "Second film", state: "waiting", reason: "queue" }, film, { id: "c", title: "Third film", state: "paused", reason: "memory" }] });
  assert.equal(text, "Launch film Bluebird launch 42% +2 more Pause");
  assert.match(html, /title="Third film\nSecond film"/);
});

test("a missing or broken file means nothing runs and nothing was asked for", async () => {
  assert.deepEqual(await readHeavyWork(), { paused: false, items: [] });
  save("activity.json", "{not json");
  save("control.json", "[]");
  assert.deepEqual(await readHeavyWork(), { paused: false, items: [] });
  // One task that can't be read doesn't hide the others, and an odd detail doesn't hide its task.
  running({ id: "x", state: "flying" }, { ...film, reason: "weather", progress: 900, startedAt: 5 }, null);
  assert.deepEqual((await readHeavyWork()).items, [{ ...film, reason: null, progress: null }]);
  delete process.env.OMA_DESKTOP_STATE_DIR;
  assert.deepEqual(await readHeavyWork(), { paused: false, items: [] });
});

test("Pause, Resume and Start now are saved whole, private, and without losing the rest", async () => {
  running({ ...film, state: "waiting", reason: "battery" }, { ...film, id: "render-2" });
  save("control.json", { paused: false, startNow: ["ended-long-ago", "render-2"], later: "kept" });
  assert.equal((await (await ask({ action: "pause" })).json() as HeavyWorkStatus).paused, true);
  assert.deepEqual(control(), { paused: true, startNow: ["ended-long-ago", "render-2"], later: "kept" });
  assert.equal(statSync(join(dir, "control.json")).mode & 0o777, 0o600);
  assert.equal((await (await ask({ action: "resume" })).json() as HeavyWorkStatus).paused, false);

  const started = await (await ask({ action: "start", id: "render-1" })).json() as HeavyWorkStatus;
  assert.deepEqual(started.items.map(({ id, starting }) => [id, starting]), [["render-1", true], ["render-2", false]]);
  assert.deepEqual(control(), { paused: false, startNow: ["render-2", "render-1"], later: "kept" }, "tasks that ended leave the list");
  assert.equal((await ask({ action: "start", id: "ended-long-ago" })).status, 409);
  assert.deepEqual(readdirSync(dir).sort(), ["activity.json", "control.json"], "no half-written file stays behind");
});

test("only the signed-in owner, from the app itself, and only in the desktop app", async () => {
  running(film);
  assert.equal((await ask(undefined, { user: null })).status, 401);
  assert.equal((await ask({ action: "pause" }, { user: null })).status, 401);
  const { proxy } = await import("../proxy");
  assert.equal((await proxy(new NextRequest(`${origin}/api/desktop/activity`))).headers.get("location"), null, "the route answers itself, not the sign-in page");
  assert.equal((await ask({ action: "pause" }, { site: "https://evil.example" })).status, 403);
  for (const bad of [{}, { action: "stop" }, { action: "start" }, { action: "pause", id: "x" }]) assert.equal((await ask(bad)).status, 422);
  const answer = await ask();
  assert.equal(answer.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await answer.json(), { paused: false, items: [film] });
  delete process.env.OMA_DESKTOP;
  assert.equal((await ask()).status, 404);
  assert.equal((await ask({ action: "pause" })).status, 404);
  assert.deepEqual(readdirSync(dir), ["activity.json"], "nothing was written");
});

test("a choice that can't be saved is an error, not a silent yes", async () => {
  process.env.OMA_DESKTOP_STATE_DIR = join(dir, "missing");
  assert.equal((await ask({ action: "pause" })).status, 503);
  delete process.env.OMA_DESKTOP_STATE_DIR;
  assert.equal((await ask({ action: "pause" })).status, 503);
});
