/** Verifies the session sandbox's requests: who may read and answer them, what reaches each service, and the second step. */

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { sandboxApproval } from "../lib/sandbox/sandbox-approvals";
import { answerSandboxRequest, readSandboxRequests } from "../lib/sandbox/sandbox-approvals-client";
import { readSandbox, sandboxResponse } from "../lib/server/sandbox/sandbox";
import { readSandboxApprovals, sandboxAnswerResponse, sandboxApprovalsResponse } from "../lib/server/sandbox/sandbox-approvals";

const origin = "http://console.test";
const key = "d".repeat(64);
const owner = async () => ({ id: "owner" });

const entry = (fields: object = {}) => ({
  id: "a1", agent: "default", campaign_id: null as string | null, target: undefined as string | undefined, action: "mode", summary: "Change the campaign acme to Yolo.", details: [],
  irreversible: false, created_at: "2026-12-26T08:00:00+00:00", expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  state: "pending", result: null, ...fields,
});
type Entry = ReturnType<typeof entry>;

/** Both services on one local server: the Workspace API and the host app manager. */
async function services(t: TestContext, { campaign = [], host = [], fail = {}, sandbox }: {
  campaign?: Entry[]; host?: Entry[]; fail?: Record<string, number>; sandbox?: object;
} = {}) {
  const answers: { path?: string; body: unknown; auth?: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const reply = (status: number, body: object) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
    const path = req.url ?? "";
    const from = path.startsWith("/workspace/") ? "campaign" : path.startsWith("/broker/") ? "host" : "sandbox";
    if (fail[from]) return reply(fail[from], { message: "secret detail", error: "secret detail" });
    if (from === "sandbox") {
      if (sandbox && req.method === "POST") answers.push({ path, body: JSON.parse(Buffer.concat(chunks).toString()), auth: req.headers.authorization });
      return sandbox ? reply(req.method === "POST" ? 202 : 200, sandbox) : reply(404, {});
    }
    const items = from === "campaign" ? campaign : host;
    if (req.method === "GET") return reply(200, { approvals: items });
    const body = JSON.parse(Buffer.concat(chunks).toString());
    answers.push({ path, body, auth: req.headers.authorization });
    const item = items.find(({ id }) => path.endsWith("/" + id));
    if (item?.state !== "pending") return reply(409, { message: "This was approved and has run.", error: "secret detail" });
    item.state = body.approve ? "done" : "refused";
    reply(200, item);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "oma-sandbox-approvals-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "key");
  await writeFile(file, key + "\n", { mode: 0o600 });
  const url = `http://127.0.0.1:${address.port}`;
  const env = { OMA_APP_MANAGER_URL: url, OMA_APP_MANAGER_API_KEY_FILE: file, OMA_WORKSPACE_URL: url, OMA_WORKSPACE_API_KEY_FILE: file,
    OMA_WORKSPACE_SOCKET: undefined };
  for (const [name, value] of Object.entries(env)) {
    const old = process.env[name];
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return answers;
}

const answer = (source: string, id: string, body: unknown, { session = owner as () => Promise<{ id: string } | null>, site = origin as string | null, type = "application/json" } = {}) =>
  sandboxAnswerResponse(new Request(`${origin}/api/approvals/sandbox/${source}/${id}`, {
    method: "POST", headers: { ...(site && { origin: site }), "content-type": type }, body: JSON.stringify(body),
  }), source, id, session);

test("only the signed-in owner on the Console's own pages can read or answer", async (t) => {
  const answers = await services(t, { campaign: [entry()] });
  const read = (session: () => Promise<{ id: string } | null>) => sandboxApprovalsResponse(new Request(origin + "/api/approvals/sandbox"), session);
  assert.equal((await read(async () => null)).status, 401);
  assert.equal((await read(owner)).headers.get("cache-control"), "private, no-store");
  assert.equal((await answer("campaign", "a1", { approve: true }, { session: async () => null })).status, 401);
  assert.equal((await answer("campaign", "a1", { approve: true }, { site: "https://elsewhere.test" })).status, 403);
  assert.equal((await answer("campaign", "a1", { approve: true }, { site: null })).status, 403);
  assert.equal((await answer("campaign", "a1", { approve: true }, { type: "text/plain" })).status, 415);
  for (const body of [{}, { approve: "yes" }, { approve: true, id: "a2" }]) assert.equal((await answer("campaign", "a1", body)).status, 422);
  for (const [source, id] of [["other", "a1"], ["campaign", "../a1"], ["campaign", "nope"], ["host", "a1"]]) {
    assert.equal((await answer(source, id, { approve: true })).status, 404, `${source}/${id}`);
  }
  assert.deepEqual(answers, []);
});

test("both services' requests come as one list, and each answer goes to the one that holds it", async (t) => {
  const answers = await services(t, {
    campaign: [entry({ id: "old", state: "done", result: "Mode changed." }), entry()],
    host: [entry({ id: "h1", agent: "maintenance", campaign_id: null, target: "wordpress", action: "apps restart", summary: "Restart WordPress." })],
  });
  const { items, errors } = await readSandboxApprovals();
  assert.deepEqual(errors, []);
  assert.deepEqual(items.map(({ source, id }) => `${source}/${id}`), ["campaign/a1", "host/h1", "campaign/old"]);
  assert.equal((await answer("campaign", "a1", { approve: false })).status, 200);
  assert.equal((await answer("host", "h1", { approve: true })).status, 200);
  assert.deepEqual(answers, [
    { path: "/workspace/sandbox/approvals/a1", body: { approve: false }, auth: `Bearer ${key}` },
    { path: "/broker/approvals/h1", body: { approve: true }, auth: `Bearer ${key}` },
  ]);
});

test("a second answer, from another tab or after the time is up, changes nothing", async (t) => {
  const answers = await services(t, { campaign: [entry(), entry({ id: "late", expires_at: "2020-01-01T00:00:00Z" })] });
  const both = await Promise.all([answer("campaign", "a1", { approve: true }), answer("campaign", "a1", { approve: true })]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409], "the service takes one answer");
  assert.equal((await answer("campaign", "a1", { approve: false })).status, 409);
  const sent = answers.length;
  const late = await answer("campaign", "late", { approve: true });
  assert.equal(late.status, 409);
  assert.match((await late.json()).error, /expired/);
  assert.equal(answers.length, sent);
});

test("what can't be undone needs the campaign's or app's name, checked on the server", async (t) => {
  const answers = await services(t, {
    campaign: [entry({ irreversible: true, action: "delete", target: "acme" })],
    host: [entry({ id: "h1", agent: "maintenance", campaign_id: null, target: "wordpress", irreversible: true })],
  });
  for (const body of [{ approve: true }, { approve: true, confirm: "" }, { approve: true, confirm: "wordpress" }]) {
    const response = await answer("campaign", "a1", body);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /Type acme/);
  }
  assert.deepEqual(answers, []);
  assert.equal((await answer("campaign", "a1", { approve: true, confirm: "acme" })).status, 200);
  assert.equal((await answer("host", "h1", { approve: false })).status, 200, "refusing needs no name");
  assert.deepEqual(answers.map(({ body }) => body), [{ approve: true }, { approve: false }]);
});

