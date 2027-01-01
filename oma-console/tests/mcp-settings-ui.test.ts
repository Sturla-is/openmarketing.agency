/** Connections → AI clients & keys: the tab, the sidebar's sections and the page's first render. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AiClientSettings, ApiKeys } from "../components/settings/mcp-key-settings";
import { SettingsNavigation } from "../components/settings/settings-navigation";
import { shownTabs } from "../lib/settings/settings-sections";
import { railGroups } from "../lib/shared/console-rail";

test("AI clients & keys is a tab of Connections, and marked current on its page", () => {
  const html = renderToStaticMarkup(createElement(SettingsNavigation, { current: "clients" }));
  assert.match(html, /<a class="stg-tab" aria-current="page" href="\/connections\/ai-clients">AI clients &amp; keys<\/a>/);
  assert.match(html, /Connections<\/h1>/);
  assert.doesNotMatch(html, /href="\/server\/hosting"/);
});

test("the sidebar lists Connections, Server and Settings under Set up", () => {
  assert.deepEqual(railGroups.find(({ title }) => title === "Set up")?.items.map(({ label, href }) => [label, href]),
    [["Connections", "/connections/messaging"], ["Server", "/server/hosting"], ["Settings", "/settings/agents"]]);
});

test("every tab is in one section, and the desktop app shows none that needs a server", () => {
  const labels = (desktop: boolean) => (["connections", "server", "settings"] as const).map((id) => shownTabs(id, desktop).map(({ label }) => label));
  assert.deepEqual(labels(false), [["Messaging", "External MCP", "Apps", "AI clients & keys"], ["Hosting", "Updates & backups", "Incidents"], ["Agents", "Privacy"]]);
  assert.deepEqual(labels(true), [["Messaging", "External MCP", "AI clients & keys"], [], ["Agents", "Privacy"]]);
});

test("while the MCP server is off no key can be made, and the ones there can still be revoked", () => {
  const key = { id: "k1", name: "Laptop", scopes: ["oma:read" as const], createdAt: "2026-01-02T03:04:05.000Z", lastUsedAt: null, expiresAt: null };
  const keys = (enabled: boolean) => renderToStaticMarkup(createElement(ApiKeys, { change: () => {},
    load: { status: "ready", loadedAt: 0, enabled, endpoint: "https://oma.example.com/mcp", keys: [key], oauth: true, connections: [] } }));
  const controls = (html: string) => [...html.match(/<form[\s\S]*<\/form>/)![0].matchAll(/<(?:input|select|button)\b[^>]*>/g)].map(([tag]) => tag.includes(" disabled"));
  assert.deepEqual(controls(keys(false)), [true, true, true, true]);
  assert.match(keys(false), /Turn on the MCP server to create a key\./);
  assert.deepEqual(controls(keys(true)), [false, false, true, false], "only Create key waits, for a name");
  assert.doesNotMatch(keys(true), /Turn on the MCP server/);
  for (const enabled of [true, false]) assert.match(keys(enabled), /<button type="button" class="mcp-revoke">Revoke<\/button>/);
});

test("nothing can be created or connected before AI clients has loaded", () => {
  const html = renderToStaticMarkup(createElement(AiClientSettings));
  assert.match(html, /Loading AI clients/);
  assert.doesNotMatch(html, /<form|Create key/);
});
