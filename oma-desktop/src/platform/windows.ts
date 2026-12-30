/** Windows comes later. Each part says so by itself, and WINDOWS.md has the list of what it needs. */
import type { Platform } from './types';

export class NotBuiltYet extends Error {
  constructor(what: string) { super(`OMA for Windows is not built yet: ${what}.`); }
}
const later = (what: string) => (): never => { throw new NotBuiltYet(what); };

export const windows = (): Platform => ({
  files: { dataDir: later('the folder for its files') },
  sandbox: { find: () => ({ missing: new NotBuiltYet('the isolation of agents\' commands').message }) },
  processes: { background: later('process priority'), stopLeftovers: later('stopping its processes') },
  login: { isOn: later('start at login'), set: later('start at login'), startedAtLogin: later('start at login') },
  menuBar: { show: later('the icon beside the clock') },
  power: { onBattery: later('battery and sleep'), batteryPercent: later('battery and sleep'), onChange: later('battery and sleep') },
  windowShown: later('the window'),
});
