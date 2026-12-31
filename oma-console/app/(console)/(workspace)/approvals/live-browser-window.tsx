/** The publisher's browser in OMA Desktop: a normal window on the person's own computer. Here is only the button and the question. */

"use client";

import { useEffect } from "react";
import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";
import { Cushion } from "@/components/design-system";
import { unopened } from "./browser-view";
import type { useBrowserWindow } from "./use-browser-window";

// How often the window is looked for: while it opens, which takes a few seconds, and once it is there.
const OPENING_CHECK_MS = 1000;
const CHECK_MS = 5000;

/** Why there is no answer: the real reason when it will not pass by itself, else only that OMA goes on. */
export function NoAnswer({ problem, silent }: Pick<ReturnType<typeof useBrowserWindow>, "problem" | "silent">) {
  if (problem) return <p role="alert" className="ds-problem">{problem}</p>;
  return silent && <p className="live-browser-hint" role="status">The browser doesn’t answer yet. OMA keeps trying.</p>;
}

export function WindowStep({ window: { shown, opened, silent, problem, setShown, ask }, paused }: {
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
    if (!await ask(true)) setShown(unopened(from));
  }

  return <>
    <p className="live-browser-hint" role="status">{state === "closing" ? "Putting the window away…" : busy ? "Opening the window…"
      : opened ? "Did you finish in the window?" : "This opens in its own window. Come back here when you are done."}</p>
    {(problem || !shown.failed) && <NoAnswer problem={problem} silent={silent} />}
    {shown.failed && !busy && !problem && <p role="alert" className="ds-problem">The window didn’t open. Try again.</p>}
    <Cushion tone={opened ? undefined : "navy"} size="control" type="button" disabled={busy || paused} onClick={() => void open(shown)}>
      {opened ? "Show the window" : "Open the window"}</Cushion>
  </>;
}
