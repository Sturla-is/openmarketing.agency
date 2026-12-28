import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSandboxSetting, setSandboxEnabled } from '../src/sandbox-setting';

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

test('a damaged or unsafe setting is an error, never "off", and the switch repairs it', () => withOma(async (oma, file) => {
  for (const text of ['', '{"enabled": "yes"}', '{"enabled": true, "more": 1}', 'x'.repeat(2000)]) {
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
