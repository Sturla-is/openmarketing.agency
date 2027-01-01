/** Verifies project link validation, retry-safe agent delivery, and isolation from the backed-up conversation. */

import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { getDb } from "../lib/db";
import { startAgentRun } from "../lib/server/agent/agent-chat";
import { readDashboardAgentActivity } from "../lib/server/agent/agent-activity";
import { beginOnboarding, readOnboarding, resetOnboarding, skipOnboarding } from "../lib/server/onboarding/onboarding";
import {
  describesProject, filesOnlySetup, isProjectSetupComplete, readProjectFiles, readProjectSetup, retrySavedProjectSetup,
  sendProjectSetup, skipSavedProjectSetup, splitProjectLink, validateProjectDescription, validateProjectLinks,
} from "../lib/server/onboarding/project-setup";

const folder = mkdtempSync(join(tmpdir(), "oma-project-setup-"));
process.env.OMA_DATA_DIR = folder;
process.env.OMA_AGENT_URL = "http://vm:8642";
process.env.OMA_AGENT_API_KEY = "fixture-agent-key";
const db = getDb();

const requests: {
  path: string | undefined; method: string | undefined; url: string; description?: string; files?: string[]; saved: boolean;
}[] = [];
let responseStatus = 200, refusal: object = { message: "Workspace unavailable" };
let board: object = { state: "ready" };
const server = createServer(async (request, response) => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part);
  const { url, description, files } = JSON.parse(Buffer.concat(parts).toString());
  requests.push({
    path: request.url, method: request.method, url, ...(description !== undefined && { description }), ...(files && { files }),
    saved: Boolean(db.prepare("SELECT 1 FROM users WHERE json_extract(onboarding_state, '$.delivery.turnId') IS NOT NULL").get()),
  });
  response.writeHead(responseStatus, { "Content-Type": "application/json" });
  response.end(JSON.stringify(responseStatus === 200 ? board : refusal));
});

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  process.env.OMA_WORKSPACE_URL = "http://127.0.0.1:" + address.port;
  process.env.OMA_WORKSPACE_API_KEY = "a".repeat(64);
  delete process.env.OMA_WORKSPACE_API_KEY_FILE;
});

