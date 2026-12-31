/** The desktop app's bar about heavy work: what it says in each state, and how the owner's choice is saved for the app. */

import assert from "node:assert/strict";
import fs, { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import Module, { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { NextRequest } from "next/server";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerenderToNodeStream } from "react-dom/static";

import type { HeavyTask, HeavyWorkRequest, HeavyWorkStatus } from "../lib/desktop/heavy-work";
import { heavyWorkResponse, owner, readComputerShare, readHeavyWork } from "../lib/server/desktop/heavy-work";

const require = createRequire(import.meta.url);
(require as unknown as { extensions: Record<string, () => void> }).extensions[".css"] = () => {};
// The sign-in proxy reaches `server-only` modules, which load only on the server under Next.js.
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;
const { HeavyWorkBar } = require("../components/shell/heavy-work") as typeof import("../components/shell/heavy-work");
const { askHeavyWork, nextStatus } = require("../components/shell/use-heavy-work") as typeof import("../components/shell/use-heavy-work");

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
  const full = { paused: false, cpuPercent: 50, ...status, items: status.items.map((item) => ({ ...film, ...item })) };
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
    ["battery", "Battery is low. Waits until you plug in", "Start now", { action: "start", id: "render-1" }],
    ["queue", "Waits for another video", "Pause", { action: "pause" }],
    ["memory", "Waits for free memory. Close other apps to help", "Pause", { action: "pause" }],
    [null, "Starts soon", "Pause", { action: "pause" }],
  ] as const) {
    const shown = bar({ items: [{ state: "waiting", reason, progress: null }] });
    assert.equal(shown.text, `Launch film Bluebird launch ${words} ${button}`);
    assert.deepEqual(shown.asked, [request]);
  }
  // Unplugged in the middle of a render: it keeps its progress and can go on.
  assert.equal(bar({ items: [{ state: "paused", reason: "battery" }] }).text, "Launch film Bluebird launch 42% Battery is low. Waits until you plug in Start now");
  const starting = bar({ items: [{ state: "waiting", reason: "battery", progress: null, starting: true }] });
  assert.equal(starting.text, "Launch film Bluebird launch Starting Pause", "the owner can still hold it");
  assert.deepEqual(starting.asked, [{ action: "pause" }]);
});

test("paused work offers Resume, whatever it waited for", () => {
  for (const status of [
    { paused: true, items: [{ state: "paused", reason: "user" }] },
    { paused: true, items: [film] },
    { paused: true, items: [{ state: "waiting", reason: "battery" }] },
  ] as const) {
    const shown = bar({ ...status, items: [...status.items] });
    assert.equal(shown.text, "Launch film Bluebird launch 42% Paused Resume");
    assert.deepEqual(shown.asked, [{ action: "resume" }]);
  }
});

test("Resume shows only while a press of it changes something, and always beside the word Paused", () => {
  // Resume was pressed, here or in the menu bar, and the app hasn't let the task go on yet.
  const going = bar({ items: [{ state: "paused", reason: "user" }] });
  assert.equal(going.text, "Launch film Bluebird launch 42% Starting Pause");
  assert.deepEqual(going.asked, [{ action: "pause" }]);
  for (const paused of [true, false]) for (const starting of [true, false]) for (const state of ["running", "paused", "waiting"] as const) {
    for (const reason of ["battery", "queue", "user", "memory", null] as const) {
      const { text, asked } = bar({ paused, items: [{ state, reason, starting }] }), at = JSON.stringify({ paused, state, reason, starting });
      assert.equal(asked[0].action === "resume", paused, at);
      assert.equal(/Paused/.test(text), paused, at);
      assert.equal(asked.length, 1, at);
    }
  }
});

test("of several tasks the running one shows, with how many more there are", () => {
  const { text, html } = bar({ items: [{ id: "b", title: "Second film", state: "waiting", reason: "queue" }, film, { id: "c", title: "Third film", state: "paused", reason: "memory" }] });
  assert.equal(text, "Launch film Bluebird launch 42% +2 more Pause");
  assert.match(html, /title="Third film\nSecond film"/);
});

