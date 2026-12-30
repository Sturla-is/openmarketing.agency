/** What Approvals does with an answer about the publisher's browser, and how Done ends its window in OMA Desktop. */

import type { LiveBrowserWindow } from "@/lib/server/agent/agent-live-browser";
import { IN_APP } from "@/lib/publications/live-browser";

// OWN_CHROME: the publisher uses the person's own Chrome, which has only the picture. No other failure has this status.
const GONE = 410, OWN_CHROME = 406;
// The browser still starts, or a page is on its way between the background and the window.
const PASSING = [503, 504];

/** `untold`: the window heard nothing of Done. The person knows, so the next press ends the step anyway. */
export type StepResult = { message?: string; error?: string; untold?: boolean };

/**
 * How the person gets the browser. In OMA Desktop a failure never becomes the picture that a server shows: it is asked
 * `again`, also when the problem will not pass by itself, so that the card goes on once the person has dealt with it.
 */
export function browserView(response: Response | undefined, body: { mode?: unknown; password?: unknown }): "window" | "screen" | "picture" | "again" | "gone" {
  if (response?.ok && body.mode === "window") return "window";
  if (response?.ok && typeof body.password === "string") return "screen";
  if (!response?.headers.has(IN_APP) || response.status === OWN_CHROME) return "picture";
  return response.status === GONE ? "gone" : "again";
}

/** The words for a failure that will not pass by itself, such as a sign-in that is over. Empty for one that may. */
export function lastingProblem(response: Response | undefined, body: { mode?: unknown; error?: unknown }) {
  if (!response || response.status === GONE || PASSING.includes(response.status) || response.ok && body.mode === "window") return "";
  return typeof body.error === "string" && body.error ? body.error : "Couldn’t reach the publisher’s browser.";
}

/** Tells which looks at the window still count. One that began before or during a press may bring the state before it. */
export function answersInTurn() {
  let presses = 0, pending = 0;
  return {
    look() {
      const began = presses, quiet = !pending;
      return () => quiet && began === presses;
    },
    press() {
      presses++; pending++;
      return () => { pending--; };
    },
  };
}

const UNTOLD = "OMA couldn’t put the window away. Press Done again.";

/**
 * Done: first the window goes, because nobody can ask for that once the step is over. When that fails, the person hears so
 * once, and only when this card has seen a window (`seen`).
 */
export async function endWindow(ask: (open: boolean) => Promise<boolean>, seen: boolean, last: StepResult, finish: () => Promise<StepResult>): Promise<StepResult> {
  return await ask(false) || !seen || last.untold ? finish() : { error: UNTOLD, untold: true };
}

/** What the card says about Done. A window's lasting `problem` has its own words there already. */
export const stepError = (result: StepResult, problem: string) => result.untold && problem ? undefined : result.error;

/** A press on the window's button came to nothing. A window that was open is still there, so it didn't fail to open. */
export const unopened = (from: LiveBrowserWindow): LiveBrowserWindow => from.state === "closed" ? { ...from, failed: true } : from;

/**
 * Looks at the browser again and again, `every` so many milliseconds, for as long as `look` says so. Returns what ends that:
 * then nobody looks again, also when a look is under way.
 */
export function keepLooking(look: (over: () => boolean) => Promise<boolean>, every: number): () => void {
  let over = false, timer: ReturnType<typeof setTimeout> | undefined;
  const next = async () => { if (await look(() => over) && !over) timer = setTimeout(next, every); };
  void next();
  return () => { over = true; clearTimeout(timer); };
}
