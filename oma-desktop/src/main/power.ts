/** Tells the agents about battery, sleep and internet: `power.json` of the shared contract. */
import { writeJson } from '../shared/files';
import type { PowerSource } from '../platform/types';

/** `resumedAt`: when the last break ended, because the computer woke or the internet came back. */
export type PowerState = { onBattery: boolean; batteryPercent: number | null; asleep: boolean; resumedAt: string | null; online: boolean };

export function watchPower({ file, source, online, everyMs = 10_000, now = () => new Date() }: {
  file: string; source: PowerSource; online(): boolean; everyMs?: number; now?: () => Date;
}) {
  let asked = 0, written = '';
  let state: PowerState = { onBattery: false, batteryPercent: null, asleep: false, resumedAt: null, online: online() };
  /** With a full disk, for example, nothing can be written. The next look tries again. */
  const set = (change: Partial<PowerState> = {}) => {
    // In the same write, so that the agents also hear of a break that began and ended between two of their looks.
    const back = change.online && !state.online;
    state = { ...state, ...(back && { resumedAt: now().toISOString() }), ...change };
    const text = JSON.stringify(state);
    if (text === written) return;
    try { writeJson(file, state); written = text; } catch { /* the file is as before */ }
  };
  set(); // Not what an earlier start left there. The battery follows as soon as its level is known.
  /** Both together, so nobody reads "on battery" without its level. A newer answer wins. */
  const look = async (onBattery = source.onBattery()) => {
    const mine = ++asked, percent = onBattery ? await source.batteryPercent().catch(() => null) : null;
    if (mine === asked) set({ onBattery, batteryPercent: percent });
  };
  void look();
  const remove = source.onChange(change => {
    if (change === 'sleep') set({ asleep: true });
    else if (change === 'wake') {
      set({ asleep: false, resumedAt: now().toISOString(), online: online() });
      void look(); // The plug may have moved while the computer slept.
    } else void look(change === 'battery');
  });
  // The system has no event for the internet or the battery's level.
  const timer = setInterval(() => { set({ online: online() }); void look(); }, everyMs);
  return { state: () => state, stop() { asked++; clearInterval(timer); remove(); } };
}
