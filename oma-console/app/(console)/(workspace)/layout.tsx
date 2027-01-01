/** Pages that need a finished setup: until then they send the person back to the step they are on. */

import { redirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { WorkspaceLoading } from "@/components/shell/workspace-loading";
import { requireUser } from "@/lib/auth/dal";
import { setupStep } from "@/lib/server/onboarding/setup-step";

// Signed-in navigation validates the session against the current request.
export const instant = false;

async function FinishedSetup({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const step = await setupStep(user.id);
  if (step) redirect(step);
  return children;
}

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  // A boundary of its own: the console's frame is already on its way to the browser, and a redirect thrown straight into
  // it leaves the page loading forever.
  return <Suspense fallback={<WorkspaceLoading />}><FinishedSetup>{children}</FinishedSetup></Suspense>;
}
