/** What Next.js calls when the server starts, and for every error it didn't handle. */

import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { setDefaultAutoSelectFamilyAttemptTimeout } = await import("node:net");
    // Node gives each address of a server 250 ms to answer before it tries the next. Where the round trip is longer, as
    // from Asia to the US, every new connection went through all of them first and took two seconds more.
    setDefaultAutoSelectFamilyAttemptTimeout(1_000);
  }
}

/** The error itself still goes to the log and the page as before. */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportServerError } = await import("./lib/server/shared/error-reports");
  // In the background: the person's response doesn't wait for PostHog.
  void reportServerError(error, context).catch(() => {});
};
