/** Asks OMA about the publisher's browser window in OMA Desktop, opens it, and ends the person's part in it. */

"use client";

import { useCallback, useState } from "react";
import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";
import { answersInTurn, lastingProblem } from "./browser-view";

const GONE = 410;

/**
 * `shown` stays undefined where the browser has no window of its own: on a server. `opened`: the person had it open from here.
 * `inApp`: this is OMA Desktop, also when its browser hasn't answered yet. `silent`: it doesn't answer, not just once.
 * `problem`: why it doesn't, when that will not pass by itself.
 */
export function useBrowserWindow(path: string, onGone: () => void) {
  const [shown, setShown] = useState<LiveBrowserWindow>();
  const [opened, setOpened] = useState(false);
  const [misses, setMisses] = useState(0);
  const [problem, setProblem] = useState("");
  const [turns] = useState(answersInTurn);
  if (shown?.state === "open" && !opened) setOpened(true);
  /** Takes an answer about the window, or undefined when there was none, with the problem if that will not pass. */
  const heard = useCallback((body?: LiveBrowserWindow, why = "") => {
    if (body) setShown(body);
    setProblem(why);
    setMisses((before) => body ? 0 : before + 1);
  }, []);
  /** Asks for the window's state, or first opens it or ends the person's part in it. False when that didn't work. */
  const ask = useCallback(async (open?: boolean) => {
    const counts = open === undefined ? turns.look() : undefined, answered = counts ? undefined : turns.press();
    const response = await (open === undefined ? fetch(`${path}/screen`, { cache: "no-store" })
      : fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "window", open }) }))
      .catch(() => undefined);
    const body = await response?.json().catch(() => ({})) ?? {};
    const there = !!response?.ok && body.mode === "window";
    answered?.();
    if (counts && !counts()) return there;
    if (response?.status === GONE) onGone();
    heard(there ? body as LiveBrowserWindow : undefined, lastingProblem(response, body));
    return there;
  }, [path, onGone, heard, turns]);
  return { shown, opened, setShown, heard, ask, inApp: !!shown || misses > 0, silent: misses > 1, problem };
}
