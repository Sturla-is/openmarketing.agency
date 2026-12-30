import { setTimeout as wait } from 'node:timers/promises';

/** Does it, and when it fails, does it again until `ms` are over. Then it fails with the last error. */
export async function again<T>(action: () => Promise<T>, { ms, pause = 3_000, stopped }: { ms: number; pause?: number; stopped: AbortSignal }): Promise<T> {
  for (const end = performance.now() + ms; ;) {
    stopped.throwIfAborted();
    try { return await action(); } catch (error) {
      if (performance.now() + pause > end) throw error;
      await wait(pause, undefined, { signal: stopped });
    }
  }
}
