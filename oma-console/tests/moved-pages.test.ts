import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { NextRequest } from "next/server";

import { movedPage } from "../lib/settings/moved-pages";
import { sections, tabOf } from "../lib/settings/settings-sections";

// The sign-in proxy reaches `server-only` modules, which load only on the server under Next.js.
const require = createRequire(import.meta.url);
const serverOnly = new Module(require.resolve("server-only"));
serverOnly.exports = {};
serverOnly.loaded = true;
require.cache[require.resolve("server-only")] = serverOnly;

const origin = "http://localhost:3000";
const tabs = Object.values(sections).flatMap((section) => section.tabs.map((tab) => ({ ...tab })));
const moves = {
  "/connections": "messaging", "/channels": "messaging", "/settings/channels": "messaging", "/external-mcps": "external-mcp", "/apps": "apps",
  "/settings/mcp": "clients", "/api-keys": "clients", "/server": "hosting", "/settings/hosting": "hosting", "/settings/console": "hosting",
  "/settings/updates": "updates", "/settings/backups": "updates", "/incidents": "incidents", "/settings": "agents",
};

test("every tab has a page at its address, under its section's", () => {
  for (const [id, { tabs }] of Object.entries(sections)) for (const { href, id: tab } of tabs) {
    assert.ok(href.startsWith(`/${id}/`), href);
    assert.ok(["(workspace)", "(anytime)"].some((group) => existsSync(join(import.meta.dirname, "../app/(console)", group, href, "page.tsx"))), href);
    assert.equal(tabOf(href), tab);
    assert.equal(movedPage(href), undefined, "a tab's own address leads nowhere else");
  }
});

test("each earlier address leads to its tab with its query, signed in or not", async () => {
  const { proxy } = await import("../proxy");
  for (const [from, id] of Object.entries(moves)) {
    const { href } = tabs.find((tab) => tab.id === id)!;
    const response = await proxy(new NextRequest(`${origin}${from}?app=ghost&chat=abc`));
    assert.equal(response.status, 307, from);
    assert.equal(response.headers.get("location"), `${origin}${href}?app=ghost&chat=abc${from === "/api-keys" ? "#api-keys" : ""}`);
  }
  assert.equal(movedPage("/settings/passwords"), "/approvals");
  for (const other of ["/appsx", "/api/apps", "/settings/privacy", "/constructor"]) assert.equal(movedPage(other), undefined, other);
});

test("no link in the Console goes to an earlier address", () => {
  const root = join(import.meta.dirname, "..");
  const old = new RegExp(`(?:href=|href: |return |consoleLink\\(|redirect\\(|[Pp]ath = (?:\\([^)]*\\) => )?)["'\`](?:${Object.keys(moves).join("|")})["'\`?#$]`);
  const linking = ["app", "components", "lib"].flatMap((directory) => readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
    .filter((name) => /\.tsx?$/.test(name)).map((name) => join(directory, name))).filter((name) => old.test(readFileSync(join(root, name), "utf8")));
  assert.deepEqual(linking, []);
});