test("services without the sandbox add nothing, and a failing one says so without its own words once the sandbox is on", async (t) => {
  await t.test("missing", async (t) => {
    await services(t, { fail: { campaign: 404, host: 404 } });
    assert.deepEqual(await readSandboxApprovals(), { items: [], errors: [] });
  });
  await t.test("off", async (t) => {
    await services(t, { fail: { host: 503 }, sandbox: { enabled: false } });
    assert.deepEqual(await readSandboxApprovals(), { items: [], errors: [] });
  });
  await t.test("on", async (t) => {
    await services(t, { fail: { host: 503 }, sandbox: { enabled: true } });
    const { errors } = await readSandboxApprovals();
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Maintenance/);
    const failed = await answer("host", "h1", { approve: true });
    assert.equal(failed.status, 503);
    assert.doesNotMatch(await failed.text(), /secret detail/);
  });
  await t.test("one unreadable request doesn't hide the others", async (t) => {
    await services(t, { campaign: [entry(), entry({ id: "bad", state: "odd" })] });
    const { items, errors } = await readSandboxApprovals();
    assert.deepEqual(items.map(({ id }) => id), ["a1"]);
    assert.match(errors[0], /1 request has data/);
  });
});

test("the sandbox's state comes from the host, with the reason when it doesn't run", async (t) => {
  const cases: [Parameters<typeof services>[1], object][] = [
    [{ sandbox: { enabled: true } }, { state: "on" }], [{ sandbox: { enabled: false } }, { state: "off" }],
    [{ sandbox: { enabled: true, available: false, reason: "Restart OMA to start it." } }, { state: "unavailable", reason: "Restart OMA to start it." }],
    [{ sandbox: { enabled: true, editable: true, operation: null } }, { state: "on", editable: true }],
    [{ sandbox: { enabled: false, editable: false, operation: { enabled: true, state: "failed", stage: "checking", message: "Too old." } } },
      { state: "off", operation: { enabled: true, state: "failed", stage: "checking", message: "Too old." } }],
    [{}, { state: "unknown" }], [{ fail: { sandbox: 503 } }, { state: "unknown" }],
  ];
  for (const [host, expected] of cases) await t.test(JSON.stringify([host, expected]), async (t) => {
    await services(t, host);
    assert.deepEqual(await readSandbox(), expected);
  });
});

