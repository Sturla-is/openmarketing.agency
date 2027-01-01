import assert from "node:assert/strict";
import test from "node:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";

import { CampaignAssets } from "../components/campaigns/campaign-assets";
import type { LibraryAsset } from "../lib/publications/asset-library";

const base = { campaign: "social", campaignName: "Occasionwear", brand: "Miss A", version: 1, versions: 1 };
const assets: LibraryAsset[] = [
  { ...base, name: "invite", title: "Invitation to outfit", type: "image", createdAt: "2026-12-19T10:00:00Z",
    status: { tone: "done", text: "Posted" }, image: "https://example.test/invite.png" },
  { ...base, name: "winter", title: "Winter cocktail wedding", type: "image", createdAt: "2026-12-20T09:00:00Z",
    status: { tone: "wait", text: "Waiting for you" }, image: "https://example.test/winter.png" },
  { ...base, name: "brief", title: "Question research brief", type: "doc", kind: "Brief", createdAt: "2026-12-17T08:00:00Z",
    status: { tone: "ref", text: "For reference" } },
];

type Team = ComponentProps<typeof CampaignAssets>["team"];
const team: Team = { campaign: "social", ids: ["social__orchestrator", "social__writer", "social__designer"], lead: "social__orchestrator", state: "running" };
const render = (query: string, items = assets, error?: string, fields: Partial<Team> = {}) => renderToStaticMarkup(
  createElement(AppRouterContext.Provider, { value: { refresh() {} } as never },
    createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) as never },
      createElement(CampaignAssets, { assets: items, error, team: { ...team, ...fields } }))));

test("a campaign's assets list every type with its count, newest first, each card opening the asset", () => {
  const html = render("view=assets");
  for (const label of ["All (3)", "Emails (0)", "Videos (0)", "Images (2)", "Pages (0)", "Docs (1)", "Templates (0)"]) {
    assert.match(html, new RegExp(`>${label.replace(/[()]/g, "\\$&")}</button>`));
  }
  assert.match(html, /aria-pressed="true">All \(3\)/);
  assert.match(html, /<h3>All assets<\/h3><p>3 things the agents made for this campaign, newest first\.<\/p>/);
  const titles = [...html.matchAll(/<strong>([^<]+)<\/strong>/g)].map(([, title]) => title);
  assert.deepEqual(titles, ["Winter cocktail wedding", "Invitation to outfit", "Question research brief"]);
  assert.match(html, /href="\/previews\/social\/winter"[^>]*class="cas-card"|class="cas-card"[^>]*href="\/previews\/social\/winter"/);
  assert.match(html, /<span class="cas-type">Brief<\/span>/);
  assert.match(html, /<span class="cas-status" data-tone="wait">Waiting for you<\/span>/);
  assert.match(html, /Your own logos and files live in <a href="\/brand">Brand<\/a>/);
});

test("the scout's trends stand among the docs and open in the tab itself", () => {
  const trends: LibraryAsset = { ...base, name: "trends.md", title: "Trends the scout found", type: "doc", kind: "Trends",
    createdAt: "2026-12-31T11:08:40Z", note: "# Trends\n\n## Use\n\n### Two in hand, then each one on\n" };
  const list = render("view=assets&type=doc", [...assets, trends]);
  assert.match(list, />Docs \(2\)</);
  assert.match(list, /href="\/campaigns\/social\?view=assets&amp;type=doc&amp;note=trends\.md"/);
  assert.doesNotMatch(list, /Two in hand/);
  const open = render("view=assets&note=trends.md", [...assets, trends]);
  assert.match(open, /Two in hand, then each one on/);
  assert.match(open, /href="\/campaigns\/social\?view=assets"/);
  // Back goes to the type that was open.
  assert.match(render("view=assets&type=doc&note=trends.md", [...assets, trends]), /href="\/campaigns\/social\?view=assets&amp;type=doc"/);
  // A link to a note the campaign doesn't have shows the list.
  assert.match(render("view=assets&note=other.md", [...assets, trends]), /All \(4\)/);
});

test("before the first asset the tab has nothing to filter: it says who is making it, or when assets come", () => {
  const task = (assignee: string, status: string, title: string) =>
    ({ id: title, title, status, assignee, createdAt: null, startedAt: null, completedAt: null, summary: "", failure: "" });
  const board = { state: "ready" as const, tasks: [task("social__designer", "running", "Make the cover image for the spring guide")] };
  const making = render("view=assets", [], undefined, { board });
  assert.match(making, /role="status"><img src="[^"]*flower[^"]*" alt=""\/><h3>Designer is making the cover image for the spring guide<\/h3><p>It shows here as soon as it’s ready\.<\/p>/);
  // A writer's drafts wait in Approvals, so nobody is making an asset.
  const writing = { ...board, tasks: [task("social__writer", "running", "Write the first posts for approval")] };
  assert.match(render("view=assets", [], undefined, { board: writing }),
    /<h3>No assets yet<\/h3><p>Images, videos, pages and docs show here as soon as an agent makes them\.<\/p>/);
  assert.match(render("view=assets", [], undefined, { state: "paused" }), /This campaign is paused\. What its agents make shows here once it runs again\./);
  assert.match(render("view=assets", [], undefined, { state: "not started" }), /What its agents make shows here once the campaign starts\./);
  for (const html of [making, render("view=assets&type=video", [])]) assert.doesNotMatch(html, /<button|\(0\)|All assets/);
  // With something to show, the types are back, whoever is working.
  assert.match(render("view=assets", assets, undefined, { board }), /All \(3\)[^]*Videos \(0\)/);
});

test("a recorded video shows its whole frame, and its title while there is none", () => {
  const video: LibraryAsset = { ...base, name: "reel", title: "Ad copy reel", type: "video", createdAt: "2026-12-20T09:00:00Z", recorded: true };
  const shown = (fields: Partial<LibraryAsset>) => render("view=assets", [{ ...video, ...fields }]);
  assert.match(shown({ video: "https://example.test/reel.mp4" }), /al-th-video" data-frame=""><video src="https:\/\/example\.test\/reel\.mp4#t=0\.5"/);
  assert.match(shown({ image: "https://example.test/thumbnail.png" }), /al-th-video" data-frame=""><img [^>]*src="https:\/\/example\.test\/thumbnail\.png"/);
  assert.match(shown({}), /al-th-video" style="background:[^"]+"><b>Ad copy reel<\/b>/);
});

test("a campaign's assets open on the type in the link, and say so when a type has none", () => {
  const docs = render("view=assets&type=doc");
  assert.match(docs, /aria-pressed="true">Docs \(1\)/);
  assert.match(docs, /<h3>Docs<\/h3><p>1 doc, newest first\.<\/p>/);
  assert.doesNotMatch(docs, /Winter cocktail wedding/);
  assert.match(render("view=assets&type=image"), /<h3>Images<\/h3><p>2 images, newest first\.<\/p>/);
  assert.match(render("view=assets&type=email"), /<h3>Emails<\/h3><p>Nothing here yet\.<\/p>/);
  const offline = render("view=assets", [], "The agent workspace is offline.");
  assert.match(offline, /role="alert"[^>]*>The agent workspace is offline\./);
  assert.doesNotMatch(offline, /No assets yet/, "what can't be read isn't said to be empty");
});
