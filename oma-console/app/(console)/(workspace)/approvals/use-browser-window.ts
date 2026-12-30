/** Asks OMA about the publisher's browser window in OMA Desktop, opens it, and ends the person's part in it. */

"use client";

import { useCallback, useState } from "react";
import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";

const GONE = 410;

/** `shown` stays undefined where the browser has no window of its own: on a server. `opened`: the person had it open from here. */
export function useBrowserWindow(path: string, onGone: () => void) {
  const [shown, setShown] = useState<LiveBrowserWindow>();
  const [opened, setOpened] = useState(false);
  if (shown?.state === "open" && !opened) setOpened(true);
  /** Asks for the window's state, or first opens it or ends the person's part in it. False when that didn't work. */
  const ask = useCallback(async (open?: boolean) => {
    const response = await (open === undefined ? fetch(`${path}/screen`, { cache: "no-store" })
      : fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "window", open }) }))
      .catch(() => undefined);
    if (response?.status === GONE) onGone();
    const body = response?.ok ? await response.json().catch(() => ({})) : {};
    if (body.mode !== "window") return false;
    setShown(body as LiveBrowserWindow);
    return true;
  }, [path, onGone]);
  return { shown, opened, setShown, ask };
}
