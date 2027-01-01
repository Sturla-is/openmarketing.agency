/** What the Overview says once a listings campaign has listed everywhere it can. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { directoriesDoneWords } from "../lib/campaigns/directories-done";

const done = { state: "done" as const, since: "2027-02-10T04:00:00+00:00", live: 41, inReview: 0, already: 2, you: 0, skipped: 63,
  badgesWaiting: 0, nextPlays: ["seo-blog-engine", "product-hunt-launch"] };

test("a finished listings campaign says what came of it and what goes well next", () => {
  const words = directoriesDoneWords(done);
  assert.equal(words.title, "All directories are done");
  assert.equal(words.results, "41 live · 2 already had you · 63 skipped");
  assert.equal(words.badges, "");
  assert.equal(words.next, "A good next step: an SEO blog or a Product Hunt launch.");
  // Both run already, or a newer oma-agent names a play this Console doesn't know: no suggestion.
  assert.equal(directoriesDoneWords({ ...done, nextPlays: ["another-play"] }).next, "");
});

test("one that still waits for a directory or for GitHub doesn’t call itself done", () => {
  const words = directoriesDoneWords({ ...done, state: "waiting", inReview: 6, you: 1, badgesWaiting: 1 });
  assert.equal(words.title, "OMA has sent every listing it can for now");
  assert.match(words.results, /6 waiting for the directory’s review · 2 already had you · 1 waiting for you/);
  assert.equal(words.badges, "1 directory that needs a badge on your site waits for GitHub. Connect it in Setup.");
});
