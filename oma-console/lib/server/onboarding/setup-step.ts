/**
 * The setup screen this person still has to finish before the console is theirs, or null. Read once per request: the
 * console's frame asks it to know whether the chat can be there, and the pages that need a finished setup to send the
 * person back (app/(console)/(workspace)/layout.tsx).
 */

import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";

import { setupLaterCookie } from "@/lib/onboarding/setup-later";
import { needsAgentSetup } from "@/lib/server/agent/agent-setup";
import { onboardingStep } from "./onboarding-gate";

export const setupStep = cache(async (userId: string): Promise<string | null> => {
  if (needsAgentSetup(userId)) return "/agent-setup";
  // Mid-onboarding, a console page opened by its address goes back to the onboarding step, unless the person chose
  // "Leave setup for now".
  return (await cookies()).has(setupLaterCookie) ? null : onboardingStep(userId);
});
