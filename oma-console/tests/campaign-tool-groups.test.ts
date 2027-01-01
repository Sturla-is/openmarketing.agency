/**
 * Alternatives for one job, such as video generation: what holds back the start, how each screen shows them, and that
 * the MCP widget's own copy of the rule agrees with the shared one.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createContext, runInContext } from "node:vm";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { CampaignConnect } from "../components/campaigns/campaign-connect";
import { ToolsChip } from "../components/campaigns/campaign-tool-sync";
import {
  campaignNeeds, connectBeforeStart, missingNeeds, needLabel, needsConnectStep, planConnections, toolConnected, toolStep, toolSyncNotice, unconnectedTools,
} from "../lib/campaigns/campaign-tools-view";
import { startNeeds, toolGroups, ungroupedTools } from "../lib/campaigns/tool-groups";
import { readCampaignToolConnections, saveCampaignConfiguration, type CampaignToolConnections, type ToolIntegration } from "../lib/server/agent/agent-workspace";
import { widgetSource } from "../lib/server/mcp/apps";

const base = {
  local: false, binding: null, explicit: false, effective_source: null, deployments: [], local_status: "unsupported",
  external_endpoints: [], applied: true,
};
const github: ToolIntegration = { ...base, id: "github", name: "GitHub", composio: "github" };
const fal: ToolIntegration = { ...base, id: "fal-ai", name: "fal.ai", composio: "fal_ai", composio_instant: true, group: "video" };
const higgsfield: ToolIntegration = { ...base, id: "higgsfield", name: "Higgsfield", composio: "higgsfield", group: "video" };
const kling: ToolIntegration = { ...base, id: "kling", name: "Kling", composio: null, group: "video",
  external_mcp: { url: "https://kling.ai/mcp/plugin", auth: "oauth" } };
const video = { id: "video", name: "Video generation", needed: "one" as const, integrations: ["fal-ai", "higgsfield", "kling"] };
const composio = { source: "composio" as const };
const status = (integrations: ToolIntegration[], groups: CampaignToolConnections["groups"] | null = [video]): CampaignToolConnections =>
  ({ configured: true, connections: { github: true }, revision: "a".repeat(64), integrations, ...(groups && { groups }) });
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);
const connectedGithub = { ...github, binding: composio };

test("a needed group holds back the start as one thing, until one of its tools is connected", () => {
  const none = status([github, fal, higgsfield, kling]);
  assert.deepEqual(ids(unconnectedTools(none)), ["github", "fal-ai", "higgsfield", "kling"]);
  assert.deepEqual(missingNeeds(none).map(needLabel), ["GitHub", "Video generation: connect one"]);
  assert.equal(campaignNeeds(none).length, 2);
  assert.equal(connectBeforeStart(missingNeeds(none)), "Connect GitHub before starting, or remove it from the campaign’s tools. "
    + "Video generation: connect one before starting (fal.ai, Higgsfield or Kling).");
  assert.deepEqual(planConnections(missingNeeds(none)), { unconnected: ["github", "fal-ai", "higgsfield", "kling"],
    chooseOne: [{ name: "Video generation", tools: ["fal-ai", "higgsfield", "kling"] }] });

  const one = status([connectedGithub, { ...fal, binding: composio }, higgsfield, kling]);
  assert.deepEqual(unconnectedTools(one), []);
  assert.deepEqual(campaignNeeds(one).map(({ name, connected }) => [name, connected]), [["GitHub", true], ["Video generation", true]]);
  // A tool chosen earlier that stopped working doesn't hold it back either, while another one works.
  assert.deepEqual(unconnectedTools(status([{ ...fal, binding: composio }, { ...higgsfield, binding: composio }])), []);
});

test("an optional group never holds back the start, nor counts", () => {
  const optional = status([connectedGithub, fal, kling], [{ ...video, needed: "none" }]);
  assert.deepEqual(unconnectedTools(optional), []);
  assert.deepEqual(campaignNeeds(optional).map(({ name }) => name), ["GitHub"]);
  assert.equal(needsConnectStep({ started: false, later: false, unconnected: missingNeeds(optional).length }), false);
});

test("without groups, or with one that isn't described, every tool is needed on its own", () => {
  for (const old of [status([github, fal, kling], null), status([github, fal, kling], []), status([github, fal, kling], [{ ...video, id: "other", integrations: [] }])]) {
    assert.deepEqual(ids(unconnectedTools(old)), ["github", "fal-ai", "kling"]);
    assert.deepEqual(missingNeeds(old).map(needLabel), ["GitHub", "fal.ai", "Kling"]);
    assert.deepEqual(ids(ungroupedTools(old)), ["github", "fal-ai", "kling"]);
    assert.deepEqual(toolGroups(old), []);
  }
  assert.equal(connectBeforeStart([{ id: "a", name: "A" }, { id: "b", name: "B" }]), "Connect A and B before starting, or remove them from the campaign’s tools.");
});

test("Home asks for a group once, by the tools that hold back the start", () => {
  const rows = status([connectedGithub, fal, higgsfield, kling]);
  assert.deepEqual(startNeeds(rows, new Set(ids(unconnectedTools(rows)))).map(({ name, connected }) => [name, connected]),
    [["GitHub", true], ["Video generation", false]]);
});

const noop = () => {};
const router = { back: noop, forward: noop, refresh: noop, push: noop, replace: noop, prefetch: noop, bfcacheId: "test" };
function connect(initial: CampaignToolConnections) {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, createElement(CampaignConnect, {
    campaign: { id: "launch", name: "Launch", revision: "a".repeat(64), installed: false, running: false }, initial,
    save: async () => ({ staged: true }), signIn: async () => ({}), remove: async () => ({ staged: true }), startRun: async () => ({}),
    updateAppLogin: async () => ({ done: true }),
  })));
}

test("the connect step gives each group its own section and counts it once", () => {
  const html = connect(status([connectedGithub, fal, higgsfield, kling]));
  const [needed, group] = html.split('<section class="cnx-group"').slice(1);
  assert.match(needed, /Needed to start<\/h2>/);
  assert.match(needed, /GitHub/);
  assert.doesNotMatch(needed, /Kling|fal\.ai/);
  assert.match(group, /<h2 id="cnx-group-video">Video generation<\/h2><p id="cnx-line-video" class="cnx-group-line">Connect one or more\. You can skip the rest\.<\/p>/);
  assert.equal(group.match(/<article class="cnx-card"/g)?.length, 3);
  // Instant: no account, the wallet pays, and nothing happens until the owner presses the button.
  assert.match(group, /fal\.ai runs on Composio Instant: no account needed, each call is paid from your Composio wallet\.[^]*Paid from your Composio wallet\.[^]*>Use fal\.ai<\/button>/);
  assert.match(group, /href="\/connections\/external-mcp\?campaign=launch&amp;tool=kling">Connect Kling<\/a>/);
  assert.doesNotMatch(html, /kling\.ai\/mcp/, "the link names the tool, never its address");
  assert.match(html, /<span>1 of 2 connected<\/span>/);
  assert.equal(html.match(/class="cnx-pebble"/g)?.length, 2);
  assert.match(html, /cnx-start-idle/);

  const ready = connect(status([connectedGithub, { ...fal, binding: composio }, higgsfield, kling]));
  assert.match(ready, /<span>All set<\/span>/);
  assert.match(ready, />Start campaign/);
  assert.match(ready, />Connect Kling</, "the others stay on offer");

  const optional = connect(status([fal, kling], [{ ...video, needed: "none" }]));
  assert.match(optional, /class="cnx-group-line">Connect one or more for this campaign, or skip them\.<\/p>/);
  assert.doesNotMatch(optional, /Needed to start/);
  assert.match(optional, /<span>All set<\/span>/);
});

test("a provider's own server that is signed in already is used with one click", () => {
  const step = toolStep({ ...kling, external_match: "workspace_" + "b".repeat(32) }, status([kling]), "launch", "self");
  assert.deepEqual(step, { note: "Kling is already added to OMA. Use it for this campaign.", label: "Use Kling",
    binding: { source: "external-mcp", endpoint_id: "workspace_" + "b".repeat(32) } });
  // A tool Composio connects keeps Composio's way.
  assert.equal(toolStep({ ...higgsfield, external_mcp: kling.external_mcp }, status([higgsfield]), "launch", "connect").composio, true);
});

test("a tool that can't be connected here is skipped in a group, not removed", () => {
  const blocked = { ...higgsfield, connectable: false };
  assert.match(toolStep(blocked, { ...status([blocked]), hostKeys: true }, "launch", "connect").note, /You can skip it\.$/);
  assert.match(toolStep(blocked, { ...status([blocked], []), hostKeys: true }, "launch", "connect").note, /Remove it to run this campaign without it\.$/);
});

test("the header chip and the sync notice leave skipped tools out and name the group", () => {
  const chip = (data: CampaignToolConnections) => renderToStaticMarkup(createElement(ToolsChip, { href: "#", tools: {
    status: { data, loading: false }, missing: missingNeeds(data), applying: false, refresh: noop, expectSignIn: noop, syncNow: noop } }));
  assert.match(chip(status([connectedGithub, fal, higgsfield, kling])), />1 tool not connected</);
  assert.match(chip(status([connectedGithub, fal, kling], [{ ...video, needed: "none" }])), />Tool connected</);
  assert.equal(chip(status([fal, kling], [{ ...video, needed: "none" }])), "", "nothing connected and nothing needed");
  const notice = (missing: string[], groups?: string[]) => toolSyncNotice({ started: true, waiting: true, connected: false, due: false, running: false,
    apply: { applying: false, syncs: 0 }, missing, groups })?.text;
  assert.equal(notice([], ["Video generation"]), "Video generation: connect one. Then the changes sync by themselves, or sync now.");
  assert.equal(notice(["GitHub"], []), notice(["GitHub"]));
});

/** Draws the Setup tab's connections of a campaign that hasn't started, without the server behind its buttons. */
function setupTab(t: TestContext) {
  const require = createRequire(import.meta.url);
  const paths = ["../app/actions/workspace.ts", "../components/campaigns/campaign-integration-row.tsx", "../components/campaigns/campaign-tools.tsx"].map((path) => require.resolve(path));
  const before = paths.map((path) => require.cache[path]);
  const actions = new Module(paths[0]);
  actions.exports = {};
  actions.loaded = true;
  require.cache[paths[0]] = actions;
  delete require.cache[paths[1]];
  delete require.cache[paths[2]];
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => {
    paths.forEach((path, index) => { if (before[index]) require.cache[path] = before[index]; else delete require.cache[path]; });
    if (css) require.extensions[".css"] = css; else delete require.extensions[".css"];
  });
  const { CampaignIntegrations } = require(paths[2]) as typeof import("../components/campaigns/campaign-tools");
  return (data: CampaignToolConnections) => renderToStaticMarkup(createElement(CampaignIntegrations, {
    campaign: { id: "launch", installationState: "draft" } as never, status: { data, loading: false }, disabled: false, refresh: noop }));
}

