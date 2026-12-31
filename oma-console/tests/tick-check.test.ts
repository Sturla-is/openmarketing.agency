/** The card for one tick: which page the owner opens, and what they do when it shows no box. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { SendToOmaMark } from "../app/(console)/(workspace)/approvals/send-to-oma-mark";
import { TickCheck } from "../app/(console)/(workspace)/approvals/tick-check";
import { tickAddress, type OnSite, type SiteCheck } from "../lib/publications/send-to-oma";

const own = "https://toolhub.example/submit", plain = "https://toolhub.example/robots.txt";
const check: SiteCheck = { kind: "hcaptcha", sitekey: "c184", action: "", cdata: "", enterprise: false, invisible: false, score: false };
const withBox: OnSite = { pages: [own, plain], box: true, tried: true, check }, noBox: OnSite = { ...withBox, box: false };
const plainFirst: OnSite = { ...noBox, pages: [plain, own] }, score: OnSite = { ...noBox, check: { ...check, kind: "recaptcha", invisible: true, score: true } };
const invisible: OnSite = { ...noBox, check: { ...check, kind: "turnstile", invisible: true } };

/** The card as the owner first gets it: the words of each step, and where its links lead. */
function card(onSite: OnSite) {
  const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
  const element = createElement(TickCheck, { campaignId: "listings", taskId: "t_12345678", site: "toolhub.example", onSite, onDone: () => undefined });
  const markup = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, element));
  const words = markup.split("<li").slice(1).map((part) => `<li${part}`.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
  const step = (title: RegExp) => words.find((text) => title.test(text)) ?? assert.fail(`${title} is a step of: ${words.join(" / ")}`);
  return { step, markup, links: [...markup.matchAll(/href="(https:[^"]+)"/g)].map(([, href]) => href.replaceAll("&amp;", "&")) };
}

test("the card opens the best page first and leads to the other one", () => {
  for (const onSite of [withBox, noBox, plainFirst, score, invisible]) {
    assert.deepEqual(card(onSite).links, onSite.pages.map((page) => tickAddress(page, onSite.check)));
  }
  assert.equal(card({ ...plainFirst, pages: [plain] }).links.length, 1, "a site with one page has no other to try");
});

test("an owner who sees no CAPTCHA or Turnstile is told to press the bookmark", () => {
  for (const onSite of [withBox, noBox, plainFirst]) {
    assert.match(card(onSite).step(/Send to OMA.*box|box.*Send to OMA/), /No CAPTCHA or Turnstile on the page\?.*Press “Send to OMA”.*comes up/);
  }
});

test("where the form's own page shows the box, the owner ticks first and leaves the form alone", () => {
  const { step } = card(withBox);
  assert.match(step(/^Open toolhub\.example/), /empty form there, leave it/);
  assert.match(step(/^Tick the box, then press “Send to OMA”/), /on the page.*ticks itself, just press “Send to OMA”/);
});

test("without a box on the page, pressing comes first", () => {
  assert.match(card(noBox).step(/^Open toolhub\.example/), /empty form there, leave it/);
  // The plain page says why it opens: it has no form, and it looks odd.
  assert.match(card(plainFirst).step(/^Open toolhub\.example/), /robots\.txt/);
  assert.match(card({ ...plainFirst, pages: ["https://toolhub.example/", own] }).step(/^Open toolhub\.example/), /front page/);
  for (const onSite of [noBox, plainFirst]) assert.ok(card(onSite).step(/^Press “Send to OMA” there and tick the box/));
});

test("the owner reads whether OMA saw the box on that page", () => {
  for (const onSite of [withBox, noBox, plainFirst]) {
    assert.match(card(onSite).step(/^Open toolhub\.example/), /OMA tried this page first, and the box came up/);
    const guessed = card({ ...onSite, tried: false }).step(/^Open toolhub\.example/);
    assert.match(guessed, /couldn’t try this page first/);
    assert.doesNotMatch(guessed, /came up/);
  }
  for (const onSite of [score, invisible]) assert.match(card(onSite).step(/^Open toolhub\.example/), /OMA tried this page first, and it works/);
});

test("a check without a box asks for no tick", () => {
  for (const onSite of [score, invisible]) {
    const { step, markup } = card(onSite);
    assert.match(step(/^Press “Send to OMA” there/), /nothing to tick/i);
    assert.doesNotMatch(markup, /Verify you are human|No CAPTCHA or Turnstile|tick the box|no box/i);
  }
  assert.match(card(invisible).step(/^Press “Send to OMA” there/), /pictures/);
});

test("a form on another site's address says so", () => {
  const { step } = card({ ...withBox, pages: ["https://forms.example/embed/42", "https://forms.example/robots.txt"] });
  assert.match(step(/^Open toolhub\.example/), /forms\.example/);
});

test("a computer's card says how the bookmark gets OMA's logo, and a phone's has no bar to show one", () => {
  const words = (phone: boolean) => renderToStaticMarkup(createElement(SendToOmaMark, { phone })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(words(false), /OMA’s logo.*Save the file.*chrome:\/\/bookmarks.*“Import bookmarks”.*delete the folder “Imported”/);
  assert.match(words(false), /Still a globe\? Then drag “Send to OMA” out of the folder “Imported” onto your bar, and delete the old one\. You can now delete the folder “Imported”/,
    "an older bookmark has another address, so only the imported one has the logo: it comes out before the folder goes");
  assert.doesNotMatch(words(true), /logo/);
});
