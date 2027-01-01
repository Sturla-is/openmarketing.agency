/** Product analytics in the Console: route shapes only, the installation's own choice, and Settings → Privacy. */

import assert from "node:assert/strict";
import { once } from "node:events";
import { readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { NextRequest } from "next/server";

import controlLabels from "../lib/shared/control-labels.json";
import { knownLabel, pickedOption } from "../lib/shared/control-usage";
import { routeShape, scrubEvent } from "../lib/shared/product-analytics";
import { analyticsResponse, readAnalytics } from "../lib/server/settings/apps-http";
import { analyticsOptedOut, browserAnalytics, captureServerEvent, ingestResponse, rememberAnalytics } from "../lib/server/shared/product-analytics";
import { WorkspaceRequestError } from "../lib/server/agent/agent-workspace";
import { countSetupStep } from "../lib/server/onboarding/setup-events";
import { aiClientsChanged, consoleUrlChanged, countAppChange, countChange, hostingChanged, hostRequestAnswered, maintenanceAsked, maintenanceSwitched, sandboxSwitched, shippedApps } from "../lib/server/settings/settings-events";

// The sign-in proxy reaches `server-only` modules, which load only on the server under Next.js.
const require = createRequire(import.meta.url);
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;

const origin = "http://console.test";
const key = "e".repeat(64);
const installId = "0c9b0d42-8f3e-4a51-9c55-0b0b7f2b6a11";
const live = { OMA_ENVIRONMENT: "production", OMA_VERSION: "1.2.3" };

test("pages are counted by route shape: no names, IDs, search text or hostnames", () => {
  assert.equal(routeShape("/campaigns/acme-spring-launch/plan"), "/campaigns/:id/plan");
  assert.equal(routeShape("/campaigns/acme?view=tasks&status=blocked&q=secret+plan"), "/campaigns/:id?status=blocked&view=tasks");
  assert.equal(routeShape("/previews/0c9b0d42/brand-kit.png"), "/previews/:id/:id");
  assert.equal(routeShape("/settings/privacy"), "/settings/privacy");
  const secretLink = `/secrets/${"aB3_".repeat(8)}`;
  assert.equal(routeShape(secretLink), "/secrets/:id");
  assert.equal(routeShape(`/login?next=${encodeURIComponent(secretLink)}`), "/login");
  assert.equal(routeShape("/?view=Acme Corp"), "/");
  const event = scrubEvent({
    properties: { $current_url: "https://console.brand.example/brand/acme?tab=voice", $pathname: "/brand/acme", $host: "console.brand.example",
      title: "Acme launch · OMA", $referrer: "https://mail.example/inbox/123", $referring_domain: "mail.example", $event_type: "click" },
    $set_once: { $initial_current_url: "https://console.brand.example/campaigns/acme", $initial_referrer: "https://x.example" },
  });
  assert.deepEqual(event, {
    properties: { $current_url: "https://console/brand/:id?tab=voice", $pathname: "/brand/:id", $host: "console", $event_type: "click" },
    $set_once: { $initial_current_url: "https://console/campaigns/:id" },
  });
});

test("every Console page is counted by its own words", () => {
  const app = join(import.meta.dirname, "../app");
  const pages = readdirSync(app, { recursive: true, encoding: "utf8" }).map((file) => file.split("\\").join("/"))
    .filter((file) => /(^|\/)page\.tsx$/.test(file))
    .map((file) => "/" + file.split("/").slice(0, -1).filter((part) => !/^[(@]/.test(part)).join("/"));
  assert(pages.length > 40);
  // A new page's fixed words belong in ROUTE_WORDS; without them it is counted as ":id".
  for (const page of new Set(pages)) assert.equal(routeShape(page.replace(/\[.*?\]/g, "acme-x1")), page.replace(/\[.*?\]/g, ":id"));
});

test("a control is named only by a label OMA's source gives it", () => {
  const labels = new Set(controlLabels);
  for (const label of ["Approve", "Campaigns", "Week", "Posts", "Updates & backups"]) assert.equal(knownLabel(label, labels), label);
  assert.equal(knownLabel("  Sign\n out ", labels), "Sign out");
  // OMA adds a name at the end of some labels; the name stays behind.
  assert.equal(knownLabel("Copy https://acme.example/launch", new Set(["Copy …"])), "Copy …");
  for (const text of ["Acme spring launch", "hello@acme.example", "", null]) assert.equal(knownLabel(text, labels), undefined);
});

test("a choice in a list is counted by the list's label, and named only when OMA wrote it", () => {
  const field = { getAttribute: (name: string) => name === "aria-label" ? "Campaign" : null, closest: () => null, parentElement: null } as unknown as HTMLButtonElement;
  const used = { control: "Campaign", kind: "list", area: "page", section: null };
  assert.deepEqual(pickedOption(field, "All campaigns", new Set(controlLabels)), { ...used, choice: "All campaigns" });
  assert.deepEqual(pickedOption(field, "Acme spring launch", new Set(controlLabels)), { ...used, choice: "other" });
});

test("apps OMA ships are named, and any other is \"other\"", () => {
  const shipped = readdirSync(join(import.meta.dirname, "../../oma-cli/catalog/apps"));
  assert.deepEqual([...shippedApps].sort(), ["camofox", ...shipped].sort());
  const sent: unknown[] = [];
  const capture = async (...event: unknown[]) => { sent.push(event); return true; };
  countAppChange("ghost", "settings", capture);
  countAppChange("acme-shop", "add", capture);
  assert.deepEqual(sent, [["app_settings_saved", { app: "ghost" }], ["app_domain_changed", { app: "other", action: "add" }]]);
});

test("Maintenance messages and host requests are counted without their words", () => {
  assert.deepEqual(maintenanceAsked({ action: "send", message: "Acme is down", incidentId: "i1" }),
    ["maintenance_message_sent", { about_incident: true, characters: 12 }]);
  assert.equal(maintenanceAsked({ action: "stop", handle: "x" }), null);
  assert.deepEqual(hostRequestAnswered({ approve: true, confirm: "acme" }), ["sandbox_request_answered", { approved: true, state: null }]);
});

test("the operator environment and test runs opt the Console out", () => {
  assert.equal(analyticsOptedOut({ DO_NOT_TRACK: "1" }), true);
  assert.equal(analyticsOptedOut({ OMA_ANALYTICS: "0" }), true);
  assert.equal(analyticsOptedOut({ NODE_ENV: "test" }), true);
  assert.equal(analyticsOptedOut(live), false);
});

test("server events go to PostHog as the installation, labelled as the Console, only while analytics is on", async () => {
  const sent: Array<{ url: string; body: { api_key: string; batch: Array<{ event: string; distinct_id: string; properties: object }> } }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response("{}");
  }) as unknown as typeof fetch;
  rememberAnalytics({ enabled: true, installId });
  assert.deepEqual(await browserAnalytics(live), { installId, environment: "production", version: "1.2.3" });
  assert.deepEqual(await browserAnalytics({ OMA_ENVIRONMENT: "production" }), { installId, environment: "development", version: "dev" });
  // What the host says counts more: a production build looks the same on a source checkout, a test installation and a real one.
  for (const environment of ["development", "testing", "production"] as const) {
    rememberAnalytics({ enabled: true, installId, environment });
    assert.deepEqual(await browserAnalytics(live), { installId, environment, version: "1.2.3" });
  }
  assert.equal(await captureServerEvent("user_signed_in", { first: true }, { env: live, fetcher }), true);
  assert.equal(sent[0].url, "https://us.i.posthog.com/batch/");
  assert.match(sent[0].body.api_key, /^phc_/);
  assert.deepEqual(sent[0].body.batch[0].event, "user_signed_in");
  assert.equal(sent[0].body.batch[0].distinct_id, installId);
  assert.deepEqual(sent[0].body.batch[0].properties, { first: true, oma_surface: "console", install_id: installId, oma_version: "1.2.3",
    oma_environment: "production", $lib: "oma-console-server" });

  assert.equal(await captureServerEvent("x", {}, { env: { ...live, DO_NOT_TRACK: "1" }, fetcher }), false);
  rememberAnalytics({ enabled: false, installId });
  assert.equal(await browserAnalytics(live), null);
  assert.equal(await captureServerEvent("x", {}, { env: live, fetcher }), false);
  rememberAnalytics(null);
  assert.equal(await captureServerEvent("x", {}, { env: live, fetcher }), false);
  assert.equal(sent.length, 1);
  const failing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  rememberAnalytics({ enabled: true, installId });
  assert.equal(await captureServerEvent("x", {}, { env: live, fetcher: failing }), false);
  rememberAnalytics(null);
});

