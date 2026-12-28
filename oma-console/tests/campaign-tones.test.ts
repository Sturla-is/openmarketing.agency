/** Every campaign has a colour of its own, keeps it, and shows in it on every screen and in the chat's cards. */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const directory = mkdtempSync(join(tmpdir(), "oma-campaign-tones-"));
process.env.OMA_DATA_DIR = directory;

import { campaignLook } from "../app/(console)/(workspace)/calendar/calendar-board";
import { queueRows } from "../app/(console)/(workspace)/approvals/queue";
import { campaignPalette, campaignTone, campaignTones } from "../lib/campaigns/campaign-tone";
import { campaignLines } from "../lib/chat/chat-overview";
import { getDb } from "../lib/db";
import { guidedCampaign, planIdeas } from "../lib/onboarding/first-campaign";
import { withCampaignTones } from "../lib/server/campaigns/campaign-tones";
import type { AgentWorkspace } from "../lib/server/agent/agent-workspace";
import type { CampaignPublication } from "../lib/server/publications/agent-publications";
import { widget } from "./widget-page";

after(() => {
  getDb().close();
  rmSync(directory, { recursive: true, force: true });
});

const founder = { id: "founder-posts", name: "Founder Posts" };
const social = { id: "product-social", name: "Product Social" };
const named = (id: string, name = id) => ({ id, name });
/** Each campaign's colour on a page of the workspace that has these. */
const seen = (...campaigns: { id: string; name: string }[]) =>
  Object.fromEntries(withCampaignTones({ campaigns } as unknown as AgentWorkspace).campaigns.map(({ id, tone }) => [id, tone]));

test("two campaigns of one kind each get their own colour, and the first keeps the kind's", () => {
  const seo = named("seo-blog-engine", "SEO Blog Engine");
  const tones = campaignTones([founder, social, seo]);
  assert.equal(tones.get("founder-posts"), "lemon");
  assert.notEqual(tones.get("product-social"), "lemon");
  // The second one doesn't take the colour another campaign's kind has.
  assert.equal(tones.get("seo-blog-engine"), "mint");
  // AI search and directory listings share a colour as kinds, not as campaigns.
  const sky = campaignTones([named("ai", "AI Search & Citations"), named("directories", "Directory Listings")]);
  assert.notEqual(sky.get("ai"), sky.get("directories"));
});

test("colours that look alike don't stand next to each other while others are free", () => {
  const tones = campaignTones([named("abm", "ABM for banks"), named("launch", "Product Hunt Launch"), named("mail", "Newsletter")]);
  assert.equal(tones.get("abm"), "peach");
  assert.notEqual(tones.get("launch"), "coral");
  // On its own, a launch keeps its colour.
  assert.equal(campaignTones([named("launch", "Product Hunt Launch")]).get("launch"), "coral");
});

test("there is a colour for each of twelve campaigns, and one more still gets one", () => {
  const many = Array.from({ length: 13 }, (_, index) => named(`social-${index}`, `Social ${index}`));
  const tones = [...campaignTones(many.slice(0, 12)).values()];
  assert.equal(new Set(tones).size, 12);
  assert.deepEqual(tones.sort(), [...campaignPalette].sort());
  assert.ok(campaignPalette.includes(campaignTones(many).get("social-12")!));
});

test("a campaign keeps its colour when others come and go", () => {
  const before = seen(founder, social);
  // Listed first and of the same kind, it would have taken the founder posts' yellow.
  const community = named("community", "Community Social");
  const joined = seen(community, founder, social);
  assert.deepEqual([joined["founder-posts"], joined["product-social"]], [before["founder-posts"], before["product-social"]]);
  assert.equal(new Set(Object.values(joined)).size, 3);
  assert.deepEqual(seen(social), { "product-social": before["product-social"] });
  assert.deepEqual(seen(community, founder, social), joined);
});

test("two campaigns that were given one colour part again", () => {
  const tones = campaignTones([founder, social], new Map([["founder-posts", "lemon"], ["product-social", "lemon"]]));
  assert.equal(tones.get("founder-posts"), "lemon");
  assert.notEqual(tones.get("product-social"), "lemon");
});

test("a campaign's id can be a word every JavaScript object already has", () => {
  const shown = Object.values(seen(named("constructor", "Constructor"), founder));
  assert.ok(campaignPalette.includes(shown[0]));
  assert.notEqual(shown[0], shown[1]);
});

test("a page still shows its campaigns, each in a colour of its own, when colours can't be saved", (t) => {
  const before = seen(founder, social);
  const logged = t.mock.method(console, "error", () => {});
  getDb().exec("PRAGMA query_only = ON");  // as on a full disk
  t.after(() => getDb().exec("PRAGMA query_only = OFF"));
  const shown = seen(founder, social, named("late", "Late Social"));
  assert.deepEqual([shown["founder-posts"], shown["product-social"]], [before["founder-posts"], before["product-social"]]);
  assert.equal(new Set(Object.values(shown)).size, 3);
  assert.equal(logged.mock.callCount(), 1);
});

