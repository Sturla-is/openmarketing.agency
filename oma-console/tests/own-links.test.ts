/** A bare link to one of OMA's own pages says what it opens, and a link to any other site keeps saying where it goes. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { MarkdownContent } from "../components/documents/workspace-document";
import {
  approvalPath, approvalsPath, blockedTaskPath, boardApprovalPath, campaignPath, campaignToolsPath, chatPath, draftEditorPath, historyPath, previewPath,
} from "../lib/shared/console-links";
import { ownPageName } from "../lib/shared/own-links";

const hosted = "https://oma.acme.com";

test("each page an agent can link to has a name made from its address", () => {
  const named = (path: string) => ownPageName(hosted + path, hosted);
  assert.equal(named(previewPath("product-hunt-launch", "profile-kit")), "Open the profile kit");
  assert.equal(named(previewPath("newsletter", "newsletter-template", 3)), "Open the newsletter template");
  assert.equal(named(previewPath("launch", "product-hunt-profile")), "Open the Product Hunt profile", "a platform keeps its own name");
  assert.equal(named(previewPath("launch", "welcome-email")), "Open the welcome email");
  for (const path of [approvalPath("launch", "p1"), boardApprovalPath("launch", "p1"), blockedTaskPath("campaign-launch", "t1")])
    assert.equal(named(path), "Open it in Approvals");
  assert.equal(named(approvalsPath("launch")), "Open Approvals");
  assert.equal(named(historyPath()), "Open History");
  assert.equal(named(campaignPath("launch")), "Open the campaign");
  assert.equal(named(campaignToolsPath("launch", ["x"])), "Open the campaign");
  assert.equal(named(draftEditorPath("launch", "p1")), "Open the draft");
  assert.equal(named(chatPath("c1")), "Open the chat");
  assert.equal(named("/connections/messaging"), "Open Messaging");
  assert.equal(named("/connections/external-mcp/oauth"), "Open External MCP");
  assert.equal(named("/server/updates"), "Open Updates & backups");
  for (const path of ["/settings/agents", "/settings/privacy", "/settings"]) assert.equal(named(path), "Open Settings");
  // Links sent before the setup pages moved still lead somewhere, so they still say where.
  assert.equal(named("/channels"), "Open Messaging");
  assert.equal(named("/api-keys"), "Open AI clients & keys");
  assert.equal(named("/somewhere/new"), "Open this page in OMA", "never the address, even for a page with no name here");
});

test("only OMA's own address gets a name: the same path on another site stays an address", () => {
  const path = previewPath("launch", "profile-kit");
  assert.equal(ownPageName("https://evil.example" + path, hosted), undefined);
  assert.equal(ownPageName("https://evil.example" + path, ""), undefined, "nor before the browser says what OMA's address is");
  assert.equal(ownPageName("https://acme.com/settings", hosted), undefined);
  // Without an address of its own, OMA runs on this computer, where another program may have any other page.
  assert.equal(ownPageName("http://localhost:4280" + path, ""), "Open the profile kit");
  assert.equal(ownPageName("http://127.0.0.1:4280/calendar", hosted), "Open the calendar");
  assert.equal(ownPageName("http://localhost:8080/admin", "http://localhost:4280"), undefined);
  assert.equal(ownPageName("not a link", hosted), undefined);
  assert.equal(ownPageName("http://localhost:4280/constructor", ""), undefined);
  assert.equal(ownPageName("http://localhost:4280/previews/launch/up-50%", ""), "Open the up 50%", "a badly written address never fails");
});

test("an agent's words print the name, not the address", () => {
  const html = (text: string) => renderToStaticMarkup(createElement(MarkdownContent, { text }));
  const kit = "http://localhost:4280/previews/product-hunt-launch/profile-kit";
  assert.match(html(`Every image to download: ${kit}`), new RegExp(`Every image to download: <a href="${kit}" target="_blank"[^>]*>Open the profile kit</a>`));
  assert.match(html(`The kit is ready — ${kit}`), /<span class="doc-sources"><a class="doc-source" href="[^"]+" target="_blank"[^>]*>Open the profile kit<\/a>/);
  assert.match(html(`Look at [your new kit](${kit}).`), />your new kit<\/a>/, "words the agent chose stay");
  assert.match(html("Read https://clozva.shop/about first."), /<a href="https:\/\/clozva\.shop\/about" title="https:\/\/clozva\.shop\/about"[^>]*>clozva\.shop\/about<\/a>/);
});
