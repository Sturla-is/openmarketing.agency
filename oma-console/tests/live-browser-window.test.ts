/** Verifies the publisher's browser as a window in OMA Desktop, and that a server never hears of it. */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { answersInTurn, browserView, endWindow, keepLooking, lastingProblem, stepError, unopened, type StepResult } from "../app/(console)/(workspace)/approvals/browser-view";
import { WindowStep } from "../app/(console)/(workspace)/approvals/live-browser-window";
import { IN_APP } from "../lib/publications/live-browser";
import { actInLiveBrowser, liveBrowserHeaders, readLiveScreen } from "../lib/server/agent/agent-live-browser";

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
  // By its status: in the app the words can be plainer ones.
  await assert.rejects(readLiveScreen("demo", id), { status: 502 });
});

test("each answer about the browser says when it comes from OMA Desktop, and never on a server", () => {
  assert.deepEqual(liveBrowserHeaders(), { "Cache-Control": "private, no-store" });
  process.env.OMA_DESKTOP = "1";
  assert.deepEqual(liveBrowserHeaders(), { "Cache-Control": "private, no-store", [IN_APP]: "1" });
});

test("in OMA Desktop a first look that fails is made again, and a server falls back to the picture", () => {
  const view = (status: number, body: object = { error: "The publisher's browser did not answer. Try again." }) =>
    [false, true].map((app) => browserView(new Response(null, { status, headers: app ? { [IN_APP]: "1" } : {} }), body));
  assert.deepEqual(view(200, shown), ["window", "window"]);
  assert.deepEqual(view(200, screen), ["screen", "screen"]);
  for (const passing of [500, 502, 503]) assert.deepEqual(view(passing), ["picture", "again"], String(passing));
  assert.deepEqual(view(410), ["picture", "gone"], "a page that is gone is no reason to show the picture's buttons in the app");
  assert.deepEqual(view(406), ["picture", "picture"], "the person's own Chrome has no window of its own");
  assert.deepEqual(view(409), ["picture", "again"], "a step that waits for nobody, or a publisher without a browser, has no picture either");
  assert.equal(browserView(undefined, {}), "picture", "no answer at all doesn't say where it is");
});

test("in OMA Desktop a problem that will not pass is said in its own words", () => {
  const said = (status: number, body: object) => lastingProblem(new Response(null, { status, headers: { [IN_APP]: "1" } }), body);
  for (const [status, error] of [[401, "Sign in to see the browser."], [409, "This listing is not waiting for you in the browser."],
    [422, "Open the window, or say you are done with it."], [500, "It broke."], [502, "The agent workspace returned an invalid browser window."]] as const) {
    assert.equal(said(status, { error }), error);
  }
  assert.match(said(500, {}), /Couldn’t reach the publisher’s browser/);
  for (const passing of [503, 504]) assert.equal(said(passing, { error: "The publisher's browser did not answer. Try again." }), "", String(passing));
  assert.equal(lastingProblem(undefined, {}), "", "no answer may be the network for a moment");
  assert.equal(said(200, shown), "");
  assert.equal(said(410, { error: "The publisher's tab is no longer open." }), "", "the card says itself that the page closed");
});

test("a look at the window that began before or during a press says nothing any more", () => {
  const turns = answersInTurn();
  const before = turns.look();
  assert.equal(before(), true);
  const pressed = turns.press(), during = turns.look();
  assert.deepEqual([before(), during()], [false, false]);
  const again = turns.press();
  pressed();
  assert.equal(turns.look()(), false, "Done is still on its way");
  again();
  assert.deepEqual([before(), during(), turns.look()()], [false, false, true]);
});

test("Done tells the window first, and says when that failed, but never holds a person up twice", async () => {
  const done: string[] = [];
  const end = (told: boolean, last: StepResult = {}, seen = true) => endWindow(async (open) => { done.push(`window ${open}`); return told; }, seen, last,
    async () => { done.push("step"); return { message: "Done." }; });
  assert.deepEqual(await end(true), { message: "Done." });
  assert.deepEqual(done.splice(0), ["window false", "step"]);
  const failed = await end(false);
  assert.match(failed.error ?? "", /Press Done again/);
  assert.deepEqual(done.splice(0), ["window false"], "the step waits, because nobody can ask the window once it is over");
  assert.deepEqual(await end(false, failed), { message: "Done." });
  assert.deepEqual(await end(false, { error: "Couldn’t reach OMA. Try again." }), failed, "another problem is not this one");
  // A problem that will not pass has its own words on the card, so these don't stand beside it. Another problem of the step does.
  assert.deepEqual([stepError(failed, "Sign in to see the browser."), stepError(failed, ""), stepError({ error: "Late." }, "Sign in.")],
    [undefined, failed.error, "Late."]);
  // A browser that never answered: no window is known, so nobody hears of one. It is told all the same, because after a reload it may be there.
  done.length = 0;
  assert.deepEqual(await end(false, {}, false), { message: "Done." });
  assert.deepEqual(done, ["window false", "step"]);
});

test("nobody looks at the browser again once the step is over, also when a look was under way", async () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const [when, endsAfter] of [["during a look", 20], ["between two looks", 70]] as const) {
    let looks = 0;
    const end: () => void = keepLooking(async () => {
      if (++looks === 2) setTimeout(() => end(), endsAfter);
      await pause(40);
      return true;
    }, 60);
    await pause(400);
    assert.equal(looks, 2, when);
  }
  let once = 0;
  keepLooking(async () => { once++; return false; }, 5);
  await pause(40);
  assert.equal(once, 1, "there is something to show");
});

test("the card says whether the window opens or goes away, and nobody can press meanwhile", () => {
  const card = (state: "opening" | "closing" | "open", opened: boolean) => renderToStaticMarkup(createElement(WindowStep, { paused: false,
    window: { shown: { ...shown, mode: "window", state }, opened, silent: false, problem: "", inApp: true, setShown: () => {}, heard: () => {}, ask: async () => true } }));
  assert.match(card("opening", false), /Opening the window…/);
  for (const opened of [false, true]) {
    assert.match(card("closing", opened), /Putting the window away…/);
    assert.doesNotMatch(card("closing", opened), /Opening/);
    assert.match(card("closing", opened), /<button[^>]* disabled/);
  }
  assert.match(card("open", true), /Did you finish in the window\?/);
});

test("a press on the button that fails says so only when no window was there", () => {
  const from = { mode: "window", state: "closed" } as Parameters<typeof unopened>[0];
  assert.deepEqual(unopened(from), { ...from, failed: true });
  for (const state of ["open", "done"] as const) assert.deepEqual(unopened({ ...from, state }), { ...from, state });
});
