/** What Approvals does with the first answer about the publisher's browser, and how Done ends its window in OMA Desktop. */

/** The header on each answer about the browser in OMA Desktop, also on a failed one. A server never sends it. */
export const IN_APP = "X-OMA-Desktop";
const GONE = 410, OWN_CHROME = 409;

export type StepResult = { message?: string; error?: string };

/**
 * How the person gets the browser. In OMA Desktop a failure passes: the browser still starts, or a page is on its way
 * between the background and the window. So it is asked `again`, and never becomes the picture that a server shows.
 */
export function browserView(response: Response | undefined, body: { mode?: unknown; password?: unknown }): "window" | "screen" | "picture" | "again" | "gone" {
  if (response?.ok && body.mode === "window") return "window";
  if (response?.ok && typeof body.password === "string") return "screen";
  if (!response?.headers.has(IN_APP) || response.status === OWN_CHROME) return "picture";
  return response.status === GONE ? "gone" : "again";
}

const UNTOLD = "OMA couldn’t put the window away. Press Done again.";

/** Done: first the window goes, because nobody can ask for that once the step is over. The second time the step ends anyway. */
export async function endWindow(ask: (open: boolean) => Promise<boolean>, last: StepResult, finish: () => Promise<StepResult>): Promise<StepResult> {
  if (!await ask(false) && last.error !== UNTOLD) return { error: UNTOLD };
  return finish();
}