test("only the signed-in owner on the Console's own pages can switch the sandbox", async (t) => {
  const change = (body: unknown, { session = owner as () => Promise<{ id: string } | null>, site = origin as string | null, type = "application/json" } = {}) =>
    sandboxResponse(new Request(origin + "/api/settings/sandbox", { method: "POST", headers: { ...(site && { origin: site }), "content-type": type },
      body: JSON.stringify(body) }), session);
  const operation = { enabled: false, state: "queued", stage: "restarting" };
  const sent = await services(t, { sandbox: { enabled: true, editable: true, operation } });
  assert.equal((await change({ enabled: false }, { session: async () => null })).status, 401);
  assert.equal((await change({ enabled: false }, { site: "https://evil.example" })).status, 403);
  assert.equal((await change({ enabled: false }, { site: null })).status, 403);
  assert.equal((await change({ enabled: false }, { type: "text/plain" })).status, 415);
  assert.equal((await change({ enabled: "no" })).status, 422);
  assert.deepEqual(sent, []);
  const done = await change({ enabled: false });
  assert.deepEqual([done.status, await done.json()], [200, { state: "on", editable: true, operation }]);
  assert.deepEqual(sent.map(({ path, body }) => [path, body]), [["/sandbox", { enabled: false }]]);
  for (const [status, words] of [[403, /oma sandbox enable/], [429, /busy/]] as const) await t.test(String(status), async (t) => {
    await services(t, { fail: { sandbox: status } });
    const refused = await change({ enabled: true });
    assert.equal(refused.status, status);
    assert.match((await refused.json()).error, words);
  });
});

test("characters that hide or reorder words are written out, and times are read as text or seconds", () => {
  const item = sandboxApproval.parse(entry({ summary: "Delete \u202eemca\u202c for\u200b good.\u0007", details: ["", "Its posts"], created_at: 1_798_272_000 }));
  assert.equal(item.summary, "Delete \\u202eemca\\u202c for\\u200b good.\\u0007");
  assert.deepEqual(item.details, ["Its posts"]);
  assert.equal(item.createdAt, new Date(1_798_272_000_000).toISOString());
});

test("the name to type is the app or campaign the change happens to, not the asking agent's own", () => {
  const target = (fields: object) => sandboxApproval.parse(entry(fields)).target;
  assert.equal(target({ target: "listmonk", campaign_id: "acme" }), "listmonk");
  assert.equal(target({ campaign_id: "acme" }), "acme");
  assert.equal(target({}), null);
});

test("in the browser a double click sends one answer, and a failure is explained, never sent again", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let sent = 0;
  let reply = async () => Response.json({ answered: true });
  globalThis.fetch = async () => { sent += 1; return reply(); };
  const item = { source: "campaign" as const, id: "a1" };
  assert.deepEqual(await Promise.all([answerSandboxRequest(item, true), answerSandboxRequest(item, true)]), [{}, null]);
  assert.equal(sent, 1);
  reply = async () => Response.json({ error: "This request was already answered." }, { status: 409 });
  assert.deepEqual(await answerSandboxRequest(item, true), { error: "This request was already answered." });
  reply = async () => { throw new TypeError("offline"); };
  assert.match((await answerSandboxRequest(item, true))?.error ?? "", /Check the request’s state/);
  assert.equal(sent, 3);
  assert.equal(await readSandboxRequests(), null);
});
