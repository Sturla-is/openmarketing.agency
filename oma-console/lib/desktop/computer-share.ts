/** How much of the owner's computer OMA's big tasks may use: the choices in Settings, and saving one. */

export const computerShares = [
  { percent: 25, label: "A quarter", line: "Your computer stays quieter" },
  { percent: 50, label: "Half", line: "The normal choice" },
  { percent: 75, label: "Most of it", line: "Videos are ready sooner" },
  { percent: 100, label: "All of it", line: "Videos are ready soonest" },
];

export type ShareChoice = { percent: number; state: "saving" | "saved" | "failed" };

/**
 * Saves each choice the moment it is made, one at a time: with the arrow keys an owner goes through several, and the last
 * one has to stay. `show` gets what the choice is now; one that couldn't be saved goes back to the saved one.
 */
export function choiceSaver(saved: number, save: (percent: number) => Promise<boolean>, show: (choice: ShareChoice) => void) {
  let wanted = saved, saving = false;
  return async (percent: number) => {
    wanted = percent;
    show({ percent, state: "saving" });
    if (saving) return;
    saving = true;
    for (;;) {
      const asked = wanted, ok = await save(asked).catch(() => false);
      if (ok) saved = asked;
      if (wanted !== asked) continue;
      saving = false;
      return show({ percent: saved, state: ok ? "saved" : "failed" });
    }
  };
}
