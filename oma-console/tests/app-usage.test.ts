/** Verifies which campaigns count as using one of OMA's apps, and how Connections → Apps says it while and after it is read. */

import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerenderToNodeStream } from "react-dom/static";

import { NeededApps, NeededTag, RemovalNote, UsedBy, WaitingFor } from "../components/apps/app-campaigns";
import type { LocalApp } from "../lib/apps/apps";
import type { AppUsage } from "../lib/apps/apps-view";
import { appPurpose } from "../lib/apps/own-apps";
import type { ToolIntegration } from "../lib/server/agent/agent-workspace";
import { campaignApps, readAppUsage } from "../lib/server/settings/app-usage";

const own = (id: string, set: Partial<ToolIntegration> = {}): ToolIntegration => ({
  id, name: id, composio: null, local: true, binding: null, explicit: false, effective_source: null, deployments: [], local_status: "missing",
  external_endpoints: [], applied: true, ...set,
});
const hosted = (app: string) => ({ source: "oma-managed" as const, instance_id: "host", app_id: app, deployment_id: `${app}-1` });
const tools = (integrations: ToolIntegration[], groups: { id: string; name: string; needed: "one" | "none"; integrations: string[] }[] = []) =>
  ({ configured: true, connections: { wordpress_com: true }, integrations, groups });

test("a campaign uses the apps its tools run on, and waits for those a tool still needs", () => {
  assert.deepEqual(campaignApps(tools([
    own("wordpress", { composio: "wordpress_com", binding: hosted("wordpress") }), own("umami", { binding: hosted("umami") }), own("listmonk"),
    own("gmail", { local: false, composio: "gmail" }),
  ])), { uses: ["wordpress", "umami"], waits: ["listmonk"] });
  const none = { uses: [], waits: [] };
  assert.deepEqual(campaignApps(tools([own("wordpress", { composio: "wordpress_com", binding: { source: "composio" } })])), none,
    "WordPress.com isn't OMA's own WordPress");
  assert.deepEqual(campaignApps(tools([own("ghost", { explicit: true })])), none, "the owner chose no connection");
  assert.deepEqual(campaignApps(tools([own("umami", { group: "visits" })], [{ id: "visits", name: "Visits", needed: "none", integrations: ["umami"] }])), none,
    "a campaign doesn't wait for a tool it can do without");
});

const app = (id: string, name: string): LocalApp =>
  ({ app_id: id, name, description: "Built with MySQL 8", version: "1", installable: true, settings: [], deployment: null });
const umami = app("umami", "Umami"), wordpress = app("wordpress", "WordPress"), ghost = app("ghost", "Ghost");
const campaign = (id: string, name: string) => ({ id, name });
const four = [campaign("lists", "Public Directory Listings"), campaign("seo", "SEO Blog Engine"), campaign("ph", "Product Hunt Launch"), campaign("me", "Founder Posts")];
const reddit = campaign("reddit", "Reddit Launch");
/** Reddit Launch hasn't connected Umami: it waits for it, but doesn't use it. */
const known: AppUsage = { apps: { umami: four, wordpress: [four[1]] }, waiting: { umami: [reddit], ghost: [reddit] }, unread: [] };
async function shown(node: ReactNode) {
  let html = "";
  for await (const part of (await prerenderToNodeStream(node)).prelude) html += String(part);
  return html.replaceAll("<!-- -->", "").replaceAll(/<!--\/?\$-->|<!--\/?&-->/g, "");
}
const words = (html: string) => html.replaceAll(/<[^>]+>/g, "");

test("the page shows before the campaigns are read, and then names them", async () => {
  const usage = Promise.resolve(known);
  assert.equal(words(renderToStaticMarkup(createElement(UsedBy, { app: wordpress, usage }))), "Checking who uses it…");
  assert.equal(await shown(createElement(UsedBy, { app: wordpress, usage })), "Used by SEO Blog Engine");
  assert.equal(await shown(createElement(UsedBy, { app: ghost, usage })), "Not used by a campaign yet");
  const many = await shown(createElement(UsedBy, { app: umami, usage }));
  const names = "Public Directory Listings, SEO Blog Engine, Product Hunt Launch and Founder Posts";
  assert.ok(many.startsWith("Used by <span"));
  assert.ok(many.includes(`data-names="${names}"`) && many.includes('tabindex="0"'), "their names on hover and on keyboard focus");
  assert.equal(words(many), `Used by 4 campaigns: ${names}`, "and for a screen reader");
});

test("what couldn't be read is never called unused", async () => {
  const some = Promise.resolve<AppUsage>({ apps: { wordpress: [four[1]] }, waiting: {}, unread: [four[0]] });
  assert.equal(await shown(createElement(UsedBy, { app: wordpress, usage: some })), "Used by SEO Blog Engine");
  for (const usage of [some, Promise.resolve(undefined)]) {
    assert.equal(await shown(createElement(UsedBy, { app: umami, usage })), "On your server");
    assert.equal(await shown(createElement(WaitingFor, { app: umami, usage })), "");
    assert.match(words(await shown(createElement(RemovalNote, { app: umami, usage }))), /^OMA couldn’t see which campaigns use Umami\. It looks again before/);
  }
});

