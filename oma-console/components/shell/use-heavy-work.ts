"use client";

/**
 * What the desktop app works hard on now, and the owner's Pause, Resume and Start now. It asks every few seconds while
 * there is such work, less often otherwise, and not at all while the window is hidden.
 */

import { useCallback, useEffect, useState } from "react";

import { DESKTOP_ACTIVITY_PATH, type HeavyWorkRequest, type HeavyWorkStatus } from "@/lib/desktop/heavy-work";

const busy = 2_000, quiet = 8_000;

async function ask(request?: HeavyWorkRequest): Promise<HeavyWorkStatus | undefined> {
  const response = await fetch(DESKTOP_ACTIVITY_PATH, { cache: "no-store", credentials: "same-origin", redirect: "error", ...(request && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  }) }).catch(() => undefined);
  return response?.ok ? await response.json().catch(() => undefined) as HeavyWorkStatus | undefined : undefined;
}

export function useHeavyWork() {
  const [status, setStatus] = useState<HeavyWorkStatus>();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const any = Boolean(status?.items.length);

  useEffect(() => {
    if (sending) return;
    let stale = false;
    // No answer keeps the last one: the Console may be starting again.
    const read = () => {
      if (document.visibilityState !== "visible") return;
      void ask().then((answer) => { if (!stale && answer) setStatus(answer); });
    };
    read();
    const timer = window.setInterval(read, any ? busy : quiet);
    document.addEventListener("visibilitychange", read);
    return () => { stale = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", read); };
  }, [any, sending]);

  const send = useCallback(async (request: HeavyWorkRequest) => {
    setSending(true);
    setFailed(false);
    const answer = await ask(request);
    if (answer) setStatus(answer);
    setFailed(!answer);
    setSending(false);
  }, []);

  return { status, sending, failed, send };
}
