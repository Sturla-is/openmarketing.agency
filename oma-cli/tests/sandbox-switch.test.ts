import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveHostAppManager, type AppManagerBackend } from '../src/host-app-manager';
import { readSandboxSetting, setSandboxEnabled } from '../src/sandbox-setting';
import { createSandboxControl, runQueuedSandbox } from '../src/sandbox-switch';

async function fixture(use: (dir: string, oma: string) => Promise<void>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-switch-'))), oma = join(dir, '.oma');
  mkdirSync(oma, { mode: 0o700 });
  const quiet = [spyOn(console, 'error').mockImplementation(() => {}), spyOn(console, 'log').mockImplementation(() => {})];
  try { await use(dir, oma); }
  finally { process.exitCode = 0; for (const mock of quiet) mock.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
}
const control = (dir: string, options = {}) => createSandboxControl(dir, { ready: () => true, launch: async () => {}, ...options });

test('one change at a time, and only while OMA is ready', () => fixture(async (dir, oma) => {
  await expect(control(dir, { ready: () => false }).set(true)).rejects.toThrow('busy');
  await expect(control(dir, { launch: async () => { throw new Error('no'); } }).set(true)).rejects.toThrow('unavailable');
  expect(control(dir).operation()).toBeNull();
  await control(dir).set(true);
  expect(control(dir).operation()).toMatchObject({ enabled: true, state: 'queued', stage: 'checking' });
  await expect(control(dir).set(false)).rejects.toThrow('busy');
  expect(existsSync(join(oma, 'session-sandbox.json'))).toBe(false); // The worker writes it, after its checks.
}));

test('the worker checks, saves and restarts, and a check that fails restarts nothing', () => fixture(async (dir, oma) => {
  const steps: string[] = [];
  const run = (enable: () => Promise<string | undefined>) => runQueuedSandbox(dir, { enable, restart: async () => { steps.push(`restart ${readSandboxSetting(oma).enabled}`); } });
  await control(dir).set(true);
  await run(async () => { throw new Error('Docker 27.1 is too old for the sandbox.'); });
  expect(control(dir).operation()).toMatchObject({ enabled: true, state: 'failed', message: 'Docker 27.1 is too old for the sandbox.' });
  expect(steps).toEqual([]);

  await control(dir).set(true);
  await run(async () => { await setSandboxEnabled(oma, true); return 'These routes drop every event: stripe.'; });
  expect(control(dir).operation()).toMatchObject({ state: 'done', stage: 'restarting', message: 'These routes drop every event: stripe.' });
  await control(dir).set(false);
  await run(async () => { throw new Error('not asked'); });
  expect(control(dir).operation()).toMatchObject({ enabled: false, state: 'done' });
  expect(steps).toEqual(['restart true', 'restart false']);
}));

test.each([undefined, true])('agents that do not start again get the old setting back (%p)', before => fixture(async (dir, oma) => {
  await setSandboxEnabled(oma, before);
  await control(dir).set(false);
  const seen: (boolean | undefined)[] = [];
  await runQueuedSandbox(dir, { enable: async () => undefined, restart: async () => {
    seen.push(readSandboxSetting(oma).enabled);
    if (seen.length === 1) throw new Error('private detail');
  } });
  expect(seen).toEqual([false, before]);
  const { state, message } = control(dir).operation()!;
  expect([state, message]).toEqual(['failed', expect.stringContaining('OMA took it back')]);
  expect(message).not.toContain('private detail');
  await control(dir).set(false);
  await runQueuedSandbox(dir, { enable: async () => undefined, restart: async () => { throw new Error('x'); } });
  expect(control(dir).operation()?.message).toContain('Run oma doctor');
}));

test('the Console can switch it only where the host allows that, and the broker never can', () => fixture(async dir => {
  const operator = 'a'.repeat(64), reader = 'b'.repeat(64), broker = 'c'.repeat(64);
  let policy: Record<string, boolean> = { 'settings.sandbox': true };
  const serve = (sandboxSwitch?: ReturnType<typeof control>) => serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: reader, adapter: {} as AppManagerBackend,
    sandbox: () => ({ enabled: true }), sandboxSwitch, consolePolicy: () => policy,
    broker: { key: broker, service: { running: () => false, waitFor() {}, async close() {} } as never } });
  const server = serve(control(dir)), checkout = serve();
  const call = async (key: string, body?: object, port = server.port) => {
    const response = await fetch(`http://127.0.0.1:${port}/sandbox`, { method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    return [response.status, await response.json()] as const;
  };
  try {
    for (const key of [reader, broker]) expect((await call(key, { enabled: false }))[0]).toBe(403);
    expect(await call(operator)).toEqual([200, { enabled: true, editable: true, operation: null }]);
    for (const bad of [{}, { enabled: 'no' }, { enabled: false, more: 1 }]) expect((await call(operator, bad))[0]).toBe(400);
    for (policy of [{}, { 'settings.sandbox': false }]) {
      expect((await call(operator, { enabled: false }))[0]).toBe(403);
      expect((await call(operator))[1]).toMatchObject({ editable: false });
    }
    policy = { 'settings.sandbox': true };
    expect(await call(operator, { enabled: false })).toEqual([202, expect.objectContaining({ editable: true, operation: expect.objectContaining({ enabled: false, state: 'queued' }) })]);
    expect((await call(operator, { enabled: true }))[0]).toBe(429);
    expect(await call(operator, undefined, checkout.port)).toEqual([200, { enabled: true, editable: false, operation: null }]);
    expect((await call(operator, { enabled: false }, checkout.port))[0]).toBe(404);
  } finally { await server.close(); await checkout.close(); }
}));
