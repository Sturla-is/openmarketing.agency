/** Asks OMA about the publisher's browser window in OMA Desktop, opens it, and ends the person's part in it. */

"use client";

import { useCallback, useState } from "react";
import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";

const GONE = 410;

/**
 * `shown` stays undefined where the browser has no window of its own: on a server. `opened`: the person had it open from here.
 * `inApp`: this is OMA Desktop, also when its browser hasn't answered yet. `silent`: it doesn't answer, not just once.
 */
export function useBrowserWindow(path: string, onGone: () => void) {
  const [shown, setShown] = useState<LiveBrowserWindow>();
  const [opened, setOpened] = useState(false);
  const [misses, setMisses] = useState(0);
  if (shown?.state === "open" && !opened) setOpened(true);
  /** Takes an answer about the window, or undefined when there was none. */
  const heard = useCallback((body?: LiveBrowserWindow) => {
    if (body) setShown(body);
    setMisses((before) => body ? 0 : before + 1);
  }, []);
  /** Asks for the window's state, or first opens it or ends the person's part in it. False when that didn't work. */
  const ask = useCallback(async (open?: boolean) => {
    const response = await (open === undefined ? fetch(`${path}/screen`, { cache: "no-store" })
      : fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "window", open }) }))
      .catch(() => undefined);
    if (response?.status === GONE) onGone();
    const body = response?.ok ? await response.json().catch(() => ({})) : {};
    heard(body.mode === "window" ? body as LiveBrowserWindow : undefined);
    return body.mode === "window";
  }, [path, onGone, heard]);
  return { shown, opened, setShown, heard, ask, inApp: !!shown || misses > 0, silent: misses > 1 };
}