test("campaigns that wait for an app are named on its card and in the banner", async () => {
  // WordPress was connected before it was taken off the server; Ghost never was.
  const usage = Promise.resolve<AppUsage>({ apps: { wordpress: [four[1]] }, waiting: { ghost: [four[1]] }, unread: [] });
  for (const one of [wordpress, ghost]) assert.equal(await shown(createElement(WaitingFor, { app: one, usage })), "For SEO Blog Engine");
  assert.equal(await shown(createElement(WaitingFor, { app: umami, usage })), "Not used yet");
  for (const one of [wordpress, ghost]) assert.equal(words(await shown(createElement(NeededTag, { app: one, usage }))), "Needed");
  assert.equal(await shown(createElement(NeededTag, { app: umami, usage })), "");
  const banner = (apps: LocalApp[]) => shown(createElement(NeededApps, { apps, usage, busy: false, onInstall: () => {} }));
  const html = words(await banner([ghost, umami, wordpress]));
  assert.equal(html, "SEO Blog Engine is waiting for two appsInstall Ghost and WordPress, one at a time. Then connect them in the campaign.Install Ghost");
  assert.equal(await banner([umami]), "");
});

test("before an app is removed, the confirmation names who uses it and leads to where it's disconnected", async () => {
  const note = (one: LocalApp) => shown(createElement(RemovalNote, { app: one, usage: Promise.resolve(known) }));
  const single = await note(wordpress);
  assert.equal(words(single), "SEO Blog Engine uses WordPress. Disconnect it there, or switch to another app, before you remove it.");
  assert.match(single, /<a href="\/campaigns\/seo\?view=tools">SEO Blog Engine<\/a>/);
  const several = await note(umami);
  assert.equal(words(several), "Public Directory Listings, SEO Blog Engine, Product Hunt Launch and Founder Posts use Umami. "
    + "Disconnect it in each of them, or switch to another app, before you remove it.");
  for (const { id, name } of four) assert.ok(several.includes(`<a href="/campaigns/${id}?view=tools">${name}</a>`), name);
  assert.ok(!several.includes("Reddit Launch"), "there is nothing to disconnect in a campaign that only waits for it");
  assert.equal(await note(ghost), "", "nothing to say when no campaign uses it");
});

test("every campaign is read at once, and one that fails is told apart", async (t) => {
  let open = 0, most = 0;
  const server = createServer(async (request, response) => {
    const json = (value: unknown, status = 200) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (request.url === "/workspace") {
      return json({ brands: [], playbooks: [], agents: [], skipped: 0, campaigns: ["seo", "lists", "broken", "old"].map((id) => ({ id, name: id.toUpperCase(),
        description: "", playbookId: "p", version: "1", orchestrator: "lead", agentIds: [], goals: [], plans: [], board: "" })) });
    }
    most = Math.max(most, ++open);
    await new Promise((done) => setTimeout(done, 60));
    open--;
    const id = request.url?.split("/")[3];
    if (id === "broken") return json({ message: "Composio didn't answer." }, 503);
    return json({ configured: false, connections: {}, ...(id !== "old" && { integrations: [own("umami", { binding: hosted("umami") }),
      own("wordpress", id === "seo" ? { binding: hosted("wordpress") } : {})] }) });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  t.after(() => { server.close(); delete process.env.OMA_WORKSPACE_URL; delete process.env.OMA_WORKSPACE_API_KEY; });
  process.env.OMA_WORKSPACE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.OMA_WORKSPACE_API_KEY = "a".repeat(64);
  const seo = { id: "seo", name: "SEO" }, lists = { id: "lists", name: "LISTS" };
  assert.deepEqual(await readAppUsage(), { apps: { umami: [seo, lists], wordpress: [seo] }, waiting: { wordpress: [lists] },
    unread: [{ id: "broken", name: "BROKEN" }, { id: "old", name: "OLD" }] });
  assert.equal(most, 4, "side by side");
  server.close();
  server.closeAllConnections();
  assert.equal(await readAppUsage(), undefined, "an agent that doesn't answer doesn't fail the page");
});

const catalog = join(process.cwd(), "..", "oma-cli", "catalog", "apps");
test("every app of the catalog says what it does for the owner, not what it's built with", { skip: !existsSync(catalog) && "oma-cli isn't checked out" }, () => {
  const ids = readdirSync(catalog, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  assert.ok(ids.includes("wordpress"));
  for (const id of ids) assert.doesNotMatch(appPurpose(app(id, id)), /MySQL/, `${id} needs its line in lib/apps/own-apps.ts`);
  assert.equal(appPurpose(app("new-app", "New")), "Built with MySQL 8", "the catalog's own text, for one this Console doesn't know");
});
