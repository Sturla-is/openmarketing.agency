import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { externalMcpAdminHeaders, WorkspaceRequestError, type CampaignToolConnections } from "../lib/server/agent/agent-workspace";
import { externalMcpCallbackResponse, externalMcpResponse } from "../lib/server/settings/external-mcp-http";
import { externalMcpSetup, type ExternalMcpSetup } from "../lib/server/settings/external-mcp-setup";
import { endpointAt, externalMcpSetupPath } from "../lib/settings/external-mcp";

const origin = "http://localhost:3000";
const url = `${origin}/api/external-mcps`;
const request = (body: unknown, source = origin) => new Request(url, {
  method: "POST", headers: { "Content-Type": "application/json", Origin: source }, body: JSON.stringify(body),
});
const owner = async () => ({ id: "owner", email: "owner@example.test" });

test("External MCP proof is sent only to loopback or the OMA-enabled Docker host bridge", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "oma-external-mcp-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const key of ["OMA_WORKSPACE_URL", "OMA_WORKSPACE_DOCKER_BRIDGE", "OMA_EXTERNAL_MCP_ADMIN_KEY_FILE"]) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  const proof = "a".repeat(64);
  process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE = join(directory, "external-mcp-admin.key");
  writeFileSync(process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE, proof, { mode: 0o400 });

  delete process.env.OMA_WORKSPACE_DOCKER_BRIDGE;
  process.env.OMA_WORKSPACE_URL = "http://127.0.0.1:18643";
  assert.deepEqual(externalMcpAdminHeaders(), { "X-OMA-External-MCP-Admin": proof });

  const bridge = "http://host.docker.internal:18643";
  const denied = { status: 501 } satisfies Partial<WorkspaceRequestError>;
  process.env.OMA_WORKSPACE_URL = bridge;
  assert.throws(externalMcpAdminHeaders, denied);
  process.env.OMA_WORKSPACE_DOCKER_BRIDGE = "1";
  for (const url of ["https://host.docker.internal:18643", "http://omaworkspace.example.test:18643",
    "http://host.docker.internal.example.test:18643", "http://host.docker.internal:18643/another-path"]) {
    process.env.OMA_WORKSPACE_URL = url;
    assert.throws(externalMcpAdminHeaders, denied);
  }
  process.env.OMA_WORKSPACE_URL = bridge;
  assert.deepEqual(externalMcpAdminHeaders(), { "X-OMA-External-MCP-Admin": proof });
  delete process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE;
  assert.throws(externalMcpAdminHeaders, denied);
});

test("external MCP administration rejects missing owner and cross-origin mutations before touching Workspace", async () => {
  const unexpected = async () => { assert.fail("must not contact Workspace"); };
  assert.equal((await externalMcpResponse(new Request(url), async () => null, unexpected)).status, 401);
  assert.equal((await externalMcpResponse(request({ action: "revoke", id: "workspace_" + "a".repeat(32) }), async () => null, unexpected)).status, 401);
  assert.equal((await externalMcpResponse(request({ action: "register" }, "https://other.example.test"), owner, unexpected)).status, 403);
});

test("admin registration sends secrets only to Workspace, with a projected no-store reply", async () => {
  const secret = "fake-upstream-secret";
  const id = "workspace_" + "a".repeat(32);
  const body = { action: "register", name: "Fixture", url: "https://mcp.example.test/mcp", headers: { "X-Api-Key": secret } };
  const response = await externalMcpResponse(request({ ...body, name: "  Fixture  " }), owner, async (sent) => {
    assert.deepEqual(sent, body);
    return { available: true, endpoints: [{ id, status: "not-tested", name: body.name, url: body.url,
      has_headers: true, headers: body.headers }] };
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const data = await response.json();
  assert.equal(data.endpoints[0].has_headers, true);
  assert.equal(data.endpoints[0].name, "Fixture");
  assert.ok(!JSON.stringify(data).includes(secret));
});

test("registering an External MCP requires a nonblank name", async () => {
  for (const name of [undefined, "", "   "]) {
    const response = await externalMcpResponse(request({ action: "register", name, url: "https://mcp.example.test/mcp" }), owner,
      async () => assert.fail("must reject missing names before contacting Workspace"));
    assert.equal(response.status, 422);
  }
});

test("OAuth authorization returns to the Console's own callback, never a client-named one", async (t) => {
  const previous = process.env.OMA_APP_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.OMA_APP_URL;
    else process.env.OMA_APP_URL = previous;
  });
  const id = "workspace_" + "a".repeat(32);
  const flow = { flow_id: "f".repeat(32), status: "authorization_required", authorization_url: "https://auth.example.test/authorize?state=s" };
  const reply = { available: true, flow, endpoints: [{ id, name: "OAuth", url: "https://mcp.example.test/mcp", has_headers: false,
    status: "not-tested", tool_count: null, auth: "oauth", authorized: false }] };
  const sent: unknown[] = [];
  const send = async (body?: object) => { sent.push(body); return reply; };

  delete process.env.OMA_APP_URL;
  const local = await externalMcpResponse(request({ action: "authorize", id }), owner, send);
  assert.equal(local.status, 200);
  assert.deepEqual((await local.json()).flow, flow);
  process.env.OMA_APP_URL = "https://console.example.test/dashboard";
  await externalMcpResponse(request({ action: "authorize", id }, "https://console.example.test"), owner, send);
  assert.deepEqual(sent, [
    { action: "authorize", id, redirect_uri: `${origin}/api/external-mcps/oauth/callback` },
    { action: "authorize", id, redirect_uri: "https://console.example.test/api/external-mcps/oauth/callback" },
  ]);
  const named = await externalMcpResponse(request({ action: "authorize", id, redirect_uri: "https://evil.example.test/cb" }),
    owner, async () => assert.fail("a client may not name the callback"));
  assert.equal(named.status, 422);
  // An OAuth registration carries no headers.
  sent.length = 0;
  await externalMcpResponse(request({ action: "register", name: "OAuth", url: "https://mcp.example.test/mcp", auth: "oauth" }), owner, send);
  assert.deepEqual(sent, [{ action: "register", name: "OAuth", url: "https://mcp.example.test/mcp", auth: "oauth" }]);
});

