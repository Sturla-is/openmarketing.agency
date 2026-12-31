/**
 * Counts each step of setting up a campaign, so it shows where people stop between the plan and their first campaign. A
 * refused step is counted with its HTTP status, never its message or what the person wrote.
 */

import type { GuideStep } from "@/lib/onboarding/first-campaign";
import { WorkspaceRequestError } from "@/lib/server/agent/agent-workspace";
import { captureServerEvent } from "@/lib/server/shared/product-analytics";

export type SetupStep = { step: GuideStep | "pick"; action?: "done" | "back" };

/** Runs a step's change and counts how it went. The change's answer or error is passed on as it is. */
export async function countSetupStep<T>({ step, action = "done" }: SetupStep, change: () => Promise<T>,
  capture: typeof captureServerEvent = captureServerEvent): Promise<T> {
  const count = (outcome: "success" | "failure", status: number) => void capture("campaign_setup_step", { step, action, outcome, status });
  try {
    const answer = await change();
    count("success", 200);
    return answer;
  } catch (error) {
    count("failure", error instanceof WorkspaceRequestError ? error.status : 500);
    throw error;
  }
}
