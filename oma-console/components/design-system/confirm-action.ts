/**
 * Asks before something that is hard to take back, in the Console's own dialog in place of the browser's `confirm`:
 *
 *   if (!(await confirmAction({ title: "Revoke this key?", yes: "Revoke key" }))) return;
 *
 * ConfirmDialog, in the root layout, draws the question. One is open at a time.
 */

export type Question = {
  /** What is about to happen, as a question. */
  title: string;
  /** What that means, in a line under it. */
  about?: string;
  /** The button that goes ahead, named after what it does: "Revoke key", never "OK". */
  yes: string;
  /** The button that leaves things as they are: "Cancel", or "Keep it" where cancelling is what the question is about. */
  no?: string;
  /** It removes or stops something, so the button that goes ahead is red. */
  danger?: boolean;
};

export type AskedQuestion = Question & { answer: (yes: boolean) => void };

let asked: AskedQuestion | undefined;
const watchers = new Set<() => void>();

function show(next: AskedQuestion | undefined) {
  asked = next;
  for (const changed of watchers) changed();
}

export const currentQuestion = () => asked;

export function watchQuestion(changed: () => void) {
  watchers.add(changed);
  return () => { watchers.delete(changed); };
}

/** Whether the person chose to go ahead. Closing the dialog any other way is a no. */
export function confirmAction(question: Question): Promise<boolean> {
  asked?.answer(false);
  // Nobody can agree to what nothing shows them.
  if (!watchers.size) return Promise.resolve(false);
  return new Promise((resolve) => {
    const mine: AskedQuestion = { ...question, answer: (yes) => {
      if (asked !== mine) return;
      show(undefined);
      resolve(yes);
    } };
    show(mine);
  });
}