test("the browser's events reach PostHog without the sign-in cookie or the Console's address", async () => {
  const sent: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: Object.fromEntries(new Headers(init.headers)), body: Buffer.from(init.body as ArrayBuffer).toString() });
    return new Response("{}");
  }) as unknown as typeof fetch;
  const post = (body = "events", query = "?ip=0&_=1&ver=1.467.3&compression=gzip-js") =>
    ingestResponse(new Request(`https://console.brand.example/ingest/e/${query}`, { method: "POST", body, headers: {
      cookie: "oma_access=session-token", authorization: "Bearer x", origin: "https://console.brand.example",
      referer: "https://console.brand.example/campaigns/acme", "x-forwarded-for": "203.0.113.9",
      "x-forwarded-host": "console.brand.example", "content-type": "text/plain",
    } }), { env: live, fetcher });
  rememberAnalytics({ enabled: true, installId });
  assert.equal((await post()).status, 200);
  assert.deepEqual(sent, [{ url: "https://us.i.posthog.com/e/?compression=gzip-js", headers: { "content-type": "text/plain" }, body: "events" }]);
  assert.equal((await post("x".repeat(1024 * 1024 + 1))).status, 413);

  // A tab that was open when analytics was turned off gets an answer, and nothing goes on.
  rememberAnalytics({ enabled: false, installId });
  assert.equal((await post()).status, 200);
  assert.equal(sent.length, 1);
  const failing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  rememberAnalytics({ enabled: true, installId });
  assert.equal((await ingestResponse(new Request("https://c.example/ingest/e/", { method: "POST", body: "x" }), { env: live, fetcher: failing })).status, 502);
  rememberAnalytics(null);
});

