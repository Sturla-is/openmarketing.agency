/** Tells the agents about battery, sleep and internet: `power.json` of the shared contract. */
import { writeJson } from '../shared/files';
import type { PowerSource } from '../platform/types';

export type PowerState = { onBattery: boolean; asleep: boolean; resumedAt: string | null; online: boolean };

export function watchPower({ file, source, online, everyMs = 10_000, now = () => new Date() }: {
  file: string; source: PowerSource; online(): boolean; everyMs?: number; now?: () => Date;
}) {
  let state: PowerState = { onBattery: source.onBattery(), asleep: false, resumedAt: null, online: online() };
  writeJson(file, state);
  const set = (change: Partial<PowerState>) => {
    const next = { ...state, ...change };
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    writeJson(file, state);
  };
  const remove = source.onChange(change => {
    if (change === 'sleep') set({ asleep: true });
    // The plug may have moved while the computer slept.
    else if (change === 'wake') set({ asleep: false, resumedAt: now().toISOString(), onBattery: source.onBattery(), online: online() });
    else set({ onBattery: change === 'battery' });
  });
  // The system has no event for this.
  const timer = setInterval(() => set({ online: online(), onBattery: source.onBattery() }), everyMs);
  return { state: () => state, stop() { clearInterval(timer); remove(); } };
}
