/** Verifies how the brand's pages are told apart: confirmed, to confirm, looked for without luck, and not looked for yet. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { missingWords, sortPages, waitingWords, type BrandPage } from "../lib/brand/missing-pages";

const page = (label: string, status: string, url = "") => ({ label, status, url, feedUrl: "", signupUrl: "" }) as BrandPage;
const labels = (pages: BrandPage[]) => pages.map(({ label }) => label);

test("a page left unchecked is missing once research looked for others, and waiting before that", () => {
  const site = page("Website", "verified", "https://fernway.example");
  const after = sortPages([site, page("Blog", "not_checked"), page("x", "not_found"), page("threads", "not_checked")]);
  assert.deepEqual(labels(after.verified), ["Website"]);
  assert.deepEqual(labels(after.missing), ["Blog", "x", "threads"]);
  assert.deepEqual(after.waiting, []);
  // The owner gave the website, so a confirmed website alone says nothing about the other pages.
  const before = sortPages([site, page("Blog", "not_checked"), page("threads", "not_checked")]);
  assert.deepEqual(labels(before.waiting), ["Blog", "threads"]);
  assert.deepEqual(before.missing, []);
});

test("an address nobody confirmed is for the owner to say, and never counts as missing", () => {
  const { unconfirmed, missing } = sortPages([page("x", "verified", "https://x.com/fernway"), page("threads", "not_checked", "https://threads.com/@fern")]);
  assert.deepEqual(labels(unconfirmed), ["threads"]);
  assert.deepEqual(missing, []);
});

test("one page is named, several are counted", () => {
  assert.equal(missingWords([page("threads", "not_found")]), "We couldn’t find your Threads page");
  assert.equal(missingWords([page("Newsletter", "not_found")]), "We couldn’t find your newsletter");
  assert.equal(waitingWords([page("x", "not_checked")]), "We haven’t looked for your X page yet");
  assert.equal(missingWords([page("x", "not_found"), page("Blog", "not_found")]), "We couldn’t find 2 pages");
});
