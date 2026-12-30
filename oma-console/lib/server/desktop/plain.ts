import { plainWords } from "../../desktop/plain-words";
import { isDesktop } from "../shared/desktop";

/**
 * A message for the owner: as it is on a server, in plain words in the desktop app. `failure` is what was caught, or the
 * status OMA answered with: only without an answer can OMA still be starting. An error without a status is an answer
 * that couldn't be read.
 */
export function plain(text: string, failure?: unknown): string {
  if (!isDesktop()) return text;
  const status = failure instanceof Object && "status" in failure ? failure.status : undefined;
  return plainWords(text, failure === undefined ? undefined : typeof status === "number" ? status : 500);
}
