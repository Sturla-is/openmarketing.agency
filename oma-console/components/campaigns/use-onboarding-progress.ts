/** Follows onboarding for the campaign list, which marks the campaigns still being set up. */

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import type { OnboardingProgress } from "@/lib/server/onboarding/onboarding-progress";

const pollMs = 5_000;

/**
 * Where onboarding stands while `active`, polled until the campaigns are saved. The page refreshes when campaigns it
 * watched being set up finish installing.
 */
export function useOnboardingProgress(active: boolean) {
  const router = useRouter();
  const [progress, setProgress] = useState<OnboardingProgress>();
  // Completion is news only to someone who watched the campaigns being set up.
  const sawLaunch = useRef(false);

  useEffect(() => {
    if (!active) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      clearTimeout(timer);
      if (disposed) return;
      let phase: OnboardingProgress["phase"] | undefined;
      if (!document.hidden) {
        try {
          const response = await fetch("/api/onboarding", { cache: "no-store" });
          if (response.ok && !disposed) {
            const next = await response.json() as OnboardingProgress;
            if (next.phase === "launching") sawLaunch.current = true;
            if (next.phase === "saved" && sawLaunch.current) {
              sawLaunch.current = false;
              router.refresh();
            }
            phase = next.phase;
            setProgress(next);
          }
        } catch {
          // The next poll tries again; the list keeps its last state.
        }
      }
      if (!disposed && phase !== "saved") timer = setTimeout(poll, pollMs);
    }
    void poll();
    const resume = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [active, router]);

  return progress;
}
