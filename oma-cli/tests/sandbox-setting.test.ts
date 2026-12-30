import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMemory } from '../src/sandbox-command';
import { readSandboxSetting, setSandboxEnabled, setSandboxMemory } from '../src/sandbox-setting';

async function withOma(use: (oma: string, file: string) => Promise<void>) {
  const oma = mkdtempSync(join(tmpdir(), 'oma-sandbox-'));
  try { await use(oma, join(oma, 'session-sandbox.json')); } finally { rmSync(oma, { recursive: true, force: true }); }
}

test('without a choice the release decides, and the choice is kept in a private file', () => withOma(async (oma, file) => {
  expect(readSandboxSetting(oma)).toEqual({});
  expect(await setSandboxEnabled(oma, true)).toEqual({ enabled: true });
  expect(readSandboxSetting(oma)).toEqual({ enabled: true });
  expect(statSync(file).mode & 0o777).toBe(0o600);
  await setSandboxEnabled(oma, false);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ enabled: false });
  await setSandboxEnabled(oma, undefined);
  expect(readSandboxSetting(oma)).toEqual({});
}));

test('the memory limit and the switch are kept apart', () => withOma(async (oma, file) => {
  await setSandboxMemory(oma, 6144);
  expect(readSandboxSetting(oma)).toEqual({ memory_mb: 6144 }); // Still no choice of on or off.
  await setSandboxEnabled(oma, false);
  expect(readSandboxSetting(oma)).toEqual({ enabled: false, memory_mb: 6144 });
  await setSandboxEnabled(oma, undefined);
  expect(readSandboxSetting(oma)).toEqual({ memory_mb: 6144 });
  await setSandboxMemory(oma, undefined);
  expect(existsSync(file)).toBe(false);
  // A damaged file may have said "off", so only the switch replaces it.
  writeFileSync(file, 'damaged', { mode: 0o600 });
  await expect(setSandboxMemory(oma, 6144)).rejects.toThrow('Invalid sandbox setting');
  expect(readFileSync(file, 'utf8')).toBe('damaged');
}));

test('a memory size needs a unit, and leaves room beside the shared memory', () => {
  expect(['6g', '6GB', '1.5g', '3072m', '3072MB'].map(parseMemory)).toEqual([6144, 6144, 1536, 3072, 3072]);
  for (const bad of ['', '6', '-6g', '6t', '6 g', '0x6g', 'lots']) expect(() => parseMemory(bad)).toThrow('such as 6g');
  for (const small of ['0g', '1g', '1535m']) expect(() => parseMemory(small)).toThrow('at least 1536 MB');
});

test('a damaged or unsafe setting is an error, never "off", and the switch repairs it', () => withOma(async (oma, file) => {
  for (const text of ['', '{"enabled": "yes"}', '{"enabled": true, "more": 1}', '{"memory_mb": 12}', '{"memory_mb": "6g"}', 'x'.repeat(2000)]) {
    writeFileSync(file, text, { mode: 0o600 });
    expect(() => readSandboxSetting(oma)).toThrow('sandbox setting');
  }
  writeFileSync(file, '{"enabled": false}');
  chmodSync(file, 0o666);
  expect(() => readSandboxSetting(oma)).toThrow('Unsafe');
  rmSync(file);
  writeFileSync(join(oma, 'other'), '{"enabled": false}', { mode: 0o600 });
  symlinkSync('other', file);
  expect(() => readSandboxSetting(oma)).toThrow('Cannot open');
  await setSandboxEnabled(oma, true);
  expect(readSandboxSetting(oma)).toEqual({ enabled: true });
}));
