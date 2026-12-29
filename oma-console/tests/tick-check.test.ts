/** The card for one tick: which page the owner opens, and what they do when it shows no box. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { TickCheck } from "../app/(console)/(workspace)/approvals/tick-check";
import { firstPage, otherPage, tickAddress, type SiteCheck } from "../lib/publications/send-to-oma";

const url = "https://toolhub.example/submit";
const check: SiteCheck = { kind: "hcaptcha", sitekey: "c184", action: "", cdata: "", enterprise: false, invisible: false };

/** The words of each step, as the owner reads them. */
function steps(ownPage: boolean) {
  const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
  const card = createElement(TickCheck, { campaignId: "listings", taskId: "t_12345678", url, ownPage, onDone: () => undefined });
  const markup = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, card));
  return markup.split("<li").slice(1).map((part) => `<li${part}`.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}
const step = (ownPage: boolean, title: RegExp) => {
  const found = steps(ownPage).find((words) => title.test(words));
  assert.ok(found, `${title} is a step`);
  return found;
};

test("the form's own page opens first where it shows the box, and the plain page is the way out", () => {
  assert.equal(firstPage({ url, check }, true), tickAddress(url, check));
  assert.equal(firstPage({ url, check }, false), tickAddress("https://toolhub.example/robots.txt", check));
  for (const ownPage of [true, false]) {
    const first = firstPage({ url, check }, ownPage), second = otherPage({ url, check }, first.split("#")[0]);
    assert.notEqual(second, first);
    assert.equal(otherPage({ url, check }, second.split("#")[0]), first, "from either page the other one is left to try");
  }
});

test("an owner who sees no CAPTCHA or Turnstile is told to press the bookmark", () => {
  for (const ownPage of [true, false]) {
    assert.match(step(ownPage, /Send to OMA.*box|box.*Send to OMA/), /No CAPTCHA or Turnstile on the page\?.*Press “Send to OMA”.*comes up/);
  }
});

test("on the form's own page the owner ticks first and leaves the form alone", () => {
  assert.match(step(true, /^Open toolhub\.example/), /form there is empty\. Leave it/);
  assert.match(step(true, /^Tick the box, then press “Send to OMA”/), /on the page.*ticks itself, just press “Send to OMA”/);
  // The plain page has no form and no box: it says why it opens, and pressing comes first.
  assert.match(step(false, /^Open toolhub\.example/), /robots\.txt/);
  assert.ok(step(false, /^Press “Send to OMA” there and tick the box/));
});