test("a missing or broken file means nothing runs and nothing was asked for", async () => {
  assert.deepEqual(await readHeavyWork(), { paused: false, cpuPercent: 50, items: [] });
  save("activity.json", "{not json");
  save("control.json", "[]");
  assert.deepEqual(await readHeavyWork(), { paused: false, cpuPercent: 50, items: [] });
  // One task that can't be read doesn't hide the others, and an odd detail doesn't hide its task.
  running({ id: "x", state: "flying" }, { ...film, reason: "weather", progress: 900, startedAt: 5 }, null);
  assert.deepEqual((await readHeavyWork()).items, [{ ...film, reason: null, progress: null }]);
  delete process.env.OMA_DESKTOP_STATE_DIR;
  assert.deepEqual(await readHeavyWork(), { paused: false, cpuPercent: 50, items: [] });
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

test("one bad id or a very long list loses nothing else", async () => {
  running({ ...film, state: "waiting", reason: "battery" }, { ...film, id: "render-2" });
  save("control.json", { paused: false, startNow: ["render-1", "", 7, null, "x".repeat(201), "render-2"] });
  assert.deepEqual((await readHeavyWork()).items.map(({ starting }) => starting), [true, false]);
  await ask({ action: "pause" });
  assert.deepEqual(control(), { paused: true, startNow: ["render-1", "render-2"] });
  running(...Array.from({ length: 1200 }, (_, index) => ({ ...film, id: `render-${index}` })));
  assert.equal((await readHeavyWork()).items.length, 1000);
});

/** Runs `meanwhile` once, just before the Console's next file is written, as when the menu bar saves at the same moment. */
function justBeforeWriting(meanwhile: () => void) {
  const { promises } = fs, real = { now: fs.writeFileSync, later: promises.writeFile };
  const restore = () => { fs.writeFileSync = real.now; promises.writeFile = real.later; syncBuiltinESMExports(); };
  const first = () => { restore(); meanwhile(); };
  fs.writeFileSync = ((...args: Parameters<typeof real.now>) => { first(); return real.now(...args); }) as typeof real.now;
  promises.writeFile = ((...args: Parameters<typeof real.later>) => { first(); return real.later(...args); }) as typeof real.later;
  syncBuiltinESMExports();
  return restore;
}

test("a choice made in the menu bar at the same moment is kept", async () => {
  running({ ...film, state: "waiting", reason: "battery" });
  save("control.json", { paused: false, startNow: [] });
  const restore = justBeforeWriting(() => save("control.json", { paused: true, startNow: [], menu: "new" }));
  try {
    assert.equal((await ask({ action: "start", id: "render-1" })).status, 200);
  } finally { restore(); }
  assert.deepEqual(control(), { paused: true, startNow: ["render-1"], menu: "new" });
  assert.deepEqual(readdirSync(dir).sort(), ["activity.json", "control.json"]);
  // Two windows of the Console at once: both choices count.
  running({ ...film, state: "waiting", reason: "battery" }, { ...film, id: "render-2", state: "waiting", reason: "battery" });
  save("control.json", { paused: false, startNow: [] });
  await Promise.all([ask({ action: "start", id: "render-1" }), ask({ action: "start", id: "render-2" }), ask({ action: "pause" })]);
  const { paused, startNow } = control() as { paused: boolean; startNow: string[] };
  assert.deepEqual([paused, startNow.sort()], [true, ["render-1", "render-2"]]);
});

test("a control file that is there but can't be read is never replaced", async () => {
  running(film);
  save("control.json", { paused: false, startNow: ["render-1"], menu: "kept" });
  chmodSync(join(dir, "control.json"), 0o000);
  const { status } = await ask({ action: "pause" }), seen = await ask(), share = await readComputerShare();
  chmodSync(join(dir, "control.json"), 0o600);
  assert.equal(seen.status, 503, "nobody knows whether it's paused, so the bar keeps what it showed");
  assert.equal(share, undefined, "Settings doesn't ask what it can't save");
  assert.deepEqual([status, control()], [503, { paused: false, startNow: ["render-1"], menu: "kept" }]);
  // A broken one means the default, as the contract says: Pause must not stay dead because of it.
  save("control.json", "{not json");
  assert.equal((await ask({ action: "pause" })).status, 200);
  assert.deepEqual(control(), { paused: true, startNow: [] });
});

test("a choice doesn't fail because the list of tasks can't be read", async () => {
  running(film);
  save("control.json", { paused: false, startNow: [], cpuPercent: 75 });
  chmodSync(join(dir, "activity.json"), 0o000);
  const seen = await ask(), share = await readComputerShare(), start = await ask({ action: "start", id: film.id });
  const chosen = await ask({ action: "share", percent: 25 }), paused = await ask({ action: "pause" });
  chmodSync(join(dir, "activity.json"), 0o600);
  assert.equal(share, 75, "Settings asks its question, which needs no tasks");
  assert.deepEqual([chosen.status, (await chosen.json() as HeavyWorkStatus).cpuPercent, paused.status], [200, 25, 200], "what was saved counts as saved");
  assert.deepEqual(control(), { paused: true, startNow: [], cpuPercent: 25 });
  assert.deepEqual([seen.status, start.status], [503, 503], "nobody knows what runs, so the bar keeps what it showed");
});

test("the owner's share of the computer is saved beside everything else, and a bad one means half", async () => {
  const share = async () => (await (await ask()).json() as HeavyWorkStatus).cpuPercent;
  assert.equal(await share(), 50, "nothing was chosen yet");
  for (const percent of [25, 50, 75, 100]) {
    save("control.json", { paused: true, startNow: ["render-1"], menu: "kept", cpuPercent: 10 });
    const answer = await ask({ action: "share", percent });
    assert.deepEqual([answer.status, (await answer.json() as HeavyWorkStatus).cpuPercent], [200, percent]);
    assert.deepEqual(control(), { paused: true, startNow: ["render-1"], menu: "kept", cpuPercent: percent });
  }
  for (const [saved, read] of [[10, 10], [60, 60], [9, 50], [101, 50], [0, 50], ["75", 50], [null, 50], [true, 50]]) {
    save("control.json", { paused: false, startNow: [], cpuPercent: saved });
    assert.equal(await share(), read, JSON.stringify(saved));
  }
  // Another choice leaves it as it is, also when nobody chose one.
  save("control.json", { paused: false, startNow: [], cpuPercent: 75 });
  await ask({ action: "pause" });
  assert.deepEqual(control(), { paused: true, startNow: [], cpuPercent: 75 });
  save("control.json", { paused: false, startNow: [] });
  await ask({ action: "pause" });
  assert.deepEqual(control(), { paused: true, startNow: [] });
  // The menu bar pauses at the same moment.
  const restore = justBeforeWriting(() => save("control.json", { paused: true, startNow: [] }));
  try { await ask({ action: "share", percent: 25 }); } finally { restore(); }
  assert.deepEqual(control(), { paused: true, startNow: [], cpuPercent: 25 });
});

test("the bar goes away when the session ends, and stays while the app only doesn't answer", async () => {
  const last = { paused: false, cpuPercent: 50, items: [film] };
  const real = globalThis.fetch;
  const answer = async (reply: () => Response) => {
    globalThis.fetch = async () => reply();
    try { return await askHeavyWork(); } finally { globalThis.fetch = real; }
  };
  assert.deepEqual(nextStatus(last, await answer(() => Response.json({ paused: true, items: [] }))), { paused: true, items: [] });
  for (const status of [401, 404]) assert.equal(nextStatus(last, await answer(() => Response.json({ error: "x" }, { status }))), undefined, String(status));
  for (const status of [500, 502, 503]) assert.equal(nextStatus(last, await answer(() => new Response("", { status }))), last, String(status));
  assert.equal(nextStatus(last, await answer(() => { throw new TypeError("fetch failed"); })), last);
  assert.equal(nextStatus(last, await answer(() => new Response("<html>"))), last);
});

test("only a rejected sign-in is signed out: when nobody could check it, the bar stays", async () => {
  running(film);
  const answer = (token: string | undefined, status: number) => heavyWorkResponse(new Request(`${origin}/api/desktop/activity`),
    () => owner(token, async () => status === 200 ? { ok: true, data: { id: "owner", email: "owner@example.com" } } : { ok: false, error: { status, code: "X", message: "x" } }));
  assert.equal((await answer("token", 200)).status, 200);
  assert.equal((await answer(undefined, 200)).status, 401);
  for (const status of [401, 403, 404]) assert.equal((await answer("token", status)).status, 401);
  for (const status of [408, 429, 500, 503]) assert.equal((await answer("token", status)).status, 503);
});

test("Start now on a task that has just ended shows what is true now, not a failure", async () => {
  const real = globalThis.fetch, now = { paused: false, cpuPercent: 50, items: [] };
  let calls = 0;
  globalThis.fetch = async (_path, init) => { calls += 1; return init?.method === "POST" ? Response.json({ error: "This task has already ended." }, { status: 409 }) : Response.json(now); };
  try {
    assert.deepEqual(await askHeavyWork({ action: "start", id: "render-1" }), now);
    assert.equal(calls, 2);
    globalThis.fetch = async () => Response.json({}, { status: 409 });
    assert.equal(await askHeavyWork(), undefined, "asked once more at most");
  } finally { globalThis.fetch = real; }
});

test("only the signed-in owner, from the app itself, and only in the desktop app", async () => {
  running(film);
  assert.equal((await ask(undefined, { user: null })).status, 401);
  assert.equal((await ask({ action: "pause" }, { user: null })).status, 401);
  const { proxy } = await import("../proxy");
  assert.equal((await proxy(new NextRequest(`${origin}/api/desktop/activity`))).headers.get("location"), null, "the route answers itself, not the sign-in page");
  assert.equal((await ask({ action: "pause" }, { site: "https://evil.example" })).status, 403);
  for (const bad of [{}, { action: "stop" }, { action: "start" }, { action: "pause", id: "x" },
    { action: "share" }, { action: "share", percent: 60 }, { action: "share", percent: "50" }, { action: "share", percent: 50, id: "x" }]) assert.equal((await ask(bad)).status, 422);
  const answer = await ask();
  assert.equal(answer.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await answer.json(), { paused: false, cpuPercent: 50, items: [film] });
  delete process.env.OMA_DESKTOP;
  assert.equal((await ask()).status, 404);
  assert.equal((await ask({ action: "pause" })).status, 404);
  assert.equal((await ask({ action: "share", percent: 75 })).status, 404);
  assert.deepEqual(readdirSync(dir), ["activity.json"], "nothing was written");
});

test("a choice that can't be saved is an error, not a silent yes", async () => {
  process.env.OMA_DESKTOP_STATE_DIR = join(dir, "missing");
  assert.equal((await ask({ action: "pause" })).status, 503);
  delete process.env.OMA_DESKTOP_STATE_DIR;
  assert.equal((await ask({ action: "pause" })).status, 503);
});

test("the bar needs nothing from product analytics, and a server's page has no bar", async () => {
  let analytics: () => Promise<null> = async () => null;
  const stubs: Record<string, object> = {
    "next/server": { ...require("next/server") as object, connection: async () => {} },
    "../components/shell/heavy-work.tsx": { HeavyWork: () => createElement("i", null, "bar") },
    "../components/shell/product-analytics.tsx": { ProductAnalytics: () => createElement("i", null, "analytics") },
    "../components/design-system/confirm-dialog.tsx": { ConfirmDialog: () => null },
    "../lib/server/shared/product-analytics.ts": { browserAnalytics: () => analytics() },
  };
  for (const [path, exports] of Object.entries(stubs)) {
    const stub = new Module(require.resolve(path));
    stub.exports = exports;
    stub.loaded = true;
    require.cache[require.resolve(path)] = stub;
  }
  const { default: RootLayout } = require("../app/layout") as { default: (props: object) => ReactElement };
  const page = async () => {
    let html = "";
    for await (const part of (await prerenderToNodeStream(createElement(RootLayout), { onError() {} })).prelude) html += String(part);
    return html.match(/<i>\w+<\/i>/g)?.join("") ?? "";
  };
  assert.equal(await page(), "<i>bar</i><i>analytics</i>");
  analytics = async () => { throw new Error("The host app manager broke."); };
  assert.equal(await page(), "<i>bar</i>");
  analytics = async () => null;
  delete process.env.OMA_DESKTOP;
  assert.equal(await page(), "<i>analytics</i>");
});
