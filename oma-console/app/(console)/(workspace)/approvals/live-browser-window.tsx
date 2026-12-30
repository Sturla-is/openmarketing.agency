/** The publisher's browser in OMA Desktop: a normal window on the person's own computer. Here is only the button and the question. */

"use client";

import { useCallback, useEffect, useState } from "react";
import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";
import { Cushion } from "@/components/design-system";

// How often the window is looked for: while it opens, which takes a few seconds, and once it is there.
const OPENING_CHECK_MS = 1000;
const CHECK_MS = 5000;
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

export function WindowStep({ window: { shown, opened, setShown, ask }, paused }: {
  window: ReturnType<typeof useBrowserWindow>;
  /** Done is on its way: nobody may ask about the step meanwhile. */
  paused: boolean;
}) {
  const state = shown?.state, busy = state === "opening" || state === "closing";
  // The person may close the window, and its page may go away.
  useEffect(() => {
    if (!state || paused) return;
    const timer = window.setInterval(() => { if (!document.hidden) void ask(); }, busy ? OPENING_CHECK_MS : CHECK_MS);
    return () => window.clearInterval(timer);
  }, [state, busy, paused, ask]);
  if (!shown) return null;

  async function open(from: LiveBrowserWindow) {
    setShown({ ...from, state: "opening", failed: false });
    if (!await ask(true)) setShown({ ...from, state: "closed", failed: true });
  }

  return <>
    <p className="live-browser-hint" role="status">{busy ? "Opening the window…"
      : opened ? "Did you finish in the window?" : "This opens in its own window. Come back here when you are done."}</p>
    {shown.failed && !busy && <p role="alert" className="ds-problem">The window didn’t open. Try again.</p>}
    <Cushion tone={opened ? undefined : "navy"} size="control" type="button" disabled={busy || paused} onClick={() => void open(shown)}>
      {opened ? "Show the window" : "Open the window"}</Cushion>
  </>;
}