test("the Setup tab shows a group's tools together, and an unconnected one isn't a problem", (t) => {
  const render = setupTab(t);
  const html = render(status([github, { ...fal, binding: composio }, higgsfield, { ...kling, external_match: "workspace_" + "b".repeat(32) }]));
  assert.match(html, /This campaign uses GitHub and fal\.ai\./, "not the ones the owner skipped");
  const [alone, group] = html.split('<div class="set-group"');
  assert.match(alone, /<li class="set-tool" data-state="missing">[^]*GitHub/);
  assert.match(group, /role="group" aria-labelledby="set-group-video"><h3 id="set-group-video" class="set-overline">Video generation<\/h3><p class="set-fine">You can connect more, or skip the rest\.<\/p>/);
  assert.deepEqual([...group.matchAll(/<li class="set-tool" data-state="(\w+)">/g)].map(([, state]) => state), ["connected", "optional", "optional"]);
  assert.doesNotMatch(group, /data-state="missing"/);
  assert.match(group, />Use Kling<\/button>/);
  assert.match(render(status([fal, kling])), /Connect one or more\. You can skip the rest\./);
});

test("a lone optional tool is a row among the others, and says that it can be skipped", (t) => {
  const render = setupTab(t);
  const own = { id: "oma-visits-umami", name: "Umami", needed: "none" as const, integrations: ["umami"] };
  const app = { instance_id: "host", app_id: "umami", deployment_id: "one", state: "running", url: "http://umami.localhost:3000" };
  const umami: ToolIntegration = { ...base, id: "umami", name: "Umami", composio: null, local: true, local_status: "missing" };
  const names = (html: string) => [...html.matchAll(/<span class="set-name"><strong>([^<]+)<\/strong>/g)].map(([, name]) => name);

  const waiting = render(status([connectedGithub, umami, fal], [own, { ...video, integrations: ["fal-ai"] }]));
  assert.deepEqual(names(waiting), ["GitHub", "Umami", "fal.ai"]);
  assert.equal(waiting.split('class="set-group"').length, 2, "a group with a name of its own keeps its heading");
  assert.match(waiting, /data-state="optional"[^]*We set up Umami on your own server\. You can skip it\./);
  assert.match(waiting, /This campaign uses GitHub\./);

  const { deployment_id, instance_id, app_id } = app;
  const connected = render(status([connectedGithub, { ...umami, local_status: "connected", deployments: [app],
    binding: { source: "oma-managed", instance_id, app_id, deployment_id } }], [own]));
  assert.doesNotMatch(connected, /set-group|set-overline|skip it/);
  assert.match(connected, /<strong>Umami<\/strong>[^]*Connected<\/span>[^]*Runs on your server · umami\.localhost:3000/);
  assert.match(connected, /This campaign uses GitHub and Umami\./);
});

