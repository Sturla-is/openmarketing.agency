/** Checks the way from a stopped research step to Approvals, which the console keeps closed until the plan is confirmed. */

import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { OnboardingProgress } from "../lib/server/onboarding/onboarding-progress";
import { setupLaterCookie } from "../lib/onboarding/setup-later";

const require = createRequire(import.meta.url);

function stub(t: TestContext, path: string, exports: object) {
  const file = require.resolve(path);
  const previous = require.cache[file];
  const replacement = new Module(file);
  replacement.exports = exports;
  replacement.loaded = true;
  require.cache[file] = replacement;
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
}

test("leaving setup lets the console open, then goes where the button said", async (t) => {
  const cookies: [string, string][] = [];
  stub(t, "next/headers", { cookies: async () => ({ set: (name: string, value: string) => cookies.push([name, value]) }) });
  stub(t, "next/navigation", { redirect: (to: string) => { throw new Error(`to ${to}`); } });
  stub(t, "../lib/auth/dal.ts", { requireUser: async () => ({ id: "owner" }) });
  const file = require.resolve("../app/actions/leave-setup.ts");
  const previous = require.cache[file];
  delete require.cache[file];
  t.after(() => { if (previous) require.cache[file] = previous; else delete require.cache[file]; });
  const { leaveSetup } = require(file) as typeof import("../app/actions/leave-setup");
  for (const [to, path] of [["approvals", "/approvals"], ["chat", "/campaigns?setup=1"], ["https://example.com", "/campaigns"], [null, "/campaigns"]] as const) {
    const form = new FormData();
    if (to) form.set("to", to);
    cookies.length = 0;
    await assert.rejects(leaveSetup(form), { message: `to ${path}` });
    assert.deepEqual(cookies, [[setupLaterCookie, "1"]]);
  }
});

test("a stopped step opens Approvals by leaving setup, since a plain link is sent back to onboarding", (t) => {
  stub(t, "server-only", {});
  const { ProgressView } = require("../app/onboarding/progress/progress-view.tsx") as typeof import("../app/onboarding/progress/progress-view");
  const problem = "This step stopped before it finished, so OMA paused it until you try it again.";
  const progress = {
    phase: "researching", setupRun: "active", site: "example.com", brandName: null, feed: [],
    steps: [{ id: "playbook", label: "Playbook", state: "blocked", now: "", startedAt: 1, completedAt: null, problem }],
  } as unknown as OnboardingProgress;
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(ProgressView, { initial: progress, site: "example.com" })));
  assert.doesNotMatch(html, /href="\/approvals"/);
  // Once in the alert and once on the step's card.
  const forms = [...html.matchAll(/<form[^>]*>(?:(?!<\/form>)[^])*Open Approvals<\/button><\/form>/g)].map(([form]) => form);
  assert.equal(forms.length, 2);
  for (const form of forms) {
    assert.ok(form.includes(problem));
    assert.match(form, /<input type="hidden" name="to" value="approvals"\/>/);
  }
});

test("the coffee card stands by while the research goes on by itself, and never beside a stop or a finished plan", (t) => {
  stub(t, "server-only", {});
  const { ProgressView } = require("../app/onboarding/progress/progress-view.tsx") as typeof import("../app/onboarding/progress/progress-view");
  const shown = (fields: object) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(ProgressView, { site: "example.com", initial: {
      phase: "researching", setupRun: "active", site: "example.com", brandName: null, feed: [], campaigns: [], steps: [], ...fields,
    } as unknown as OnboardingProgress }))).includes("Grab a coffee.");
  const step = (state: string) => ({ id: "market", label: "Market", state, now: "", startedAt: 1, completedAt: null, problem: "" });
  assert.equal(shown({ phase: "starting" }), true);
  assert.equal(shown({ steps: [step("running")] }), true);
  assert.equal(shown({ steps: [step("blocked")] }), false);
  assert.equal(shown({ phase: "starting", setupRun: "question" }), false);
  assert.equal(shown({ phase: "review", steps: [step("done")] }), false);
});

test("the research says how many steps are done, and never how long is left", (t) => {
  stub(t, "server-only", {});
  const { ProgressView } = require("../app/onboarding/progress/progress-view.tsx") as typeof import("../app/onboarding/progress/progress-view");
  const shown = (fields: object) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(ProgressView, { site: "example.com", initial: {
      phase: "researching", setupRun: "active", site: "example.com", brandName: null, feed: [], campaigns: [], steps: [], ...fields,
    } as unknown as OnboardingProgress })));
  const step = (id: string, state: string) => ({ id, label: id, state, now: "", startedAt: 1, completedAt: null, problem: "" });
  const starting = shown({ phase: "starting" });
  const running = shown({ steps: [step("brand", "done"), step("market", "running"), step("posts", "waiting")] });
  assert.match(starting, /Getting started/);
  assert.match(running, />1 of 3 done</);
  for (const html of [starting, running]) assert.doesNotMatch(html, /\d+ ?m(in|inutes)?\b|remaining/);
});

test("OMA's work shows as its goal, each different action once with the newest last, and what it adds up to", (t) => {
  stub(t, "server-only", {});
  const { ProgressView } = require("../app/onboarding/progress/progress-view.tsx") as typeof import("../app/onboarding/progress/progress-view");
  const texts = [["search", "Searched for “first”"], ["search", "Searched for “adlume”"], ["page", "Opened adlume.example"], ["search", "Searched for “Adlume”"],
    ["file", "Writing market.md"], ["page", "Checked adlume.example/_next/static/a1"], ["page", "Read producthunt.com/products/adlume"]];
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(ProgressView, { site: "example.com", initial: {
      phase: "researching", setupRun: "active", site: "example.com", brandName: null, feed: [], campaigns: [],
      steps: [{ id: "market", label: "Market", state: "running", now: "Sizing your market", startedAt: 1, completedAt: null, problem: "" }],
      activity: { items: texts.map(([kind, text], index) => ({ id: String(index), at: index + 1, card: "market", kind, text })),
        totals: { pages: 1, searches: 3, files: 1, images: 0 } },
    } as unknown as OnboardingProgress })));
  assert.match(html, /flow-work-doing">Sizing your market</);
  const trail = /<ol class="flow-work-trail"[^]*?<\/ol>/.exec(html)![0];
  assert.deepEqual([...trail.matchAll(/title="([^"]+)"/g)].map(([, title]) => title),
    ["Opened adlume.example", "Searched for Adlume", "Writing market.md", "Read producthunt.com/products/adlume"]);
  assert.match(html, />3 searches · 1 page read</);
});

test("the campaigns card names every campaign of the plan, in its order", (t) => {
  stub(t, "server-only", {});
  const { ProgressView } = require("../app/onboarding/progress/progress-view.tsx") as typeof import("../app/onboarding/progress/progress-view");
  const names = ["Directory Listings", "Product Social", "SEO Blog Engine", "Founder Posts", "Technical SEO Sweep", "Product Hunt Launch"];
  const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: {} as never },
    createElement(ProgressView, { site: "example.com", initial: {
      phase: "review", setupRun: "finished", site: "example.com", brandName: null, feed: [],
      steps: [{ id: "campaigns", label: "Campaigns", state: "done", now: "", startedAt: 1, completedAt: 2, problem: "" }],
      findings: [{ step: "playbook", title: "", summary: "", tags: [], groups: [], report: false,
        campaigns: names.map((name) => ({ id: name, name, description: "", team: [], tools: [] })) }],
    } as unknown as OnboardingProgress })));
  assert.deepEqual([...html.matchAll(/<strong>([^<]+)<\/strong>/g)].map(([, name]) => name), names);
});
