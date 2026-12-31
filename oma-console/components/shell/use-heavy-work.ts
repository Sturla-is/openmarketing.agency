"use client";

/**
 * What the desktop app works hard on now, and the owner's Pause, Resume and Start now. It asks every few seconds while
 * there is such work, less often otherwise, and not at all while the window is hidden.
 */

import { useCallback, useEffect, useState } from "react";

import { DESKTOP_ACTIVITY_PATH, type HeavyWorkRequest, type HeavyWorkStatus } from "@/lib/desktop/heavy-work";

const busy = 2_000, quiet = 8_000;

/** The Console's answer; "gone" when it has nothing for this window, as after signing out; undefined when it didn't answer. */
export async function askHeavyWork(request?: HeavyWorkRequest): Promise<HeavyWorkStatus | "gone" | undefined> {
  const response = await fetch(DESKTOP_ACTIVITY_PATH, { cache: "no-store", credentials: "same-origin", redirect: "error", ...(request && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  }) }).catch(() => undefined);
  // The task ended while the owner pressed: what is true now is the answer.
  if (response?.status === 409 && request) return askHeavyWork();
  if (response?.status === 401 || response?.status === 404) return "gone";
  return response?.ok ? await response.json().catch(() => undefined) as HeavyWorkStatus | undefined : undefined;
}

/** No answer keeps the last one: the Console may be starting again. */
export function nextStatus(last: HeavyWorkStatus | undefined, answer: HeavyWorkStatus | "gone" | undefined) {
  return answer === "gone" ? undefined : answer ?? last;
}

export function useHeavyWork() {
  const [status, setStatus] = useState<HeavyWorkStatus>();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const any = Boolean(status?.items.length);

  // The first look. After it only the clock and coming back to the window ask, not each new answer.
  useEffect(() => {
    if (document.visibilityState === "visible") void askHeavyWork().then((answer) => setStatus((last) => nextStatus(last, answer)));
  }, []);

  useEffect(() => {
    if (sending) return;
    let stale = false;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      void askHeavyWork().then((answer) => { if (!stale) setStatus((last) => nextStatus(last, answer)); });
    };
    const timer = window.setInterval(read, any ? busy : quiet);
    document.addEventListener("visibilitychange", read);
    return () => { stale = true; window.clearInterval(timer); document.removeEventListener("visibilitychange", read); };
  }, [any, sending]);

  // The bar shows what is true now, so an old "That didn’t work" doesn't stay beside it.
  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(() => setFailed(false), 8_000);
    return () => window.clearTimeout(timer);
  }, [failed]);

  const send = useCallback(async (request: HeavyWorkRequest) => {
    setSending(true);
    setFailed(false);
    const answer = await askHeavyWork(request);
    setStatus((last) => nextStatus(last, answer));
    setFailed(!answer);
    setSending(false);
  }, []);

  return { status, sending, failed, send };
}