test("every tool's row ends with its menu, and what Composio is stays folded", (t) => {
  const render = setupTab(t);
  const html = render(status([connectedGithub, higgsfield], []));
  assert.match(html, /data-state="connected">[^]*aria-label="More for GitHub"/);
  assert.match(html, /data-state="missing">[^]*>Connect<\/button>[^]*aria-label="More for Higgsfield"/, "one that isn't connected has one too");
  assert.doesNotMatch(html, /aria-label="Remove|shared router/);
  assert.match(html, /aria-expanded="false"[^>]*>How this works<\/button>/);
  assert.doesNotMatch(html, /Composio is the service/);
  assert.doesNotMatch(render(status([kling], [])), /How this works/, "nothing here runs through Composio");
  // A tool the desktop app can't connect has one thing to do, so its button stays in view.
  assert.match(render(status([{ ...github, hosted_only: true }], [])), /aria-label="Remove GitHub from this campaign">Remove<\/button>/);
});

/** Runs the widget with just enough of its runtime, and reads back what it drew. */
type Node = { tag: string; props: Record<string, unknown>; children: Node[]; addEventListener: () => void };
function drawWidget(data: CampaignToolConnections): Node[] {
  let draw: (view: unknown) => Node = () => { throw new Error("The widget didn't start."); };
  const flat = (children: unknown): Node[] => [children].flat(Infinity).filter((child): child is Node => Boolean(child) && typeof child === "object");
  const h = (tag: string, props: Record<string, unknown>, children?: unknown): Node => ({ tag, props: props ?? {}, children: flat(children), addEventListener() {} });
  const view = { input: { id: "launch" }, data };
  const OMA = {
    h, svg: h, view, render() {}, consoleLink: (path: string) => path, start: (_name: string, run: typeof draw) => { draw = run; },
    str: (value: unknown) => typeof value === "string" ? value : "", list: (value: unknown) => Array.isArray(value) ? value : [],
    isObject: (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value),
  };
  runInContext(widgetSource("tool-connections").script, createContext({ window: { OMA }, URL, Intl }));
  const all = (node: Node): Node[] => [node, ...node.children.flatMap(all)];
  return all(draw(view));
}

test("the MCP widget decides what holds back the start as the shared function does", () => {
  const options: ToolIntegration[][] = [
    [github, connectedGithub],
    [fal, { ...fal, binding: composio }, { ...fal, group: undefined }],
    [higgsfield, { ...higgsfield, binding: composio }, { ...higgsfield, explicit: true }, { ...higgsfield, group: "unknown" }],
    [kling, { ...kling, binding: { source: "external-mcp", endpoint_id: "e1" }, external_endpoints: [{ id: "e1", name: "Kling" }] },
      { ...kling, binding: { source: "external-mcp", endpoint_id: "gone" } }],
  ];
  const mixes = options.reduce<ToolIntegration[][]>((rows, choices) => rows.flatMap((row) => choices.map((choice) => [...row, choice])), [[]]);
  const groupings = [undefined, [], [video], [{ ...video, needed: "none" as const }], [{ ...video, integrations: [] }],
    [video, { id: "also", name: "Also", needed: "one" as const, integrations: ["github", "fal-ai"] }]];
  let checked = 0;
  for (const rows of mixes) for (const groups of groupings) {
    const data = status(rows, groups ?? null);
    const nodes = drawWidget(data);
    const drawnGroups = nodes.filter(({ props }) => props["data-group"]);
    const tools = (node: Node): string[] => [...(node.props["data-tool"] ? [String(node.props["data-tool"])] : []), ...node.children.flatMap(tools)];
    assert.deepEqual(drawnGroups.map((node) => [node.props["data-group"], tools(node)]), toolGroups(data).map(({ id, rows: members }) => [id, ids(members)]));
    const states = new Map(nodes.filter(({ props }) => props["data-tool"]).map(({ props }) => [props["data-tool"], props["data-state"]]));
    const grouped = drawnGroups.flatMap(tools);
    const held = [
      ...rows.filter(({ id }) => !grouped.includes(id) && states.get(id) !== "connected").map(({ id }) => id),
      ...drawnGroups.filter(({ props }) => props["data-waits"]).flatMap(tools),
    ];
    assert.deepEqual(held.sort(), ids(unconnectedTools(data)).sort());
    for (const row of rows) assert.equal(states.get(row.id) === "connected", toolConnected(row, data), row.id);
    checked += 1;
  }
  assert.equal(checked, 2 * 3 * 4 * 3 * 6);
});

/** A Workspace over HTTP with the protected External MCP registry beside it. */
async function workspace(t: TestContext, answers: { tools: unknown; registry?: unknown }, proof = true) {
  const directory = mkdtempSync(join(tmpdir(), "oma-groups-"));
  const key = "c".repeat(64);
  writeFileSync(join(directory, "admin.key"), key, { mode: 0o400 });
  const calls: string[] = [];
  const server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url}`);
    const reply = (value: unknown, code = 200) => response.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (request.url === "/workspace/external-mcps") {
      return request.headers["x-oma-external-mcp-admin"] === key && answers.registry ? reply(answers.registry) : reply({ message: "Not found" }, 404);
    }
    if (request.url?.endsWith("/tool-connections")) return reply(answers.tools);
    if (request.url === "/workspace") {
      return reply({ brands: [], playbooks: [], agents: [], skipped: 0, campaigns: [{ id: "demo", name: "Demo", description: "", playbookId: "", version: "",
        orchestrator: "", agentIds: [], goals: [], plans: [], board: "", configuration }] });
    }
    return reply(request.url?.endsWith("/lifecycle") ? { id: "demo", state: "resumed", revision: configuration.revision } : configuration);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const values = { OMA_WORKSPACE_URL: `http://127.0.0.1:${address.port}`, OMA_WORKSPACE_API_KEY: "d".repeat(64),
    OMA_EXTERNAL_MCP_ADMIN_KEY_FILE: proof ? join(directory, "admin.key") : undefined };
  const previous = Object.keys(values).map((name) => [name, process.env[name]] as const);
  const set = (name: string, value?: string) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  for (const [name, value] of Object.entries(values)) set(name, value);
  t.after(async () => {
    for (const [name, value] of previous) set(name, value);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(directory, { recursive: true, force: true });
  });
  return calls;
}
const configuration = { revision: "a".repeat(64), provider: "", modelId: "", baseUrl: "", hasModelKey: false };
const model = { ...configuration, modelKey: "" };

