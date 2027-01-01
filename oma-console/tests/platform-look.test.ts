/**
 * A campaign card's tools: every tool the campaign uses, then the networks its posts went to that aren't among them. And
 * the picture each platform has, here and in the calendar AI clients draw.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignChannels, platformTile, webTile } from "../lib/brand/platform-look";
import { calendarWidget } from "../lib/server/mcp/apps/widgets/calendar";

const post = (platform: string) => ({ platform, kind: "post" as const });

test("a card adds only the post platforms its tools don't already show, each once", () => {
  assert.deepEqual(campaignChannels(["reddit", "dataforseo"], []), [], "a new campaign shows its tools alone");
  assert.deepEqual(campaignChannels(["reddit", "x"], [post("Reddit"), post("twitter"), post("linkedin"), post("linkedin"), post("")]), ["linkedin"]);
  assert.deepEqual(campaignChannels([], [post("instagram")]), ["instagram"]);
  assert.deepEqual(campaignChannels([], [{ platform: "reddit", kind: "reply" }]), ["reddit"], "a reply's network is a channel too");
});

test("directory listings, launches, pull requests and profile updates add no tiles", () => {
  const listings = ["saas-ai-tools", "toolfound", "nowfound", "indielineup", "curlship"].map((platform) => ({ platform, kind: "directory-listing" as const }));
  assert.deepEqual(campaignChannels(["gmail"], [...listings, { platform: "product-hunt", kind: "product-launch" },
    { platform: "github", kind: "pull-request" }, { platform: "x", kind: "profile-update" }]), [], "a listings campaign shows its Gmail alone");
});

test("a platform shows its tile or its logo, and the calendar AI clients draw shows the same", () => {
  const list = (name: string) => new RegExp(`var ${name} = ([\\[{][^;]*);`).exec(calendarWidget.script)![1];
  const tiles = JSON.parse(list("TILE_OF").replace(/(\w+):/g, '"$1":')) as Record<string, string>;
  const logos = JSON.parse(list("LOGOS")) as string[];
  for (const [platform, tile] of Object.entries(tiles)) assert.equal(platformTile({ platform, kind: "post" }), `/design-system/calendar/${tile}.svg`);
  assert.ok(logos.includes("youtube"));
  for (const platform of logos) assert.equal(platformTile({ platform, kind: "post" }), `/design-system/logos/${platform}.svg`);
  assert.equal(platformTile({ platform: "launchingnext-com", kind: "directory-listing" }), webTile);
});
