/** Follows onboarding for the campaign list, which marks the campaigns still being set up. */

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import type { OnboardingProgress } from "@/lib/server/onboarding/onboarding-progress";

const pollMs = 5_000;

/**
 * Whether a campaign's setup moved on between two looks, so its card, which the page read before, is out of date. A
 * changed plan can also leave a campaign out. An older agent names no campaigns: there it is the end of the whole setup.
 */
export function setupMovedOn(before: OnboardingProgress | undefined, now: OnboardingProgress) {
  if (!before) return false;
  if (before.phase === "launching" && now.phase === "saved") return true;
  const states = new Map(before.setup.map(({ campaignId, state }) => [campaignId, state]));
  return now.setup.length !== before.setup.length || now.setup.some(({ campaignId, state }) => states.get(campaignId) !== state);
}

/**
 * Where onboarding stands while `active`, polled until the campaigns are saved. The page refreshes when the setup of a
 * campaign moves on, whatever the others still wait for.
 */
export function useOnboardingProgress(active: boolean) {
  const router = useRouter();
  const [progress, setProgress] = useState<OnboardingProgress>();
  // Only what changed since the last look is news: the page itself shows what was there before.
  const last = useRef<OnboardingProgress>(undefined);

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
            if (setupMovedOn(last.current, next)) router.refresh();
            last.current = next;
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
