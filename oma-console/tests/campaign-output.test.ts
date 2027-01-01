/** What a campaign puts out, in its owner's words: when its first numbers come, and whose pages a measure is about. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Renderer } from "@openuidev/react-lang";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { campaignWord } from "../app/onboarding/campaign-look";
import { noValuesNotes } from "../lib/results/analytics";
import { analyticsLibrary, NumbersStart } from "../lib/results/analytics-library";
import { campaignOutput, inOwnWords, numbersStart } from "../lib/results/campaign-output";
import type { CampaignPublication } from "../lib/server/publications/agent-publications";
import type { CampaignWork } from "../lib/server/results/campaign-work";

const publication = (platform: string, over: object = {}) =>
  ({ platform, kind: "post", status: "approved", content: { text: "Hello", media: [] }, ...over }) as unknown as CampaignPublication;
const work = (counts: Record<string, number>, id = "publications"): CampaignWork => ({ updatedAt: "2026-12-30T09:00:00Z",
  sections: [{ id, title: "What OMA published", stages: Object.entries(counts).map(([id, count]) => ({ id, label: id, count })) }] });
const none = work({ draft: 2, approved: 1, published: 0 });

test("a campaign without numbers says when they start, with its own noun", () => {
  const starts = (name: string, publications: CampaignPublication[] = [], description = "") =>
    numbersStart(campaignOutput(campaignWord(name, description), publications), publications, none);
  assert.equal(starts("SEO Blog Engine"), "Numbers start after your first article goes live.");
  assert.equal(starts("Founder Posts"), "Numbers start after your first post goes live.");
  assert.equal(starts("Public Directory Listings"), "Numbers start after your first listing goes live.");
  assert.equal(starts("Product videos"), "Numbers start after your first video goes live.");
  assert.equal(starts("Product videos", [publication("youtube"), publication("instagram")]), "Numbers start after your first post goes live.",
    "pictures start the numbers too");
  assert.equal(starts("Monthly newsletter"), "Numbers start after your first email goes out.");
  assert.equal(starts("Technical site health"), "Numbers start after your first fix goes live.");
  assert.equal(starts("Partnerships"), "Numbers start after your first post goes live.", "post when unsure");
  // A kind that doesn't say what it makes goes by its drafts, while they are all of one kind.
  assert.equal(starts("Tutorials", [publication("youtube")]), "Numbers start after your first video goes live.");
  assert.equal(starts("Press outreach", [publication("email", { target: { id: "a@example.com" } })]), "Numbers start after your first email goes out.");
  assert.equal(starts("SEO Blog Engine", [publication("linkedin")]), "Numbers start after your first article goes live.");
});

test("once something is out, the chart's own words stay", () => {
  const post = [publication("x", { status: "published" })];
  assert.equal(numbersStart("post", post, work({ approved: 2, published: 1 })), undefined);
  // The list holds the newest publications only; the counts know the older ones.
  assert.equal(numbersStart("listing", [publication("g2", { kind: "directory-listing" })], work({ draft: 60, published: 3 })), undefined);
  assert.equal(numbersStart("fix", [], work({ found: 4, live: 1 }, "problems")), undefined);
});

test("a launch's numbers wait for the launch, not for the film and the posts before it", () => {
  const film = publication("youtube", { launchFilm: true, status: "published" });
  const launch = publication("product-hunt", { kind: "product-launch" });
  const word = campaignWord("Product Hunt Launch");
  assert.equal(campaignOutput(word, [film]), "launch");
  assert.equal(numbersStart("launch", [film, launch], work({ approved: 1, published: 1 })), "Numbers start after your launch goes live.");
  assert.equal(numbersStart("launch", [film, { ...launch, status: "published" }], work({ published: 2 })), undefined);
  // A campaign around a release that launches nowhere has only its posts.
  assert.equal(numbersStart(campaignOutput(campaignWord("Release notes"), []), [], work({ published: 1 })), undefined);
});

test("every chart without numbers says when they start, whatever the dashboard's layout", () => {
  const draw = (content: string, start?: string, note = noValuesNotes.several) => renderToStaticMarkup(createElement(NumbersStart.Provider, { value: start },
    createElement(Renderer, { library: analyticsLibrary, publishObservability: false,
      response: `root = Dashboard([Section("Visits", [Row([Card("Visits and signups", [${content}], "full", ${JSON.stringify(note)})], 320)])])` })));
  const start = "Numbers start after your first article goes live.";
  const empty = ['Bars([], [Series("Visits", [])])', 'Bars(["Visits"], [Series("Visits", [null])])', 'TimeSeries([], [Series("Visits", [])], "line")',
    'Table([Column("Period", [], "primary"), Column("Visits", [], "number")])'];
  for (const chart of empty) {
    const html = draw(chart, start);
    assert.match(html, /data-state="empty"[^]*No numbers yet[^]*Numbers start after your first article goes live\./, chart);
    assert.doesNotMatch(html, /longer date range|in this period|No data/, chart);
    // With something out, or without knowing, the library's own words stay.
    assert.match(draw(chart), /No saved values for these measurements in this period\.[^]*No data for this period[^]*Try a longer date range\./, chart);
  }
  const drawn = draw('Table([Column("Period", ["Today"], "primary"), Column("Visits", [12], "number")])', start, "Umami · latest saved period");
  assert.match(drawn, /Umami · latest saved period[^]*12/);
  assert.doesNotMatch(drawn, /No numbers yet/, "a chart with numbers shows them");
});

test("a play's pages read as the owner's own, in every label at once", () => {
  const saved = { source: 'Kpi("Impressions of play pages", activity.measurements.m1.latest)',
    tooltips: { "Impressions of play pages": "Impressions for the play's pages.", "Play pages indexed": "Each play page Google knows." } };
  const shown = inOwnWords(saved, "article");
  assert.deepEqual(shown, { source: 'Kpi("Impressions of your articles", activity.measurements.m1.latest)',
    tooltips: { "Impressions of your articles": "Impressions for your articles.", "Your articles indexed": "Each page Google knows." } });
  assert.match(saved.source, /play pages/, "what is saved stays as it was");
  assert.equal(inOwnWords("Clicks to this play's pages", "listing"), "Clicks to your listings");
  assert.equal(inOwnWords("Visits to play pages", "launch"), "Visits to your pages");
  assert.equal(inOwnWords("The play's pages get more clicks.", "article"), "Your articles get more clicks.");
  for (const text of ["Playing pages", "Display pages", "Video plays", "play-page-signups", "Visits to the Google Play page", "Google Play pages"]) {
    assert.equal(inOwnWords(text, "article"), text);
  }
  assert.equal(inOwnWords(undefined, "article"), undefined);
});
