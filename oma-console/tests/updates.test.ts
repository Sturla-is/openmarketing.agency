/** Server → Updates & backups, the update: the host bridge behind it and what the page shows in each state. */

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { UpdateSettings } from "../components/settings/update-settings";
import { readUpdates, updatesResponse } from "../lib/server/settings/apps-http";
import { updateStarted } from "../lib/server/settings/settings-events";
import { currentStep, rememberAnnounced, updateAnnounced, updateStatus, updateSteps, type UpdateStatus, loadUpdatesAgain } from "../lib/settings/updates";

// The sign-in proxy reaches `server-only` modules, which load only on the server under Next.js.
const require = createRequire(import.meta.url);
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;

const origin = "http://localhost:3000", key = "a".repeat(64);
const ready: UpdateStatus = { installed: "1.2.3", latest: "1.2.4", available: true, checked_at: "2026-01-02T03:04:05.000Z", check_failed: false, operation: null };
const operation = { id: "x", state: "running", from: "1.2.3", to: "1.2.4", stage: "switching", started_at: "2026-01-02T03:04:05.000Z" } as const;

async function host(t: TestContext) {
  const calls: { path?: string; auth?: string; body: unknown }[] = [];
  const answer = { status: 200, body: { ...ready, internal: key } as unknown };
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    calls.push({ path: request.url, auth: request.headers.authorization, body: text ? JSON.parse(text) : undefined });
    response.writeHead(answer.status, { "Content-Type": "application/json" }).end(JSON.stringify(answer.body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const dir = await mkdtemp(join(tmpdir(), "oma-updates-")), before = { ...process.env };
  await writeFile(join(dir, "key"), key);
  process.env.OMA_APP_MANAGER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OMA_APP_MANAGER_API_KEY_FILE = join(dir, "key");
  t.after(async () => { process.env = before; server.closeAllConnections(); server.close(); await rm(dir, { recursive: true }); });
  return { calls, answer };
}
function ask(body?: unknown, { site = origin, who = async () => ({ id: "owner" }) as { id: string } | null } = {}) {
  return updatesResponse(new Request(`${origin}/api/settings/updates`, body === undefined ? {} : {
    method: "POST", headers: { origin: site, "sec-fetch-site": site === origin ? "same-origin" : "cross-site", "content-type": "application/json" }, body: JSON.stringify(body),
  }), who);
}

test("a signed-in owner reads and starts updates; nobody else reaches the host", async (t) => {
  const { calls, answer } = await host(t);
  assert.equal((await ask(undefined, { who: async () => null })).status, 401);
  assert.equal((await ask({ action: "apply", version: "1.2.4" }, { site: "https://evil.example" })).status, 403);
  for (const bad of [{ action: "apply" }, { action: "apply", version: "latest" }, { action: "check", extra: 1 }]) assert.equal((await ask(bad)).status, 422);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await ask()).json(), ready);
  assert.equal((await ask({ action: "apply", version: "1.2.4" })).status, 200);
  assert.deepEqual(calls.map(({ path, auth, body }) => [path, auth, body]),
    [["/update", `Bearer ${key}`, undefined], ["/update", `Bearer ${key}`, { action: "apply", version: "1.2.4" }]]);
  answer.status = 409;
  answer.body = { error: key };
  const refused = await ask({ action: "apply", version: "1.2.4" });
  assert.equal(refused.status, 409);
  assert.doesNotMatch(await refused.text(), /aaaa/);
  assert.deepEqual(await readUpdates(), { initial: null, unsupported: false });
  answer.status = 404;
  assert.deepEqual(await readUpdates(), { initial: null, unsupported: true }, "an older host, or a source checkout, has no updates to offer");
});

test("a signed-out request gets the route's own 401, not the sign-in page", async () => {
  const { proxy } = await import("../proxy");
  assert.equal((await proxy(new NextRequest(origin + "/api/settings/updates"))).headers.get("location"), null);
  assert.match((await proxy(new NextRequest(origin + "/server/updates"))).headers.get("location") ?? "", /\/login\?next=%2Fserver%2Fupdates$/);
});

test("only a started update is counted", () => {
  assert.deepEqual(updateStarted({ action: "apply", version: "1.2.4" }), ["oma_update_started"]);
  assert.equal(updateStarted({ action: "check" }), null);
});

