import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { campaignLines, mostActive, publicationLabel, type OverviewCampaign, type OverviewPublication } from "../lib/chat/chat-overview";
import { campaignTone } from "../lib/campaigns/campaign-tone";
import { greetingName } from "../lib/onboarding/greeting-name";

const now = Date.parse("2026-12-18T12:00:00Z");
const hours = (count: number) => new Date(now + count * 3_600_000).toISOString();
const campaign = (id: string, name: string, tasks: { title: string; status: string }[] | null = [], running = true): OverviewCampaign =>
  ({ id, name, running, team: ["lead"], tasks: tasks && tasks.map((task, index) => ({ id: `t_${index}`, ...task })) });
const item = (fields: Partial<OverviewPublication>): OverviewPublication =>
  ({ id: "p", campaignId: "a", status: "pending_approval", kind: "post", platform: "x", at: null, title: "", ...fields });

test("a campaign that waits on the owner says so before anything else", () => {
  const [line] = campaignLines([campaign("seo", "Technical SEO", [{ title: "Crawl the site", status: "running" }])], [
    item({ campaignId: "seo", kind: "pull-request", platform: "" }),
    item({ campaignId: "seo", kind: "pull-request", platform: "" }),
  ], now);
  assert.equal(line.state, "needs");
  assert.equal(line.line, "2 drafts need your OK");
});

test("a blocked card names what it waits on; one waiting draft reads in the singular", () => {
  const [blocked] = campaignLines([campaign("a", "Social", [{ title: "Connect LinkedIn", status: "blocked" }])], [], now);
  assert.deepEqual([blocked.state, blocked.line], ["needs", "Connect LinkedIn"]);
  const [one] = campaignLines([campaign("a", "Social")], [item({})], now);
  assert.equal(one.line, "1 draft needs your OK");
});

test("a card OMA wrote is named for its post or listing, never by its ID", () => {
  const id = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
  const listing = item({ id, status: "approved", kind: "directory-listing", platform: "softwaresuggest" });
  const [stuck] = campaignLines([campaign("a", "Listings", [{ title: `Submit directory listing ${id}`, status: "blocked" }])], [listing], now);
  assert.equal(stuck.line, "Submit the Softwaresuggest listing");
  const post = item({ id, status: "publishing", platform: "youtube", title: "Five ad libraries" });
  const [live] = campaignLines([campaign("a", "Social", [{ title: `Publish publication ${id}`, status: "running" }])], [post], now);
  assert.equal(live.line, "Publishing “Five ad libraries”");
  const [unread] = campaignLines([campaign("a", "Social", [{ title: `Publish publication ${id}`, status: "running" }])], [], now);
  assert.equal(unread.line, "Publishing an approved post", "a post the calendar doesn't hold keeps its step");
});

test("what waits comes with the way to it: one thing opens by itself, several open the campaign's approvals", () => {
  const needs = (...args: Parameters<typeof campaignLines>) => campaignLines(...args)[0].needs;
  assert.deepEqual(needs([campaign("a", "Social")], [item({ id: "p1" })], now), { href: "/approvals/a/p1", drafts: 1 });
  assert.deepEqual(needs([campaign("a", "Social")], [item({ id: "p1" }), item({ id: "p2" })], now), { href: "/approvals?campaign=a", drafts: 2 });
  const stuck = item({ id: "p1", status: "approved", deliveryState: "blocked" });
  assert.deepEqual(needs([campaign("a", "Social", null)], [stuck], now), { href: "/approvals/a/p1", drafts: 0 });
  assert.deepEqual(needs([campaign("a", "Social", null)], [stuck, { ...stuck, id: "p2" }], now), { href: "/approvals?campaign=a", drafts: 0 });
  assert.equal(needs([campaign("a", "Social", [{ title: "Write a post", status: "running" }])], [], now), undefined, "nothing waits");
});

test("a blocked card opens its question, or the listing it delivers when Approvals shows that instead", () => {
  const asks = { ...campaign("a", "Listings", [{ title: "Pick a category", status: "blocked" }]), board: "campaign-a" };
  assert.deepEqual(campaignLines([asks], [], now)[0].needs, { href: "/approvals?task=campaign-a%2Ft_0", drafts: 0 });
  assert.equal(campaignLines([{ ...asks, board: undefined }], [], now)[0].needs?.href, "/approvals?campaign=a");
  const id = "1a2b3c4d5e6f40718293a4b5c6d7e8f9";
  for (const title of [`Submit directory listing ${id}`, `Submit directory listing ${id} #2`]) {
    const card = { ...asks, tasks: [{ id: "t_1", title, status: "blocked" }] };
    const listing = item({ id, status: "approved", kind: "directory-listing", platform: "softwaresuggest-com", deliveryState: "blocked" });
    assert.equal(campaignLines([card], [{ ...listing, held: true }], now)[0].needs?.href, `/approvals/a/${id}`);
    assert.equal(campaignLines([card], [listing], now)[0].needs?.href, "/approvals?task=campaign-a%2Ft_1", "not held: the card's own question");
  }
});

test("every draft counts, also one planned further out than the publications given", () => {
  const far = { ...campaign("a", "Social"), waiting: 1 };
  const [one] = campaignLines([far], [], now);
  assert.deepEqual([one.state, one.line, one.needs], ["needs", "1 draft needs your OK", { href: "/approvals?campaign=a", drafts: 1 }]);
  assert.equal(one.week.drafts, 1, "the count over the list says the same");
  const [two] = campaignLines([{ ...far, waiting: 2 }], [item({ id: "p1" })], now);
  assert.deepEqual([two.line, two.needs?.href], ["2 drafts need your OK", "/approvals?campaign=a"]);
});