async function bridge(t: TestContext) {
  let enabled = true;
  const calls: Array<{ method?: string; body?: unknown }> = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    calls.push({ method: req.method, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url !== "/analytics" || req.headers.authorization !== `Bearer ${key}`) { res.statusCode = 404; res.end("{}"); return; }
    if (req.method === "POST") enabled = body.enabled;
    res.end(JSON.stringify({ enabled, installId, environment: "testing" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const dir = await mkdtemp(join(tmpdir(), "oma-analytics-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "key");
  await writeFile(file, `${key}\n`, { mode: 0o600 });
  for (const [name, value] of Object.entries({ OMA_APP_MANAGER_URL: `http://127.0.0.1:${address.port}`, OMA_APP_MANAGER_API_KEY_FILE: file })) {
    const old = process.env[name];
    process.env[name] = value;
    t.after(() => { if (old === undefined) delete process.env[name]; else process.env[name] = old; });
  }
  return calls;
}

const call = (body?: unknown, { user = "owner" as string | null, site = origin } = {}, changed?: (setting: unknown) => void) =>
  analyticsResponse(new Request(origin + "/api/settings/analytics", body === undefined ? undefined : {
    method: "POST", headers: { origin: site, "content-type": "application/json" }, body: JSON.stringify(body),
  }), async () => user ? { id: user } : null, changed);

test("Settings → Privacy reads and switches the installation's setting through the private operator bridge", async (t) => {
  const calls = await bridge(t);
  const seen: unknown[] = [];
  const off = { enabled: false, installId, environment: "testing" };
  assert.deepEqual(await (await call()).json(), { ...off, enabled: true });
  assert.deepEqual(await (await call({ enabled: false }, {}, (setting) => seen.push(setting))).json(), off);
  assert.deepEqual(seen, [off]);
  assert.deepEqual(await readAnalytics(), off);
  assert.deepEqual(calls.map(({ method, body }) => ({ method, body })), [
    { method: "GET", body: undefined }, { method: "POST", body: { enabled: false } }, { method: "GET", body: undefined },
  ]);
});

test("a privacy change needs a session, a same-origin write and a boolean-only body", async (t) => {
  const calls = await bridge(t);
  assert.equal((await call(undefined, { user: null })).status, 401);
  assert.equal((await call({ enabled: false }, { site: "https://other.example.test" })).status, 403);
  assert.equal((await call({ enabled: "no" })).status, 422);
  assert.equal((await call({ enabled: false, installId: "x" })).status, 422);
  assert.equal(calls.length, 0);
});

test("events on their way to PostHog pass the sign-in check; the privacy API answers its own 401", async () => {
  const { proxy } = await import("../proxy");
  for (const path of ["/ingest/e", "/ingest/e/"]) {
    const response = await proxy(new NextRequest(origin + path, { method: "POST" }));
    assert.equal(response.headers.get("location"), null, path);
  }
  const settings = await proxy(new NextRequest(origin + "/api/settings/analytics"));
  assert.equal(settings.headers.get("location"), null);
  const page = await proxy(new NextRequest(origin + "/settings/privacy"));
  assert.match(page.headers.get("location") ?? "", /\/login\?next=%2Fsettings%2Fprivacy$/);
});

test("a settings change is counted once it worked, by kind, and its handler still gets the whole request", async () => {
  const sent: unknown[] = [];
  const capture = ((...event: unknown[]) => { sent.push(event); return Promise.resolve(true); }) as typeof captureServerEvent;
  async function change(event: Parameters<typeof countChange>[2], body: object | undefined, { method = "POST", status = 200 } = {}) {
    let received: unknown;
    const response = await countChange(new Request(`${origin}/api/settings/x`, { method, body: body && JSON.stringify(body) }), async (request) => {
      received = body && await request.json();
      return Response.json({ kept: true }, { status });
    }, event, capture);
    assert.deepEqual(received, body);
    assert.deepEqual([response.status, await response.json()], [status, { kept: true }]);
    return sent.splice(0);
  }
  const hosting = { mode: "tunnel", consoleUrl: "https://console.acme.example", connectorToken: "acme-token" };
  assert.deepEqual(await change(hostingChanged, { ...hosting, action: "apply" }), [["hosting_changed", { action: "apply", mode: "tunnel" }]]);
  assert.deepEqual(await change(hostingChanged, { ...hosting, action: "plan" }), []);
  assert.deepEqual(await change(hostingChanged, { ...hosting, action: "apply" }, { status: 409 }), []);
  assert.deepEqual(await change(hostingChanged, { action: "apply", mode: "acme" }), [["hosting_changed", { action: "apply", mode: null }]]);
  assert.deepEqual(await change(consoleUrlChanged, { url: "https://acme.example" }), [["console_url_changed"]]);
  assert.deepEqual(await change(maintenanceSwitched, { enabled: false }), [["maintenance_switched", { enabled: false }]]);
  assert.deepEqual(await change(sandboxSwitched, { enabled: true }), [["sandbox_switched", { enabled: true }]]);
  assert.deepEqual(await change(aiClientsChanged, { name: "Acme laptop" }), [["mcp_key_created", { can_write: true, expires: false }]]);
  assert.deepEqual(await change(aiClientsChanged, { name: "Acme", scopes: ["oma:read"], expiresInDays: 30 }),
    [["mcp_key_created", { can_write: false, expires: true }]]);
  assert.deepEqual(await change(aiClientsChanged, { enabled: true }, { method: "PUT" }), [["mcp_server_switched", { enabled: true }]]);
  assert.deepEqual(await change(aiClientsChanged, undefined, { method: "DELETE" }), [["mcp_key_revoked"]]);
  assert.deepEqual(aiClientsChanged({}, "DELETE", true), ["mcp_connection_revoked"]);
  assert.deepEqual(await change(maintenanceSwitched, undefined, { method: "GET" }), []);
});

test("each step of setting up a campaign is counted with how it went, never why in words", async () => {
  const sent: unknown[] = [];
  const capture = ((...event: unknown[]) => { sent.push(event); return Promise.resolve(true); }) as typeof captureServerEvent;
  assert.equal(await countSetupStep({ step: "pick" }, async () => "kept", capture), "kept");
  await countSetupStep({ step: "agents", action: "back" }, async () => undefined, capture);
  const refused = new WorkspaceRequestError(409, "Acme’s plan isn’t finished.");
  await assert.rejects(countSetupStep({ step: "connect" }, async () => { throw refused; }, capture), refused);
  await assert.rejects(countSetupStep({ step: "plan" }, async () => { throw new TypeError("Acme"); }, capture), TypeError);
  assert.deepEqual(sent, [["pick", "done", "success", 200], ["agents", "back", "success", 200], ["connect", "done", "failure", 409],
    ["plan", "done", "failure", 500]].map(([step, action, outcome, status]) => ["campaign_setup_step", { step, action, outcome, status }]));
});
