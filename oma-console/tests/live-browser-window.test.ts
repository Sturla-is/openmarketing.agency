/** Verifies the publisher's browser as a window in OMA Desktop, and that a server never hears of it. */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { actInLiveBrowser, readLiveScreen } from "../lib/server/agent/agent-live-browser";

const id = "a".repeat(32), path = `/workspace/campaigns/demo/publications/${id}/browser`;
const shown = { mode: "window", state: "closed", failed: false, url: "https://example.com/submit", reason: "Sign in, then press Done" };
const screen = { port: 9378, password: "5f9569b9", url: shown.url, reason: shown.reason };
const saved = { ...process.env };
let answer: object, calls: { method?: string; path?: string; body: unknown }[] = [];
const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  calls.push({ method: request.method, path: request.url, body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined });
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(answer));
});

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.OMA_WORKSPACE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OMA_WORKSPACE_API_KEY = "0".repeat(64);
  delete process.env.OMA_WORKSPACE_API_KEY_FILE;
});
beforeEach(() => { calls = []; delete process.env.OMA_DESKTOP; });
after(() => { server.close(); process.env = saved; });

test("a server refuses the window step before it asks anybody, and shows only its screen", async () => {
  await assert.rejects(actInLiveBrowser("demo", id, { type: "window", open: true }), /Send a click, drag, text, key or scroll/);
  assert.deepEqual(calls, []);
  answer = screen;
  assert.deepEqual(await readLiveScreen("demo", id), screen);
  answer = shown;
  await assert.rejects(readLiveScreen("demo", id), /invalid browser screen/);
});

test("the desktop opens the window, hears its state, and says when the person is done", async () => {
  process.env.OMA_DESKTOP = "1";
  answer = shown;
  assert.deepEqual(await readLiveScreen("demo", id), shown);
  answer = { ...shown, state: "opening" };
  assert.deepEqual(await actInLiveBrowser("demo", id, { type: "window", open: true }), answer);
  answer = { ...shown, state: "done" };
  assert.deepEqual(await actInLiveBrowser("demo", id, { type: "window", open: false }), answer);
  assert.deepEqual(calls.slice(1), [true, false].map((open) => ({ method: "POST", path, body: { type: "window", open } })));
  await assert.rejects(actInLiveBrowser("demo", id, { type: "window", open: true, url: "https://example.com" }), /Send a click/);
  answer = { ...shown, state: "strange" };
  await assert.rejects(readLiveScreen("demo", id), /invalid browser window/);
});