test("the page shows the offer, the running update, its failure and a host that can't answer", () => {
  const page = (initial: UpdateStatus | null, rest: { unsupported?: boolean; release?: string } = {}) => renderToStaticMarkup(createElement(UpdateSettings, { initial, ...rest }));
  // Each command stands in a box of its own, with when to use it.
  const commands = (html: string) => [...html.matchAll(/<figure class="code-block"><figcaption><span>([^<]+)<\/span>.*?<code>([^<]+)<\/code>/g)].map(([, when, command]) => [when, command]);
  assert.match(page(ready), /OMA 1\.2\.4 is available[\s\S]*releases\/tag\/v1\.2\.4[\s\S]*Update to 1\.2\.4/);
  // The server doesn't know the reader's time zone, so it names its own; the browser then shows local time.
  assert.match(page(ready), /Last checked <time[^>]*>Jan 2, 3:04\sAM UTC/);
  assert.match(page({ ...ready, latest: "1.2.3", available: false }), /This is the latest version/);
  const locked = page({ ...ready, editable: false });
  assert.deepEqual(commands(locked), [["Update OMA on the host", "oma upgrade"]]);
  assert.doesNotMatch(locked, /Update to 1\.2\.4/);
  const running = page({ ...ready, operation });
  assert.match(running, /Updating to OMA 1\.2\.4/);
  assert.match(running, /data-state="now" aria-current="step"[\s\S]*Switch your agents/);
  assert.doesNotMatch(running, /<button/);
  const failed = page({ ...ready, operation: { ...operation, state: "failed", message: "It went back." } });
  assert.match(failed, /role="alert">It went back\.[\s\S]*Update to 1\.2\.4/);
  assert.deepEqual(commands(page({ ...ready, cli_update: "npm i -g oma" })), [["The oma command on the host has its own update", "npm i -g oma"]]);

  // Without an answer from the host, the page still says which version runs: the one this Console came with.
  const silent = page(null, { release: "1.2.3" });
  assert.match(silent, /<h3[^>]*>OMA 1\.2\.3<\/h3>[\s\S]*isn’t answering/);
  assert.deepEqual(commands(silent), [["If no update is running, check OMA on the host", "oma status"]]);
  const older = page(null, { release: "1.2.3", unsupported: true });
  assert.match(older, /<h3[^>]*>OMA 1\.2\.3<\/h3>/);
  assert.deepEqual(commands(older).map(([, command]) => command), ["oma cli upgrade", "oma upgrade"]);
  // A source checkout has no version, and neither command would update it.
  const checkout = page(null, { unsupported: true });
  assert.match(checkout, /OMA from its source code/);
  assert.deepEqual(commands(checkout), []);
});

test("each version is announced once, and a newer one again", (t) => {
  const store = new Map<string, string>();
  const localStorage = { getItem: (name: string) => store.get(name) ?? null, setItem: (name: string, value: string) => void store.set(name, value) };
  Object.assign(globalThis, { window: { localStorage } });
  t.after(() => { Reflect.deleteProperty(globalThis, "window"); });
  assert.equal(updateAnnounced("1.2.4"), false);
  rememberAnnounced("1.2.4");
  assert.equal(updateAnnounced("1.2.4"), true);
  assert.equal(updateAnnounced("1.2.5"), false);
  Object.assign(globalThis, { window: {} });
  assert.equal(updateAnnounced("1.2.5"), true, "a browser that can't remember is never asked");
});

test("every stage the host reports belongs to one step", () => {
  const stages = updateStatus.shape.operation.unwrap().shape.stage.options;
  assert.deepEqual([...stages].sort(), updateSteps.flatMap((step) => [...step.stages]).sort());
  assert.deepEqual(stages.map(currentStep), [0, 1, 2, 3, 3]);
});

test("after a version change the page loads again in place, at an address every release has, with its chat", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  const loaded: string[] = [];
  Object.assign(globalThis, { window: { location: { search: "?chat=abc", hash: "", replace: (to: string) => loaded.push(to) } } });
  try { loadUpdatesAgain(); } finally {
    if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window");
  }
  assert.deepEqual(loaded, ["/settings/updates?chat=abc"]);
});
