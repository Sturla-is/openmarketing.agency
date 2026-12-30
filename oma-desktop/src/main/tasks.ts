/** The heavy work in the menu bar: read from `activity.json`, held or let go through `control.json` (the shared contract). */
import { readJson, writeJson } from '../shared/files';
import type { HeavyTask } from '../platform/types';
import type { Layout } from '../shared/layout';

type Control = { paused?: boolean; startNow?: string[] };
const states = new Set(['running', 'paused', 'waiting']);

export function readTasks(at: Layout): { tasks: HeavyTask[]; paused: boolean } {
  const { items } = readJson<{ items?: unknown }>(at.file('activity'), {}), tasks: HeavyTask[] = [];
  for (const item of Array.isArray(items) ? items as Partial<HeavyTask>[] : []) {
    if (typeof item?.id !== 'string' || typeof item.title !== 'string' || !states.has(item.state!)) continue;
    tasks.push({ id: item.id, title: item.title, state: item.state!, reason: typeof item.reason === 'string' ? item.reason : null,
      progress: typeof item.progress === 'number' ? item.progress : null });
  }
  return { tasks, paused: readJson<Control>(at.file('control'), {}).paused === true };
}

/** The Console writes this file too, so each change starts from what is there now, and keeps what the app doesn't know. */
function change(at: Layout, use: (now: { paused: boolean; startNow: string[] }) => Control) {
  const current = readJson<Control>(at.file('control'), {}), { paused, startNow } = current;
  const now = { paused: paused === true, startNow: Array.isArray(startNow) ? startNow.filter(id => typeof id === 'string') : [] };
  writeJson(at.file('control'), { ...current, ...now, ...use(now) });
}
export const setPaused = (at: Layout, paused: boolean) => change(at, () => ({ paused }));
export const startNow = (at: Layout, id: string) => change(at, now => ({ startNow: [...new Set([...now.startNow, id])] }));
