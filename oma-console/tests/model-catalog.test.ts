/** The providers and models to choose from: there at once where the Console has them, and asked for until the agent gives them. */

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { waitForCatalog } from "../components/settings/use-model-catalog";
import { loadModelCatalog, pageModelCatalog } from "../lib/server/agent/agent-workspace";

const row = { provider: "openrouter", auth: "api_key", signedIn: false, canSignIn: false, models: ["a/b"], needsBaseUrl: false, baseUrl: "" };
const listNamed = (name: string) => ({ providers: [{ ...row, id: "openrouter", name }] });
/** Lets what waits on a promise go on, without the clock. */
const settle = async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };

test("the browser asks again, a little later each time, until the agent has its list", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const answers = [Response.json({}, { status: 503 }), new TypeError("Failed to fetch"), Response.json({ providers: "none" }), Response.json(listNamed("OpenRouter"))];
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (address: string) => {
    asked.push(address);
    const answer = answers[asked.length - 1];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const list = waitForCatalog(new AbortController().signal);
  for (const [wait, reads] of [[999, 1], [1, 2], [1_999, 2], [1, 3], [3_999, 3], [1, 4]]) {
    await settle();
    t.mock.timers.tick(wait);
    await settle();
    assert.equal(asked.length, reads);
  }
  assert.deepEqual(await list, listNamed("OpenRouter"));
  assert.deepEqual(new Set(asked), new Set(["/api/agent/model-catalog"]));
});

test("it stops asking once its page is gone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => { asked += 1; return Response.json({}, { status: 503 }); });
  const page = new AbortController(), list = waitForCatalog(page.signal);
  await settle();
  page.abort();
  t.mock.timers.tick(60_000);
  assert.equal(await list, undefined);
  assert.equal(asked, 1);
});

test("a page gets the last list at once, and waits only a moment for the first one", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "oma-model-catalog-")), socket = join(directory, "workspace.sock");
  const previous = process.env.OMA_WORKSPACE_SOCKET;
  const shared = globalThis as { omaModelCatalog?: unknown };
  let name = "First", wait = 2_000, status = 200;
  const agent = createServer((_request, response) => {
    const body = JSON.stringify(listNamed(name));
    setTimeout(() => response.writeHead(status).end(body), wait);
  });
  t.after(async () => {
    if (previous === undefined) delete process.env.OMA_WORKSPACE_SOCKET;
    else process.env.OMA_WORKSPACE_SOCKET = previous;
    delete shared.omaModelCatalog;
    await new Promise((resolve) => agent.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve) => agent.listen(socket, resolve));
  process.env.OMA_WORKSPACE_SOCKET = socket;
  delete shared.omaModelCatalog;

  const started = performance.now();
  assert.equal(await pageModelCatalog(), undefined, "the agent takes too long, so the form says it is loading");
  assert.ok(performance.now() - started < 1_950);
  while (!shared.omaModelCatalog) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await pageModelCatalog(), listNamed("First"), "its answer is kept for the next page");

  [name, wait] = ["Newer", 0];
  await loadModelCatalog(true);
  [name, status] = ["Broken", 502];
  assert.equal(await loadModelCatalog(), undefined, "a save still hears from the agent itself");
  assert.deepEqual(await pageModelCatalog(), listNamed("Newer"), "the last good one stays");
});