beforeEach(() => {
  db.exec("DELETE FROM users");
  requests.length = 0;
  responseStatus = 200;
  board = { state: "ready" };
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

test("accepts a website, a GitHub repository, or both", () => {
  assert.deepEqual(validateProjectLinks({ websiteUrl: " example.com/docs ", githubUrl: "github.com/oma/test-repo/" }), {
    ok: true,
    setup: { status: "done", websiteUrl: "https://example.com/docs", githubUrl: "https://github.com/oma/test-repo" },
  });
  assert.deepEqual(validateProjectLinks({ websiteUrl: "http://localhost:3000", githubUrl: "" }), {
    ok: true,
    setup: { status: "done", websiteUrl: "http://localhost:3000/", githubUrl: null },
  });
  assert.equal(validateProjectLinks({ websiteUrl: "example.com", githubUrl: "https://github.com/openmarketing-agency" }).ok, true);
  assert.deepEqual(validateProjectLinks({ websiteUrl: "", githubUrl: "github.com/oma/test-repo/" }), {
    ok: true,
    setup: { status: "done", websiteUrl: null, githubUrl: "https://github.com/oma/test-repo" },
  });
});

test("requires a valid source and validates both links when supplied", () => {
  assert.deepEqual(validateProjectLinks({ websiteUrl: "", githubUrl: "" }), {
    ok: false,
    errors: { websiteUrl: "Enter a website URL or a GitHub repository URL." },
  });
  assert.deepEqual(validateProjectLinks({ websiteUrl: "", githubUrl: "github.com/oma" }), {
    ok: false,
    errors: { githubUrl: "Enter a GitHub repository URL or add a website." },
  });
  assert.deepEqual(validateProjectLinks({ websiteUrl: "https://user:pw@example.com", githubUrl: "github.com.evil.test/owner/repo" }), {
    ok: false,
    errors: {
      websiteUrl: "Enter a website URL, such as example.com.",
      githubUrl: "Enter a GitHub repository or organization URL.",
    },
  });
  assert.deepEqual(validateProjectLinks({ websiteUrl: "javascript:alert(1)", githubUrl: "github.com/oma/test-repo" }), {
    ok: false,
    errors: { websiteUrl: "Enter a website URL, such as example.com." },
  });
});

test("saves the project first and retries the same board after a lost delivery", async () => {
  const id = "fixture-project-owner";
  const backup = { status: "ready", message: "Previous run", history: [] };
  db.prepare("INSERT INTO users (id, email, hashed_password, onboarding_state) VALUES (?, ?, ?, ?)")
    .run(id, "project@example.test", "fixture-hash", JSON.stringify(backup));

  const setup = { status: "done" as const, websiteUrl: "https://example.com/", githubUrl: null };
  responseStatus = 503;
  const first = await sendProjectSetup(id, setup);
  assert.equal(first.ok, false);
  const queued = readProjectSetup(id)!;
  assert.deepEqual(queued.setup, setup);
  assert.equal(isProjectSetupComplete(queued), false);

  responseStatus = 200;
  assert.deepEqual(await sendProjectSetup(id, setup), { ok: true });
  assert.deepEqual(requests, Array.from({ length: 2 }, () => ({
    path: "/workspace/onboarding/start", method: "POST", url: setup.websiteUrl, saved: true,
  })));
  assert.deepEqual(readProjectSetup(id)?.delivery, { ...queued.delivery, boardStarted: true });
  assert.equal(isProjectSetupComplete(readProjectSetup(id)), true);
  assert.equal(skipSavedProjectSetup(id), false);
  assert.deepEqual(await sendProjectSetup(id, setup), { ok: true });
  assert.equal(requests.length, 2);
  assert.deepEqual(readOnboarding(id).step, { status: "ready", message: "Previous run" });

  resetOnboarding(id);
  beginOnboarding(id);
  assert.equal(readOnboarding(id).step.status, "running");
  skipOnboarding(id);
  assert.deepEqual(readProjectSetup(id)?.agent, { status: "skipped", history: [] });
  assert.equal(readProjectSetup(id)?.delivery?.boardStarted, true);
});

test("a refused key says which one, and starts nothing", async () => {
  const id = "refused-key", message = "Composio didn’t accept the API key. Check the key, then try again.";
  db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)").run(id, "refused@example.test", "fixture-hash");
  const setup = { status: "done" as const, websiteUrl: "https://example.com/", githubUrl: null };
  responseStatus = 422;
  refusal = { message, code: "not_ready_composio" };
  assert.deepEqual(await sendProjectSetup(id, setup), { ok: false, status: 422, code: "not_ready_composio", error: message });
  assert.equal(isProjectSetupComplete(readProjectSetup(id)), false);
  assert.deepEqual(await retrySavedProjectSetup(id), { error: message, code: "not_ready_composio" });
  responseStatus = 200;
  assert.deepEqual(await retrySavedProjectSetup(id), {}, "with a key that works it goes on from the saved link");
  requests.length = 0;
});

test("a mistyped link can be corrected until its board has started", async () => {
  const id = "typo";
  db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)").run(id, "typo@example.test", "fixture-hash");
  const typo = { status: "done" as const, websiteUrl: "https://exmaple.com/", githubUrl: null };
  const correct = { ...typo, websiteUrl: "https://example.com/" };
  responseStatus = 503;
  assert.equal((await sendProjectSetup(id, typo)).ok, false);
  const first = readProjectSetup(id)!.delivery!.turnId;

  // The agent never took the typo, so the corrected link replaces it.
  assert.equal((await sendProjectSetup(id, correct)).ok, false);
  assert.deepEqual(readProjectSetup(id)?.setup, correct);
  assert.notEqual(readProjectSetup(id)?.delivery?.turnId, first, "a late answer to the typo can't count for the correction");
  responseStatus = 200;
  assert.deepEqual(await retrySavedProjectSetup(id), {});
  assert.equal(requests.at(-1)?.url, correct.websiteUrl);

  // Once a board has started, its link stays.
  assert.deepEqual(await sendProjectSetup(id, typo), { ok: true });
  assert.deepEqual(readProjectSetup(id)?.setup, correct);
  assert.equal(requests.length, 3);
});

test("a correction gives way to a board the agent did start", async () => {
  const id = "lost-answer";
  db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)").run(id, "lost@example.test", "fixture-hash");
  const started = { status: "done" as const, websiteUrl: "https://example.com/", githubUrl: null };
  responseStatus = 503;
  await sendProjectSetup(id, started);
  const saved = readProjectSetup(id);
  responseStatus = 409;
  const changed = await sendProjectSetup(id, { ...started, websiteUrl: "https://other.example.test/" });
  assert.match(changed.ok ? "" : changed.error, /already started from https:\/\/example\.com\//);
  assert.deepEqual(readProjectSetup(id), saved, "the details the board runs on are back");
  responseStatus = 200;
  assert.deepEqual(await retrySavedProjectSetup(id), {});
  assert.equal(requests.at(-1)?.url, started.websiteUrl);
});

