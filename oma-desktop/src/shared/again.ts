import { setTimeout as wait } from 'node:timers/promises';

/** Does it, and when it fails, does it again until `ms` are over or another try isn't `useful`. Then it fails with the last error. */
export async function again<T>(action: () => Promise<T>, { ms, pause = 3_000, stopped, useful = async () => true }: {
  ms: number; pause?: number; stopped: AbortSignal; useful?(): Promise<boolean>;
}): Promise<T> {
  for (const end = performance.now() + ms; ;) {
    stopped.throwIfAborted();
    try { return await action(); } catch (error) {
      if (performance.now() + pause > end || !await useful()) throw error;
      await wait(pause, undefined, { signal: stopped });
    }
  }
}
