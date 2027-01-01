/** Settings in the desktop app: how much of the computer OMA may use. What it says, when it shows, and how a choice is saved. */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { prerenderToNodeStream } from "react-dom/static";

import { choiceSaver, type ShareChoice } from "../lib/desktop/computer-share";

const require = createRequire(import.meta.url);
for (const [path, exports] of Object.entries<Record<string, unknown>>({
  "server-only": {},
  "next/navigation": { redirect() {}, usePathname: () => "/settings/agents", useRouter: () => ({ refresh() {} }) },
  "../lib/auth/dal.ts": { requireUser: async () => ({ id: "owner" }) },
  "../lib/server/agent/page-workspace.ts": { loadPageWorkspace: async () => ({ error: "The agents don’t answer." }) },
  "../lib/server/settings/apps-http.ts": { readMaintenance: async () => null },
  "../lib/server/sandbox/sandbox.ts": { readSandbox: async () => ({ state: "unknown" }) },
  "../components/settings/standalone-model-settings.tsx": { StandaloneModelSettings: () => null },
})) {
  const resolved = require.resolve(path);
  const stub = new Module(resolved);
  stub.exports = exports;
  stub.loaded = true;
  require.cache[resolved] = stub;
}
(Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions[".css"] = (module) => { module.exports = {}; };
const { default: AgentSettingsPage } = require("../app/(console)/(workspace)/settings/agents/page") as { default: () => ReactElement };

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "oma-share-"));
  process.env.OMA_DESKTOP = "1";
  process.env.OMA_DESKTOP_STATE_DIR = dir;
});
afterEach(() => {
  delete process.env.OMA_DESKTOP;
  delete process.env.OMA_DESKTOP_STATE_DIR;
  rmSync(dir, { recursive: true, force: true });
});

async function settings() {
  const { prelude } = await prerenderToNodeStream(createElement(AgentSettingsPage));
  let html = "";
  for await (const part of prelude) html += String(part);
  return html;
}
const question = "How much of your computer may OMA use?";
const chosen = (html: string) => [...html.matchAll(/<input type="radio"[^>]*>/g)].filter(([input]) => / checked=""/.test(input)).map(([input]) => input.match(/value="(\d+)"/)?.[1]);

test("Settings asks one plain question with four choices, and shows the saved one, also while the agents don't answer", async () => {
  const html = await settings();
  assert.equal(html.split(question).length, 2, "asked once");
  const [group] = html.match(/<fieldset[\s\S]*<\/fieldset>/) ?? [""];
  assert.match(group, /role="radiogroup"/);
  assert.match(html, /<form><fieldset/, "its own group of choices, or the page's second copy unchecks them while it loads");
  const [, title, hint] = group.match(/aria-labelledby="([^"]+)" aria-describedby="([^"]+)"/) ?? [];
  assert.match(html, new RegExp(`<h3 id="${title}">How much`));
  assert.match(html, new RegExp(`<p id="${hint}">[^<]*your own apps go first`));
  assert.deepEqual([...group.matchAll(/<b>([^<]+)<\/b>/g)].map(([, label]) => label), ["A quarter", "Half", "Most of it", "All of it"]);
  assert.match(group, /<b>Half<\/b><span>The normal choice<\/span>/);
  assert.deepEqual(chosen(html), ["50"], "half, until the owner chooses");
  const words = html.slice(html.indexOf("<section"), html.indexOf("</section>")).replace(/<[^>]+>/g, " ");
  assert.doesNotMatch(words, /cpu|governor|render|process|percent|%/i);

  writeFileSync(join(dir, "control.json"), JSON.stringify({ paused: false, startNow: [], cpuPercent: 75 }));
  assert.deepEqual(chosen(await settings()), ["75"]);
  writeFileSync(join(dir, "control.json"), JSON.stringify({ paused: false, startNow: [], cpuPercent: 60 }));
  assert.deepEqual(chosen(await settings()), [], "a number that isn't one of the four isn't shown as one of them");
});

test("without the app there is no such question", async () => {
  delete process.env.OMA_DESKTOP;
  writeFileSync(join(dir, "control.json"), JSON.stringify({ cpuPercent: 75 }));
  assert.doesNotMatch(await settings(), /How much of your computer|type="radio"/);
});

test("a share that changed elsewhere starts the question afresh", async () => {
  type Element = { type?: unknown; props?: Record<string, unknown>; key?: string | null };
  const find = (node: unknown): ((props: object) => Promise<Element>) | undefined => {
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    const { type, props } = (node ?? {}) as Element;
    return typeof type === "function" && type.name === "ComputerShare" ? type as never : props && find(props.children);
  };
  const share = find(AgentSettingsPage())!;
  for (const cpuPercent of [75, 25]) {
    writeFileSync(join(dir, "control.json"), JSON.stringify({ cpuPercent }));
    assert.equal((await share({})).key, String(cpuPercent));
  }
});

/** A saver whose saves end when the test says so. */
function trial(saved: number) {
  const shown: ShareChoice[] = [], asked: number[] = [], ends: ((ok: boolean) => void)[] = [];
  const choose = choiceSaver(saved, (percent) => { asked.push(percent); return new Promise((done) => ends.push(done)); }, (choice) => { shown.push(choice); });
  const end = async (ok: boolean) => { ends.shift()!(ok); await new Promise((done) => setImmediate(done)); };
  return { choose, end, asked, now: () => shown.at(-1) };
}

test("a choice shows at once, and says Saved only when it is", async () => {
  const { choose, end, asked, now } = trial(50);
  choose(75);
  assert.deepEqual(now(), { percent: 75, state: "saving" });
  await end(true);
  assert.deepEqual([now(), asked], [{ percent: 75, state: "saved" }, [75]]);
});

test("a choice that couldn't be saved goes back to the saved one, and can be made again", async () => {
  const { choose, end, asked, now } = trial(50);
  choose(100);
  await end(false);
  assert.deepEqual(now(), { percent: 50, state: "failed" });
  choose(100);
  await end(true);
  assert.deepEqual([now(), asked], [{ percent: 100, state: "saved" }, [100, 100]]);
  choose(25);
  await end(false);
  assert.deepEqual(now(), { percent: 100, state: "failed" }, "back to what was saved last");
});

test("with the arrow keys through the choices, the last one is what stays", async () => {
  const { choose, end, asked, now } = trial(25);
  for (const percent of [50, 75, 100]) choose(percent);
  assert.deepEqual([now(), asked], [{ percent: 100, state: "saving" }, [50]], "one save at a time");
  await end(true);
  assert.deepEqual([now(), asked], [{ percent: 100, state: "saving" }, [50, 100]]);
  await end(false);
  assert.deepEqual(now(), { percent: 50, state: "failed" }, "the first one was saved");
});

test("a save that breaks counts as not saved, and the next choice works", async () => {
  const shown: ShareChoice[] = [];
  let broken = true;
  const choose = choiceSaver(50, async () => { if (broken) throw new Error("x"); return true; }, (choice) => { shown.push(choice); });
  await choose(75).catch(() => {});
  assert.deepEqual(shown.at(-1), { percent: 50, state: "failed" });
  broken = false;
  await choose(75);
  assert.deepEqual(shown.at(-1), { percent: 75, state: "saved" });
});
