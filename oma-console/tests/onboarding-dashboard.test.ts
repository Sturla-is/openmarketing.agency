/** Verifies which campaigns the list shows as drafts during onboarding. */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

import { setupMovedOn } from "../components/campaigns/use-onboarding-progress";
import type { LaunchStep } from "../lib/onboarding/onboarding-progress";
import type { OnboardingProgress } from "../lib/server/onboarding/onboarding-progress";

const require = createRequire(import.meta.url);
require.extensions[".css"] = () => {};
const { draftCampaigns, draftOf } = require("../components/campaigns/campaign-library") as typeof import("../components/campaigns/campaign-library");

const steps: LaunchStep[] = [
  { key: "visuals", label: "Site visuals", state: "done" },
  { key: "design-system", label: "Design system", state: "done" },
  { key: "playbook-refresh", label: "Playbook", state: "done" },
  { key: "campaign-1", label: "Campaign 1", state: "done", campaignId: "launch" },
  { key: "campaign-2", label: "Campaign 2", state: "running", campaignId: "social" },
  { key: "campaign-3", label: "Campaign 3", state: "waiting", campaignId: "seo" },
];
const progress = (fields: Partial<OnboardingProgress["launch"]> = {}, phase: OnboardingProgress["phase"] = "launching"): OnboardingProgress => ({
  phase, steps: [], feed: [], revising: false, campaignIds: ["launch", "social", "seo"], setup: [], site: "example.com", brandName: null,
  setupRun: "complete" as never,
  launch: { total: 6, done: 4, current: ["Briefing the agents for campaign 2"], installing: false, problem: "", steps, ...fields },
});

test("every campaign is a draft until onboarding has set it up and installed it", () => {
  assert.equal(draftCampaigns(undefined), undefined);
  assert.equal(draftCampaigns(progress({}, "saved")), undefined, "nothing is a draft once the campaigns are saved");
  assert.deepEqual(Object.fromEntries(draftCampaigns(progress())!), { launch: "briefed", social: "preparing", seo: "waiting" });
  const installing = progress({ done: 6, installing: true, steps: steps.map((step) => ({ ...step, state: "done" })) });
  assert.deepEqual(Object.fromEntries(draftCampaigns(installing)!), { launch: "preparing", social: "preparing", seo: "preparing" });
  assert.deepEqual(Object.fromEntries(draftCampaigns(progress({}, "review"))!), { launch: "waiting", social: "waiting", seo: "waiting" });
});

/** A plan whose campaigns the owner sets up one at a time: how far each picked one is. The others are still ideas. */
type Setup = OnboardingProgress["setup"][number];
const picked = (states: Record<string, Setup["state"]>): OnboardingProgress => ({
  ...progress(), setup: Object.entries(states).map(([campaignId, state], index) => ({ campaignId, card: `campaign-${index + 1}`, state })),
});

test("setting up one campaign leaves the cards of the others as they are", () => {
  const drafts = (states: Record<string, Setup["state"]>) => Object.fromEntries(draftCampaigns(picked(states))!);
  assert.deepEqual(drafts({ launch: "installed", social: "planning" }), { social: "preparing" }, "the installed one may be running");
  assert.deepEqual(drafts({ launch: "installed", social: "installed", seo: "planning" }), { seo: "waiting" });
  assert.deepEqual(drafts({ launch: "installed", social: "installing", seo: "planning" }), { social: "preparing", seo: "waiting" });
  for (const stopped of ["blocked", "failed"] as const) {
    assert.deepEqual(drafts({ launch: "installed", social: stopped }), {}, `${stopped}: OMA isn't working on it`);
  }
});

test("a campaign that started is no draft, whatever an older look at the setup said", () => {
  const before = draftCampaigns(picked({ launch: "installing", social: "planning" }));
  assert.equal(before?.get("launch"), "preparing");
  assert.equal(draftOf({ id: "launch", installed: true }, before), undefined);
  assert.equal(draftOf({ id: "launch", installed: false, setup: "installing" }, before), "preparing");
  assert.equal(draftOf({ id: "social", installed: false, setup: "planning" }, before), "preparing");
  assert.equal(draftOf({ id: "seo", installed: false, setup: "idea" }, new Map([["seo", "waiting"]])), undefined);
});

test("the page reads the campaigns again when the setup of one moves on, whatever the others wait for", () => {
  const before = picked({ launch: "installed", social: "installing", seo: "planning" });
  assert.equal(setupMovedOn(undefined, before), false, "the page was only just read");
  assert.equal(setupMovedOn(before, picked({ launch: "installed", social: "installing", seo: "planning" })), false);
  assert.equal(setupMovedOn(before, picked({ launch: "installed", social: "installed", seo: "planning" })), true);
  assert.equal(setupMovedOn(picked({ launch: "installed" }), picked({ launch: "installed", social: "planning" })), true, "another one was picked");
  assert.equal(setupMovedOn(picked({ launch: "installed", social: "planning" }), picked({ launch: "installed" })), true, "a changed plan left one out");
  // An agent that names no picks sets up the whole plan at once, so its end is what counts.
  assert.equal(setupMovedOn(progress(), progress({ done: 5 })), false);
  assert.equal(setupMovedOn(progress(), progress({}, "saved")), true);
});
