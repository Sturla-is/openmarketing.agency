/** What Approvals does with an answer about the publisher's browser, and how Done ends its window in OMA Desktop. */

import { IN_APP } from "@/lib/publications/live-browser";

const GONE = 410, OWN_CHROME = 409;
// The browser still starts, or a page is on its way between the background and the window.
const PASSING = [503, 504];

export type StepResult = { message?: string; error?: string };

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

/** Done: first the window goes, because nobody can ask for that once the step is over. The second time the step ends anyway. */
export async function endWindow(ask: (open: boolean) => Promise<boolean>, last: StepResult, finish: () => Promise<StepResult>): Promise<StepResult> {
  if (!await ask(false) && last.error !== UNTOLD) return { error: UNTOLD };
  return finish();
}
