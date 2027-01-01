/** Connections → AI clients & keys: the tab, the sidebar's sections and the page's first render. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AiClientSettings } from "../components/settings/mcp-key-settings";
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

test("nothing can be created or connected before AI clients has loaded", () => {
  const html = renderToStaticMarkup(createElement(AiClientSettings));
  assert.match(html, /Loading AI clients/);
  assert.doesNotMatch(html, /<form|Create key/);
});