test("the desktop app names OMA in that message and leaves the owner's own link as it is", async (t) => {
  t.after(() => { delete process.env.OMA_DESKTOP; });
  for (const [id, desktop, by] of [["app", true, "OMA"], ["server", false, "oma-agent"]] as const) {
    if (desktop) process.env.OMA_DESKTOP = "1"; else delete process.env.OMA_DESKTOP;
    db.exec("DELETE FROM users");
    db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)").run(id, `${id}@example.test`, "fixture-hash");
    const started = { status: "done" as const, websiteUrl: null, githubUrl: "https://github.com/example/oma-agent" };
    responseStatus = 503;
    await sendProjectSetup(id, started);
    responseStatus = 409;
    const changed = await sendProjectSetup(id, { ...started, githubUrl: "https://github.com/example/other" });
    assert.equal(changed.ok ? "" : changed.error,
      `${by} already started from https://github.com/example/oma-agent. Reload this page to carry on with it.`);
  }
});

test("the owner reads that the link is saved, whatever goes wrong after it", async (t) => {
  t.after(() => { delete process.env.OMA_DESKTOP; });
  board = { state: "unknown" };
  for (const [desktop, status, words] of [
    [true, 200, "Your link is saved. Something went wrong. Try again."],
    [true, 503, "Your link is saved. OMA is still starting. Try again in a moment."],
    [false, 200, "Your link is saved. oma-agent returned an invalid onboarding board."],
    [false, 503, "Your link is saved. Check oma-agent and try again."],
  ] as const) {
    if (desktop) process.env.OMA_DESKTOP = "1"; else delete process.env.OMA_DESKTOP;
    db.exec("DELETE FROM users");
    db.prepare("INSERT INTO users (id, email, hashed_password) VALUES ('owner', 'owner@example.test', 'fixture-hash')").run();
    responseStatus = status;
    const delivery = await sendProjectSetup("owner", { status: "done", websiteUrl: "https://bluebird.test/", githubUrl: null });
    assert.equal(delivery.ok ? "" : delivery.error, words);
  }
});

test("the one-link form starts a board directly for a GitHub repository", async () => {
  const result = validateProjectLinks(splitProjectLink(" github.com/oma/repo/ "));
  if (!result.ok) assert.fail("A repository URL can be the only source");
  db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)")
    .run("repo", "repo@example.test", "fixture-hash");
  assert.deepEqual(await sendProjectSetup("repo", result.setup), { ok: true });
  assert.equal(requests[0]?.url, "https://github.com/oma/repo");
  assert.equal(isProjectSetupComplete(readProjectSetup("repo")), true);
});

test("a business without a link starts its board from a description", async () => {
  assert.equal(describesProject("example.com"), false, "a link has no spaces");
  assert.equal(describesProject("  github.com/oma/repo  "), false);
  assert.equal(describesProject("We bake sourdough in Patan"), true);
  assert.deepEqual(validateProjectDescription("A  bakery"), { ok: false, error: "Tell us a little more: what you sell, and to whom." });
  assert.equal(validateProjectDescription("x ".repeat(1001)).ok, false, "longer than the agent takes");
  const result = validateProjectDescription("  We bake   sourdough in Patan and\nsell it on Instagram.  ");
  if (!result.ok) assert.fail("A description can be the only source");
  assert.deepEqual(result.setup, {
    status: "done", websiteUrl: null, githubUrl: null, description: "We bake sourdough in Patan and\nsell it on Instagram.",
  });
  db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)")
    .run("words", "words@example.test", "fixture-hash");
  assert.deepEqual(await sendProjectSetup("words", result.setup), { ok: true });
  assert.deepEqual(requests.map(({ path, url, description }) => ({ path, url, description })), [{
    path: "/workspace/onboarding/start", url: undefined, description: "We bake sourdough in Patan and\nsell it on Instagram.",
  }], "the agent gets the description and no link");
  const saved = readProjectSetup("words")?.setup;
  assert.equal(saved?.status === "done" && saved.description,
    "We bake sourdough in Patan and\nsell it on Instagram.", "saved, so a retry sends the same words");
  assert.equal(isProjectSetupComplete(readProjectSetup("words")), true);
});