test("reads groups and the provider's server, and leaves out what it can't read", async (t) => {
  const answers = { tools: {} as unknown };
  const calls = await workspace(t, answers);
  answers.tools = status([github, fal, higgsfield, kling]);
  const read = await readCampaignToolConnections("demo");
  assert.deepEqual(read.groups, [video]);
  assert.equal(read.integrations?.[1].group, "video");
  assert.deepEqual(read.integrations?.[3].external_mcp, kling.external_mcp);

  answers.tools = { configured: true, connections: {}, integrations: [{ ...github }] };
  const old = await readCampaignToolConnections("demo");
  assert.equal(old.groups, undefined);
  assert.equal(old.integrations?.[0].external_mcp, undefined);

  // A group this Console can't read asks for more, never for less.
  answers.tools = { ...status([fal, kling]), groups: [{ ...video, needed: "two" }] };
  assert.equal(missingNeeds(await readCampaignToolConnections("demo")).length, 2);
  for (const url of ["http://kling.ai/mcp", "https://user:pw@kling.ai/mcp", "javascript:alert(1)", "https://kling.ai:8443/mcp"]) {
    answers.tools = status([{ ...kling, external_mcp: { url, auth: "oauth" } }]);
    assert.equal((await readCampaignToolConnections("demo")).integrations?.[0].external_mcp, undefined, url);
  }
  assert.ok(!calls.includes("GET /workspace/external-mcps"), "no registered server, so the registry isn't asked");
});

