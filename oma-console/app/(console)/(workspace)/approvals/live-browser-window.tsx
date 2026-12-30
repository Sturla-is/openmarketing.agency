/** The publisher's browser in OMA Desktop: a normal window on the person's own computer. Here is only the button and the question. */

"use client";

import { useEffect } from "react";
import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";
import { Cushion } from "@/components/design-system";
import type { useBrowserWindow } from "./use-browser-window";

// How often the window is looked for: while it opens, which takes a few seconds, and once it is there.
const OPENING_CHECK_MS = 1000;
const CHECK_MS = 5000;

/** While the browser doesn't answer: it still starts, or a page is on its way to the window. */
export function StillAsking() {
  return <p className="live-browser-hint" role="status">The browser doesn’t answer yet. OMA keeps trying.</p>;
}

export function WindowStep({ window: { shown, opened, silent, setShown, ask }, paused }: {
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
    {silent && !shown.failed && <StillAsking />}
    {shown.failed && !busy && <p role="alert" className="ds-problem">The window didn’t open. Try again.</p>}
    <Cushion tone={opened ? undefined : "navy"} size="control" type="button" disabled={busy || paused} onClick={() => void open(shown)}>
      {opened ? "Show the window" : "Open the window"}</Cushion>
  </>;
}