test("a screen shows a campaign in its own colour, not its kind's", () => {
  const toned = { ...social, description: "", tone: "blue" as const };
  assert.equal(campaignTone(toned), "blue");
  assert.equal(campaignLook(toned).tone, "blue");
  assert.equal(campaignLines([{ ...toned, running: true, team: [], tasks: null }], [], 0)[0].tone, "blue");
  assert.equal(planIdeas([toned], [toned.id], [])[0].tone, "blue");
  assert.equal(guidedCampaign({ ...toned, orchestrator: "lead", agentIds: [] }, "installed").tone, "blue");
  const waiting = { id: "a", status: "pending_approval", content: { text: "Hi", media: [] } } as unknown as CampaignPublication;
  assert.equal(queueRows([{ ...toned, items: [waiting], skipped: 0 }], []).entries[0].campaignTone, "blue");
});

test("every colour a campaign can get is drawn on every screen", () => {
  const sheet = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const tokens = sheet("components/design-system/tokens.css");
  for (const tone of campaignPalette) {
    const rules = [...tokens.matchAll(new RegExp(`\\[data-tint="${tone}"\\] \\{([^}]*)\\}`, "g"))].map((match) => match[1]).join(" ");
    for (const part of ["harbor", "harbor-top", "harbor-deep", "harbor-shade", "harbor-row", "harbor-dot", "harbor-ink"]) {
      const value = rules.match(new RegExp(`--${part}: var\\((--[a-z-]+)\\)`))?.[1];
      assert.ok(value, `${tone} has no --${part}`);
      assert.match(tokens, new RegExp(`${value}: (?:#|rgba\\()`), `${value} has no value`);
    }
    assert.match(sheet("components/design-system/primitives.css"), new RegExp(`\\.ds-harbor-word\\[data-tint="${tone}"\\]`));
  }
});

test("the chat's cards draw a campaign in the colour that came with them", () => {
  const campaignTonesSent = { "founder-posts": "lemon", "product-social": "slate" };
  const draft = (campaign: typeof founder) => ({ type: "draft", publication: { id: "a".repeat(32), campaignId: campaign.id, campaignName: campaign.name,
    revision: 1, status: "pending_approval", kind: "post", platform: "x", content: { text: "Hello", media: [] } } });
  const at = new Date().toISOString();
  const post = (campaign: typeof founder) => ({ id: "b".repeat(32), campaignId: campaign.id, campaignName: campaign.name, revision: 1, status: "approved",
    kind: "post", platform: "x", title: "", excerpt: "Hello", at, scheduledAt: at, basis: "scheduled" });
  const tinted = (tints: string[]) => [...new Set(tints)].sort();
  const both = { campaignTones: campaignTonesSent };
  assert.deepEqual(tinted(widget("campaigns", { ...both, campaigns: [founder, social] }).tints()), ["lemon", "slate"]);
  assert.deepEqual(tinted(widget("publication", { ...both, toApprove: [draft(founder), draft(social)], needsYou: [], campaigns: [] }).tints()), ["lemon", "slate"]);
  assert.deepEqual(tinted(widget("calendar", { ...both, publications: [post(founder), post(social)], planned: [] }).tints()), ["lemon", "slate"]);
  assert.deepEqual(tinted(widget("assets", { ...both, assets: [], campaigns: [social] }).tints()), ["slate"]);
  // A card from before colours were sent still shows its kind's.
  assert.deepEqual(tinted(widget("campaigns", { campaigns: [founder] }).tints()), ["lemon"]);
  // A campaign made after they were sent, which a card's own reads can bring, doesn't take another's.
  const older = { campaignTones: { "founder-posts": "lemon" } };
  for (const [name, card] of [["campaigns", { campaigns: [founder, social] }], ["publication", { toApprove: [draft(founder), draft(social)], needsYou: [], campaigns: [] }],
    ["calendar", { publications: [post(founder), post(social)], planned: [] }]] as const) {
    assert.equal(tinted(widget(name, { ...older, ...card }).tints()).length, 2, `${name}: two campaigns in one colour`);
  }
  // Each colour has its look in each card that draws campaigns.
  for (const [name, part] of [["campaigns", "--harbor: #"], ["campaigns", "--word-1: #"], ["calendar", "--harbor-dot: #"], ["publication", "background: #"]] as const) {
    const css = widget(name, {}).css;
    for (const tone of campaignPalette) assert.ok(css.split(`[data-tint="${tone}"] {`).slice(1).some((rule) => rule.split("}")[0].includes(part)), `${name}: ${tone} has no ${part}`);
  }
});