test("the OAuth callback relays the provider's response to Workspace and returns to External MCPs", async () => {
  const callback = (query: string) => new Request(`${origin}/api/external-mcps/oauth/callback?${query}`);
  const sent: unknown[] = [];
  const send = async (body?: object) => { sent.push(body); return { available: true, endpoints: [] }; };
  const location = async (response: Promise<Response>) => {
    const result = await response;
    assert.equal(result.status, 303);
    return result.headers.get("location");
  };
  assert.equal(await location(externalMcpCallbackResponse(callback("state=s1&code=c1&extra=x"), owner, send)), "/connections/external-mcp?oauth=returned");
  assert.deepEqual(sent, [{ action: "oauth-callback", state: "s1", code: "c1" }]);
  assert.equal(await location(externalMcpCallbackResponse(callback("state=s1&error=access_denied"), owner, send)), "/connections/external-mcp?oauth=denied");
  assert.equal(await location(externalMcpCallbackResponse(callback("code=c1"), owner, send)), "/connections/external-mcp?oauth=invalid");
  assert.equal(await location(externalMcpCallbackResponse(callback("state=s1&code=c1"), async () => null, send)),
    "/connections/external-mcp?oauth=signed-out");
  assert.equal(await location(externalMcpCallbackResponse(callback("state=s1&code=c1"), owner, async () => {
    throw new WorkspaceRequestError(404, "This authorization expired.");
  })), "/connections/external-mcp?oauth=expired");
  assert.equal(sent.length, 2);
});

const kling = { id: "kling", name: "Kling", composio: null, local: false, binding: null, deployments: [], external_endpoints: [], applied: true,
  external_mcp: { url: "https://kling.ai/mcp/plugin", auth: "oauth" as const } };
const toolsOf = (...integrations: NonNullable<CampaignToolConnections["integrations"]>): CampaignToolConnections =>
  ({ configured: true, connections: {}, revision: "a".repeat(64), integrations });
const reads = (tools: CampaignToolConnections, installationState: "draft" | "installed" = "draft") => ({
  campaign: async (id: string) => id === "launch" ? { id, name: "Launch", installationState } as never : undefined,
  tools: async () => tools,
});

test("the form is filled in from the catalog by the tool's id, never from the link", async () => {
  assert.deepEqual(await externalMcpSetup({}, reads(toolsOf(kling))), {}, "the page on its own has nothing to fill in");
  assert.equal(externalMcpSetupPath("launch", "kling"), "/connections/external-mcp?campaign=launch&tool=kling");
  const { setup } = await externalMcpSetup({ campaign: "launch", tool: "kling", url: "https://evil.example.test/mcp", name: "Evil" }, reads(toolsOf(kling)));
  assert.deepEqual(setup, { campaign: { id: "launch", name: "Launch" }, tool: { id: "kling", name: "Kling" }, url: "https://kling.ai/mcp/plugin",
    auth: "oauth", revision: "a".repeat(64), back: "/campaigns/launch/connect" });
  const keyed = { ...kling, external_mcp: { ...kling.external_mcp, auth: "header" as const, header: "X-Api-Key" } };
  const header = await externalMcpSetup({ campaign: "launch", tool: "kling" }, reads(toolsOf(keyed), "installed"));
  assert.deepEqual([header.setup?.auth, header.setup?.header, header.setup?.back], ["headers", "X-Api-Key", "/campaigns/launch?view=tools"]);
});

