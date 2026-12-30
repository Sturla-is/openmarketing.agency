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

export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.${randomUUID()}`;
  try {
    writeFileSync(next, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(next, path);
  } finally { rmSync(next, { force: true }); }
}
