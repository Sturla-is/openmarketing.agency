/** Home's own actions: save the ground rules and close a tip. */

"use server";

import { revalidatePath } from "next/cache";

import { saveCampaignModeAction } from "@/app/actions/workspace";
import { requireUser } from "@/lib/auth/dal";
import { approvalLevel, approvalModes, rulesLine, sharedApprovalLevel, tips, type ApprovalLevel } from "@/lib/onboarding/first-session";
import { requireAgentSetup } from "@/lib/server/agent/agent-setup";
import { readOnboarding } from "@/lib/server/onboarding/onboarding-progress";
import { setUserMark } from "@/lib/server/onboarding/user-marks";
import { plain } from "@/lib/server/desktop/plain";
import { captureServerEvent } from "@/lib/server/shared/product-analytics";

export type RulesResult = { error?: string; saved?: string };

const levels = new Set<string>(Object.keys(approvalModes));

/**
 * Sets what needs the person's OK on each campaign of their plan through the campaign page's own mode action, so each
 * campaign re-checks its revision. A rules block without the approvals choice changes no campaign.
 */
export async function saveGroundRules(_previous: RulesResult, form: FormData): Promise<RulesResult> {
  const user = await requireUser();
  requireAgentSetup(user.id);
  const value = form.get("approvals");
  if (value !== null && !levels.has(String(value))) return { error: "Choose what needs your OK." };
  const level = value === null ? null : String(value) as ApprovalLevel;
  let onboarding: Awaited<ReturnType<typeof readOnboarding>>;
  try {
    onboarding = await readOnboarding(user.id);
  } catch (error) {
    return { error: plain("Couldn’t reach your workspace. Try again.", error) };
  }
  // Only the plan's campaigns: Home shows those, and an older campaign keeps the rules it was given.
  const plan = new Set(onboarding.progress.campaignIds);
  const campaigns = onboarding.records.campaigns.filter(({ id }) => !plan.size || plan.has(id));
  const problems: string[] = [];
  if (level) {
    const { mode, replies } = approvalModes[level];
    for (const campaign of campaigns) {
      const configuration = campaign.configuration;
      if (!configuration) {
        problems.push(`${campaign.name} isn’t set up yet, so its rules can’t change until it is.`);
        continue;
      }
      if (approvalLevel({ mode: configuration.mode ?? "approve", replies: configuration.replies ?? "approve" }) === level) continue;
      const change = new FormData();
      change.set("revision", configuration.revision ?? "");
      change.set("mode", mode);
      if (replies) change.set("replies", replies);
      // Equal on purpose: the mode action then leaves the campaign's CAPTCHA choice as it is.
      change.set("captchas", "skip");
      change.set("savedCaptchas", "skip");
      const { error } = await saveCampaignModeAction(campaign.id, {}, change);
      if (error) problems.push(`${campaign.name}: ${error}`);
    }
  }
  revalidatePath("/home");
  if (problems.length) return { error: problems.join(" ") };
  setUserMark(user.id, "rules", "saved");
  void captureServerEvent("ground_rules_saved", { approvals: level });
  const kept = campaigns.flatMap(({ configuration }) => configuration
    ? [{ mode: configuration.mode ?? "approve", replies: configuration.replies ?? "approve" }] : []);
  return { saved: rulesLine(level ?? sharedApprovalLevel(kept)) };
}

/** A tip shows once: closing it, or doing what it explains, keeps it closed. */
export async function closeTip(tip: string) {
  const user = await requireUser();
  if (!Object.hasOwn(tips, tip)) return;
  setUserMark(user.id, `tip:${tip}`);
}
