/** Tells the agents about battery, sleep and internet: `power.json` of the shared contract. */
import { writeJson } from '../shared/files';
import type { PowerSource } from '../platform/types';

export type PowerState = { onBattery: boolean; batteryPercent: number | null; asleep: boolean; resumedAt: string | null; online: boolean };

export function watchPower({ file, source, online, everyMs = 10_000, now = () => new Date() }: {
  file: string; source: PowerSource; online(): boolean; everyMs?: number; now?: () => Date;
}) {
  let asked = 0;
  let state: PowerState = { onBattery: source.onBattery(), batteryPercent: null, asleep: false, resumedAt: null, online: online() };
  writeJson(file, state);
  const set = (change: Partial<PowerState>) => {
    const next = { ...state, ...change };
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    writeJson(file, state);
  };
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