test("a running card shows only while the campaign runs; otherwise what goes out next", () => {
  const tasks = [{ title: "Finding post ideas on Reddit", status: "running" }];
  const next = item({ status: "approved", platform: "linkedin", at: hours(20) });
  assert.equal(campaignLines([campaign("a", "Social", tasks)], [next], now)[0].line, "Finding post ideas on Reddit");
  const [paused] = campaignLines([campaign("a", "Social", tasks, false)], [next], now);
  assert.equal(paused.state, "scheduled");
  assert.deepEqual(paused.next, { what: "LinkedIn post", at: hours(20) });
});

test("nothing to say gives no state, and an unreadable board is not a blocked one", () => {
  const [line] = campaignLines([campaign("a", "Search", null)], [], now);
  assert.equal(line.state, undefined);
  assert.equal(line.line, undefined);
});

test("the week's counts and the most active campaign come from what was sent in the last seven days and the open drafts", () => {
  const lines = campaignLines([campaign("a", "Search"), campaign("b", "Social & Community")], [
    item({ campaignId: "b", status: "published", platform: "instagram", at: hours(-30) }),
    item({ campaignId: "b", status: "published", kind: "reply", platform: "reddit", at: hours(-3) }),
    // Planned for tomorrow: still a draft today.
    item({ campaignId: "b", platform: "instagram", at: hours(20) }),
    // Older than a week: not this week's.
    item({ status: "published", platform: "wordpress", at: hours(-24 * 8) }),
  ], now);
  assert.deepEqual(lines[1].week, { sent: 1, drafts: 1, replies: 1 });
  assert.deepEqual(lines[0].week, { sent: 0, drafts: 0, replies: 0 });
  assert.equal(mostActive(lines)?.id, "b");
  assert.equal(mostActive([lines[0]]), undefined);
});

test("drafts left from weeks ago don't make a campaign this week's most active", () => {
  const old = Array.from({ length: 6 }, (_, index) => item({ id: `old${index}`, at: hours(-24 * (10 + index)) }));
  const lines = campaignLines([{ ...campaign("a", "Search"), waiting: 9 }, campaign("b", "Social & Community")], [
    ...old, item({ campaignId: "b", status: "published", at: hours(-5) }),
  ], now);
  assert.equal(lines[0].week.drafts, 9, "they still wait, so they still count as drafts");
  assert.equal(mostActive(lines)?.id, "b");
  assert.equal(mostActive([lines[0]]), undefined, "with nothing but old drafts no campaign was active");
  const [fresh] = campaignLines([campaign("a", "Search")], [item({ at: hours(30) })], now);
  assert.equal(mostActive([fresh])?.id, "a", "a draft for tomorrow is this week's work");
});

test("the most active campaign's numbers say what they count, and one of a kind is one", (t) => {
  const require = createRequire(import.meta.url);
  const css = require.extensions[".css"];
  require.extensions[".css"] = () => {};
  t.after(() => { if (css) require.extensions[".css"] = css; else delete require.extensions[".css"]; });
  const { ChatCampaigns } = require("../components/chat/chat-campaigns.tsx") as typeof import("../components/chat/chat-campaigns");
  const counts = (week: { sent: number; drafts: number; replies: number }) => {
    const [line] = campaignLines([campaign("a", "Social")], [], now);
    const html = renderToStaticMarkup(createElement(ChatCampaigns, { lines: [line], top: { ...line, week } }));
    assert.match(html, /<div class="chat-camps" id="beside-chat">/, "a phone's link down to the campaigns leads here");
    return [...(/<ul class="chat-camp-stats"[^]*?<\/ul>/.exec(html)?.[0] ?? "").matchAll(/<li>([^]*?)<\/li>/g)].map(([, item]) => item.replace(/<[^>]*>/g, ""));
  };
  assert.deepEqual(counts({ sent: 2, drafts: 0, replies: 0 }), ["2 sent", "0 drafts", "0 replies"]);
  assert.deepEqual(counts({ sent: 1, drafts: 1, replies: 1 }), ["1 sent", "1 draft", "1 reply"]);
});

test("each campaign keeps one colour by its kind, or by its id", () => {
  assert.equal(campaignTone({ id: "x", name: "Occasionwear Social & Community" }), "lemon");
  assert.equal(campaignTone({ id: "x", name: "AI Search & Citations" }), "sky");
  const other = { id: "abc123", name: "Quarterly Partnerships" };
  assert.equal(campaignTone(other), campaignTone({ ...other }));
});

test("publications are named for what they are", () => {
  assert.equal(publicationLabel({ kind: "post", platform: "LinkedIn" }), "LinkedIn post");
  assert.equal(publicationLabel({ kind: "post", platform: "mastodon" }), "Post");
  assert.equal(publicationLabel({ kind: "pull-request", platform: "" }), "Change");
});

test("the greeting uses a name only when the email starts with one", () => {
  assert.equal(greetingName("aasamsha@missas.shop"), "Aasamsha");
  assert.equal(greetingName("jane.doe@example.com"), "Jane");
  assert.equal(greetingName("info@example.com"), undefined);
  assert.equal(greetingName("j2@example.com"), undefined);
  assert.equal(greetingName(undefined), undefined);
});