test("files given at onboarding start a board alone or go along with a link", async () => {
  const deck = { id: "0123456789abcdef", name: "deck.pdf", size: 2048, type: "application/pdf" };
  const logo = { id: "fedcba9876543210", name: "logo.png", size: 512, type: "image/png" };
  assert.deepEqual(readProjectFiles(null), { ok: true, files: [] });
  assert.deepEqual(readProjectFiles(JSON.stringify([deck, logo])), { ok: true, files: [deck, logo] });
  for (const bad of ["not json", JSON.stringify([deck, deck]), JSON.stringify([{ ...deck, id: "../../etc" }]),
    JSON.stringify(Array.from({ length: 11 }, (_, index) => ({ ...deck, id: index.toString(16).padStart(16, "0") })))]) {
    assert.equal(readProjectFiles(bad).ok, false, bad.slice(0, 40));
  }
  const owner = db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, 'files@example.test', 'fixture-hash')");
  owner.run("files");
  assert.deepEqual(await sendProjectSetup("files", filesOnlySetup([deck, logo])), { ok: true });
  const saved = readProjectSetup("files")?.setup;
  assert.deepEqual(saved?.status === "done" && saved.files, [deck, logo], "saved, so a retry sends the same files");
  db.exec("DELETE FROM users");
  owner.run("both");
  assert.deepEqual(await sendProjectSetup("both", { status: "done", websiteUrl: "https://example.com/", githubUrl: null, files: [deck] }),
    { ok: true });
  assert.deepEqual(requests.map(({ url, description, files }) => ({ url, description, files })), [
    { url: undefined, description: undefined, files: [deck.id, logo.id] },
    { url: "https://example.com/", description: undefined, files: [deck.id] },
  ], "the agent gets the upload ids, never names or paths from the browser");
});

test("skipping setup creates no board", async () => {
  db.prepare("INSERT INTO users (id, email, hashed_password) VALUES (?, ?, ?)")
    .run("skipped", "skipped@example.test", "fixture-hash");
  assert.equal(skipSavedProjectSetup("skipped"), true);
  assert.equal(isProjectSetupComplete(readProjectSetup("skipped")), true);
  assert.deepEqual(await sendProjectSetup("skipped", {
    status: "done", websiteUrl: "https://example.com/", githubUrl: null,
  }), { ok: true });
  assert.equal(requests.length, 0);
});

test("a missing legacy run can resume on the board and keep its chat transcript", async (t) => {
  const id = "retry-owner";
  const setup = { status: "done", websiteUrl: "https://example.com/", githubUrl: null };
  const sessionId = "7dc3f6bb-9078-4b20-8778-70c5f444ec7a";
  const turnId = "f0443a71-3cd0-4326-a474-14ecd9215ba8";
  const backup = { status: "skipped", history: [] };
  let runStatus = 200;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith("/v1/runs")) return Response.json({ run_id: "run_legacy" }, { status: 202 });
    if (url.endsWith("/health/detailed")) return Response.json({ active_agents: 0, api_server: { active_runs: 1 } });
    assert.equal(url, "http://vm:8642/v1/runs/run_legacy");
    return Response.json({ status: "running", tool: "web_search" }, { status: runStatus });
  });
  const { handle } = await startAgentRun(id, { sessionId, turnId, message: "Research example.com." }, "default");
  const delivery = { sessionId, turnId, runHandle: handle };
  db.prepare("INSERT INTO users (id, email, hashed_password, onboarding_state) VALUES (?, ?, ?, ?)")
    .run(id, "retry@example.test", "fixture-hash", JSON.stringify({ kind: "project-setup", setup, agent: backup, delivery }));

  assert.deepEqual((await readDashboardAgentActivity(id)).setup, { status: "running", tool: "web_search" });
  assert.match((await retrySavedProjectSetup(id)).error ?? "", /still running/);
  assert.equal(requests.length, 0);
  runStatus = 503;
  assert.match((await retrySavedProjectSetup(id)).error ?? "", /verify the last setup run/);
  assert.equal(requests.length, 0);
  runStatus = 404;
  assert.deepEqual(await retrySavedProjectSetup(id), {});
  assert.deepEqual(readProjectSetup(id)?.delivery, { ...delivery, boardStarted: true });
  assert.deepEqual(readProjectSetup(id)?.agent, backup);
  assert.deepEqual(readProjectSetup(id)?.setup, setup);

  responseStatus = 503;
  assert.match((await retrySavedProjectSetup(id)).error ?? "", /link is saved/);
  assert.equal(requests[1]?.url, setup.websiteUrl);
});
