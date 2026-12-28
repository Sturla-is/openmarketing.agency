/** Verifies which campaigns the list shows as drafts during onboarding. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { draftCampaigns } from "../components/campaigns/campaign-library";
import type { LaunchStep } from "../lib/onboarding/onboarding-progress";
import type { OnboardingProgress } from "../lib/server/onboarding/onboarding-progress";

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
