/** How full the Mac's battery is. Electron only says whether the Mac runs on it. */
import { execFile } from 'node:child_process';

/** From `pmset -g batt`: ` -InternalBattery-0 (id=1234)	89%; discharging; 3:35 remaining`. */
export function percentOf(text: string): number | null {
  const found = /InternalBattery\S*[^\n]*?\s(\d{1,3})%/.exec(text), percent = Number(found?.[1]);
  return found && percent <= 100 ? percent : null;
}

export const batteryPercent = () => new Promise<number | null>(resolve => {
  execFile('/usr/bin/pmset', ['-g', 'batt'], { env: { LANG: 'C' }, timeout: 3_000 }, (error, text) => resolve(error ? null : percentOf(text)));
});
