/** Small JSON files that several processes read: always whole, always private, and a broken one counts as missing. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function readJson<T>(path: string, fallback: T): T {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return value === null || typeof value !== 'object' ? fallback : value as T;
  } catch { return fallback; }
}

export function writeJson(path: string, value: unknown) { replace(path, value, () => true); }

const text = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };

/** For a file that another process changes too: when it changed while this made the new one, this starts again from what is there then. */
export function changeJson<T>(path: string, fallback: T, change: (now: T) => T) {
  for (let left = 10; left > 0; left--) {
    const before = text(path);
    if (replace(path, change(readJson(path, fallback)), () => left === 1 || text(path) === before)) return;
  }
}

/** Windows refuses this while another process has the old file open, which is only for a moment: they all read it whole and close it. */
function putInPlace(next: string, path: string) {
  for (let left = process.platform === 'win32' ? 50 : 0; ; left--) {
    try { renameSync(next, path); return; } catch (error) {
      if (!left || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}

function replace(path: string, value: unknown, still: () => boolean) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${randomUUID()}`;
  try {
    writeFileSync(next, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
    if (!still()) return false;
    putInPlace(next, path);
    return true;
  } finally { rmSync(next, { force: true }); }
}
