/** Electron has the same events for a Mac and Windows. */
import type { PowerMonitor } from 'electron';
import type { PowerChange, Unsubscribe } from './types';

const events = { battery: 'on-battery', 'plugged-in': 'on-ac', sleep: 'suspend', wake: 'resume' } as const satisfies Record<PowerChange, string>;

export function powerEvents(monitor: PowerMonitor, use: (change: PowerChange) => void): Unsubscribe {
  const added = (Object.keys(events) as PowerChange[]).map(change => {
    const listener = () => use(change);
    monitor.on(events[change] as 'suspend', listener);
    return () => { monitor.off(events[change] as 'suspend', listener); };
  });
  return () => { for (const remove of added) remove(); };
}