test("finds the provider's server among the registered ones only when it is signed in, by its exact address", async (t) => {
  const id = "workspace_" + "b".repeat(32);
  const entry = { id, name: "Kling", url: "https://kling.ai/mcp/plugin", has_headers: false, status: "ready", auth: "oauth", authorized: true };
  const answers = { tools: status([{ ...kling, external_endpoints: [{ id, name: "Kling" }] }]), registry: { available: true, endpoints: [entry] } as unknown };
  await workspace(t, answers);
  const match = async () => (await readCampaignToolConnections("demo")).integrations?.[0].external_match;
  assert.equal(await match(), id);
  answers.registry = { available: true, endpoints: [{ ...entry, authorized: false }] };
  assert.equal(await match(), undefined, "it still needs a sign-in");
  answers.registry = { available: true, endpoints: [{ ...entry, url: "https://kling.ai.example.test/mcp/plugin" }] };
  assert.equal(await match(), undefined);
  // Without the admin proof there is no registry to ask, and the tool still shows.
  delete process.env.OMA_EXTERNAL_MCP_ADMIN_KEY_FILE;
  answers.registry = { available: true, endpoints: [entry] };
  assert.equal(await match(), undefined);
});

test("the start waits for one tool of a group, and not for the others", async (t) => {
  const answers = { tools: status([fal, higgsfield, kling]) };
  await workspace(t, answers);
  assert.equal((await saveCampaignConfiguration("demo", model, true)).error, "Video generation: connect one before starting (fal.ai, Higgsfield or Kling).");
  // Higgsfield was chosen but isn't signed in; fal.ai works, so the campaign starts.
  answers.tools = status([{ ...fal, binding: composio }, { ...higgsfield, binding: composio }, kling]);
  const started = await saveCampaignConfiguration("demo", model, true);
  assert.equal(started.error, undefined);
  assert.equal(started.deployed, true);
  answers.tools = status([fal, kling], [{ ...video, needed: "none" }]);
  assert.equal((await saveCampaignConfiguration("demo", model, true)).deployed, true);
});
