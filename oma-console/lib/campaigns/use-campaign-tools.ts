/**
 * A campaign's tools as the agent reports them, for the connect step and the Setup tab.
 *
 * The agent reuses a recent Composio answer, so ordinary checks are cheap; `refresh(true)` asks Composio again. A page
 * that already checked on the server passes `initial` and skips the first request. Coming back to the tab checks again,
 * and asks Composio afresh only when the person went to Composio to sign in (`expectSignIn`). While an app of OMA is
 * being installed or started it looks again every few seconds: that look is also when the agent connects the app.
 */

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { appStarting } from "@/lib/campaigns/campaign-tools-view";
import type { CampaignToolConnections } from "@/lib/server/agent/agent-workspace";

const startingMs = 5_000;

export type CampaignToolsStatus = { data?: CampaignToolConnections; loading: boolean; error?: string };

export function useCampaignTools(campaignId: string, initial: CampaignToolConnections | undefined, failure: string) {
  const [status, setStatus] = useState<CampaignToolsStatus>({ data: initial, loading: !initial });
  const current = useRef<AbortController>(null);
  const checked = useRef(Boolean(initial));
  const signingIn = useRef(false);

  const refresh = useCallback(async (fresh?: boolean, quiet?: boolean) => {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    if (quiet !== true) setStatus((previous) => ({ ...previous, loading: true, error: undefined }));
    try {
      const response = await fetch(`/api/campaigns/${encodeURIComponent(campaignId)}/tools`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        // Only an explicit true: event handlers pass their event.
        body: JSON.stringify(fresh === true ? { fresh: true } : {}), signal: controller.signal,
      });
      if (!response.ok) throw new Error("tools");
      const data: CampaignToolConnections = await response.json();
      if (!controller.signal.aborted) setStatus({ data, loading: false });
    } catch {
      // A quiet look that failed is tried again, and what the page shows stays.
      if (!controller.signal.aborted) setStatus((previous) => ({ ...previous, loading: false, ...(quiet !== true && { error: failure }) }));
    }
  }, [campaignId, failure]);

  useEffect(() => {
    const timer = checked.current ? undefined : setTimeout(() => void refresh(), 0);
    const again = () => {
      if (document.hidden) return;
      const fresh = signingIn.current;
      signingIn.current = false;
      void refresh(fresh);
    };
    document.addEventListener("visibilitychange", again);
    return () => { clearTimeout(timer); current.current?.abort(); document.removeEventListener("visibilitychange", again); };
  }, [refresh]);

  const starting = !status.loading && Boolean(status.data?.integrations?.some(appStarting));
  useEffect(() => {
    if (!starting) return;
    const timer = setTimeout(() => {
      if (!document.hidden) void refresh(false, true);
    }, startingMs);
    return () => clearTimeout(timer);
    // Every answer sets a new status, which plans the next look.
  }, [starting, status, refresh]);

  const expectSignIn = useCallback(() => { signingIn.current = true; }, []);
  return { status, refresh, expectSignIn };
}