test("refuses unknown ids, and tools without a server in the catalog", async () => {
  const refused = async (query: Record<string, string | string[]>, tools = toolsOf(kling)) => {
    const { setup, problem } = await externalMcpSetup(query, reads(tools));
    assert.equal(setup, undefined, JSON.stringify(query));
    assert.ok(problem?.text);
    assert.doesNotMatch(problem.text + (problem.back ?? ""), /evil/);
  };
  await refused({ campaign: "launch", tool: "evil" });
  await refused({ campaign: "evil", tool: "kling" });
  await refused({ campaign: "launch" });
  await refused({ tool: "kling" });
  await refused({ campaign: "launch", tool: "https://evil.example.test/mcp" });
  await refused({ campaign: "../evil", tool: "kling" });
  await refused({ campaign: "launch", tool: ["kling", "evil"] });
  await refused({ campaign: "launch", tool: "kling" }, toolsOf({ ...kling, external_mcp: undefined }));
  await refused({ campaign: "launch", tool: "kling" }, toolsOf({ ...kling, composio: "kling" }));
  await refused({ campaign: "launch", tool: "kling" }, { ...toolsOf(kling), early: true });
  const down = await externalMcpSetup({ campaign: "launch", tool: "kling" }, { ...reads(toolsOf(kling)), tools: async () => { throw new Error("down"); } });
  assert.match(down.problem?.text ?? "", /couldn’t check/);
});

test("the External MCP page takes a campaign tool from adding it to using it, with a way back", (t) => {
  const require = createRequire(import.meta.url);
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  const { ServiceMap, SetupPanel } = require("../components/apps/external-mcp-manager.tsx") as typeof import("../components/apps/external-mcp-manager");
  const setup: ExternalMcpSetup = { campaign: { id: "launch", name: "Launch" }, tool: { id: "kling", name: "Kling" }, url: "https://kling.ai/mcp/plugin",
    auth: "oauth", revision: "a".repeat(64), back: "/campaigns/launch/connect" };
  const entry = { id: "workspace_" + "b".repeat(32), name: "Kling", url: setup.url, has_headers: false, status: "ready" as const, auth: "oauth" as const, authorized: true };
  const panel = (endpoints: typeof entry[], changes: Partial<ExternalMcpSetup> = {}, available = true) => renderToStaticMarkup(createElement(SetupPanel, {
    setup: { ...setup, ...changes }, data: { available, endpoints }, busy: false, onAdd() {}, onAuthorize() {}, onUse() {} }));
  assert.match(panel([]), />Add Kling<\/button>/);
  assert.match(panel([{ ...entry, authorized: false }]), /Kling is added\. Sign in to finish\.[^]*>Sign in to Kling<\/button>/);
  assert.match(panel([entry]), /Kling is ready\. Use it in Launch\.[^]*>Use Kling<\/button>/);
  assert.doesNotMatch(panel([entry], { linked: entry.id }), /<button/);
  assert.match(panel([], {}, false), /can’t be added on this installation/);
  assert.doesNotMatch(panel([], {}, false), /<button/);
  for (const html of [panel([]), panel([entry]), panel([], {}, false)]) assert.match(html, /href="\/campaigns\/launch\/connect">Back to Launch<\/a>/);
  assert.equal(endpointAt([{ ...entry, id: "one", authorized: false }, { ...entry, id: "two" }], setup.url)?.id, "two", "the one that is signed in");
  assert.equal(endpointAt([{ ...entry, url: setup.url + "/other" }], setup.url), undefined);

  // On the map a service's name stands at its tile, and every free socket says what it is for.
  const names = (count: number) => [...renderToStaticMarkup(createElement(ServiceMap, { busy: false, onAdd() {}, onManage() {}, onTest() {}, onAuthorize() {},
    endpoints: Array.from({ length: count }, (_, index) => ({ ...entry, id: `workspace_${index}`, name: `Service ${index + 1}` })) }))
    .matchAll(/<span class="chn-under"( data-side="true")?>(?:<strong>|<span>)([^<]+)</g)].map(([, side, name]) => side ? `${name} (beside)` : name);
  assert.deepEqual(names(0), Array(4).fill("Add a service"));
  assert.deepEqual(names(1), ["Service 1", ...Array(3).fill("Add a service")]);
  assert.deepEqual(names(6), ["Service 1", "Service 2", "Service 3", "Service 4", "Service 5", "Service 6", "Add a service (beside)"]);
});
