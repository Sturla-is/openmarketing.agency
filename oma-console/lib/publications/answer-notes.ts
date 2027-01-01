/**
 * What the Console tells an agent when a person only presses a button on its card ("Skip", "Done", "Try again"), and how
 * the same answer reads to people in History. The agent acts on the first words, so they stay as they are; only the
 * second are written for a person.
 */

import { skippedForm } from "./block-questions";

/** "Skip" on a card that has no form: the agent carries on without an answer. */
export const skippedAsk = "Skip this for now and carry on without it.";
/** "Done" for a step only the person could do. */
export const stepDone = "Done.";
/** "Try again" for a paused run, without saying what to change. */
export const tryAgain = "Try again from where the last run stopped.";
/** The person did their step in the publisher's browser. */
export const browserDone = "Done in the browser: the check is solved. Carry on from the page as it is now.";
/** The publisher's page closed before the person got to it. The card says this by itself, to have the page opened again. */
export const pageClosed = "The tab closed before I got to it. Open the page again, fill it up to the check, and ask me again "
  + "with browser-step.";

/** What OMA does after a skip. The row above it already says who skipped what. */
const skips = new Map([
  [skippedForm, "OMA carried on without the answers."],
  [skippedAsk, "OMA carried on without it."],
]);

/** Whether the person passed on what the card asked, rather than answering it. */
export const passedOn = (answer: string) => skips.has(answer.trim());

/** What the person did, after their "You" or "They". */
const did = new Map([
  [stepDone, "said it’s done."],
  [tryAgain, "asked OMA to try again."],
  [browserDone, "did the step in the browser."],
]);

// A form's answer names where its files are saved, for the agent: "2 files saved in /…/: <id>/a.jpg, <id>/b.mov".
const filesSaved = /\b(\d+ files?) saved(?: in \/[^\n]*?\/)?: ([^\n;]*)/g;
const savedAt = /[^\s,]*\/(?=[^/,]*(?:,|$))/g;

/** An answer as History shows it: in words for the owner when the Console wrote it, else what the person picked or typed. */
export function answerInWords(answer: string, byViewer: boolean) {
  const note = answer.trim();
  if (note === pageClosed) return "The page had closed, so OMA opened it again.";
  const skipped = skips.get(note);
  if (skipped) return skipped;
  const done = did.get(note);
  if (done) return `${byViewer ? "You" : "They"} ${done}`;
  return note.replace(/^Chose: "([^]*)"$/, "“$1”")
    .replace(filesSaved, (_, count: string, files: string) => `${count}: ${files.replace(savedAt, "")}`);
}

/** Why a draft was skipped, without the "Skip:" that tells the agent's review what kind of answer it is. */
export function skipInWords(reason: string) {
  const why = reason.replace(/^skip:\s*/i, "");
  return why.charAt(0).toUpperCase() + why.slice(1);
}
