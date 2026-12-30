/** The service that OMA Desktop starts, up to the point where a real browser would start. */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listen } from '../src/gate.mjs';
import { browserKey, settings } from '../src/settings.mjs';

const starter = fileURLToPath(new URL('../bin/start.mjs', import.meta.url)), mac = { skip: process.platform !== 'darwin' && 'only a Mac runs it so far' };
const freePort = async () => { const probe = createServer(), port = await listen(probe); probe.close(); return port; };

async function environment(more = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-start-'))), program = join(dir, 'browser', 'Camoufox.app', 'Contents', 'MacOS', 'camoufox');
  for (const path of [join(dir, 'camofox'), join(program, '..')]) mkdirSync(path, { recursive: true });
  return { PATH: '/usr/bin:/bin', OMA_DESKTOP: '1', OMA_DESKTOP_DIR: dir, CAMOFOX_URL: `http://127.0.0.1:${await freePort()}`,
    OMA_DESKTOP_CAMOFOX: join(dir, 'camofox'), CAMOUFOX_EXECUTABLE_PATH: program, ...more };
}
async function run(t, env, args = [], input = 'ignore') {
  const child = spawn(process.execPath, [starter, ...args], { env, stdio: [input, 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let said = '', failed = '';
  child.stdout.on('data', (data) => { said += data; }); child.stderr.on('data', (data) => { failed += data; });
  const ended = once(child, 'exit');
  await Promise.race([once(child.stdout, 'data'), ended]);
  return { child, ended, said: () => said, failed: () => failed };
}

test('takes its folders, port and key file from the environment of the app', async () => {
  const found = settings({ OMA_DESKTOP_DIR: '/data', OMA_BROKER_DIR: '/data/.oma/sandbox/run', CAMOFOX_URL: 'http://127.0.0.1:4100', OMA_DESKTOP_CAMOFOX: '/app/camofox',
    CAMOUFOX_EXECUTABLE_PATH: '/data/.oma/camofox/browser/1/Camoufox.app/Contents/MacOS/camoufox', OMA_DESKTOP_NODE: '/app/bin/node', OMA_DESKTOP_RUN: 'mark', COMPOSIO_API_KEY: 'secret' },
  (await import('../src/platform/darwin.mjs')));
  assert.deepEqual(found, { port: 4100, folder: '/data/.oma/camofox', logs: '/data/.oma/logs', keyFile: '/data/.oma/camofox.key', accessFile: '/data/.oma/sandbox/camofox/access.json',
    serverFolder: '/app/camofox', browserFolder: '/data/.oma/camofox/browser/1', node: '/app/bin/node', environment: { OMA_DESKTOP_RUN: 'mark' } });
});

test('refuses an address that others on the network could reach', async () => {
  const env = await environment();
  for (const url of ['http://0.0.0.0:4100', 'http://192.168.1.5:4100', 'http://localhost:4100', 'https://127.0.0.1:4100', 'http://127.0.0.1', 'x', '']) {
    assert.throws(() => settings({ ...env, CAMOFOX_URL: url }), /CAMOFOX_URL/, url);
  }
});

test('makes the key once, for this user only, and a new one when others could read it', async () => {
  const file = join((await environment()).OMA_DESKTOP_DIR, '.oma', 'camofox.key'), first = browserKey(file);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(browserKey(file), first);
  chmodSync(file, 0o644);
  const second = browserKey(file);
  assert.notEqual(second, first);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileSync(file, 'half');
  assert.match(browserKey(file), /^[0-9a-f]{64}$/);
});

test('opens the address at once, starts no browser yet, and ends on SIGTERM', mac, async (t) => {
  const env = await environment(), { child, ended, said, failed } = await run(t, env);
  assert.deepEqual(said().trim().split('\n').map((line) => JSON.parse(line)), [{ event: 'ready', url: env.CAMOFOX_URL }], failed());
  assert.equal((await (await fetch(`${env.CAMOFOX_URL}/health`)).json()).browserRunning, false);
  const key = readFileSync(join(env.OMA_DESKTOP_DIR, '.oma', 'camofox.key'), 'utf8').trim(), headers = { Authorization: `Bearer ${key}` };
  assert.equal((await fetch(`${env.CAMOFOX_URL}/oma/window`)).status, 401);
  assert.deepEqual(await (await fetch(`${env.CAMOFOX_URL}/oma/window`, { headers })).json(), { windows: [] });
  assert.deepEqual(await (await fetch(`${env.CAMOFOX_URL}/tabs?userId=oma-demo__publisher`, { headers })).json(), { running: true, tabs: [] });
  assert.equal(existsSync(join(env.OMA_DESKTOP_DIR, '.oma', 'logs')), false, 'no browser server has started');
  assert.ok(!said().includes(key) && !failed().includes(key), 'the key is nowhere in what it says');
  child.kill('SIGTERM');
  assert.deepEqual(await ended, [0, null]);
});

test('ends when its input closes, as on Windows', mac, async (t) => {
  const { child, ended } = await run(t, await environment(), ['--stdin'], 'pipe');
  child.stdin.end();
  assert.deepEqual(await ended, [0, null]);
});

test('says what is missing, and ends with an error', mac, async (t) => {
  for (const name of ['OMA_DESKTOP_DIR', 'CAMOFOX_URL', 'OMA_DESKTOP_CAMOFOX', 'CAMOUFOX_EXECUTABLE_PATH']) {
    const { ended, failed } = await run(t, { ...await environment(), [name]: undefined });
    assert.deepEqual(await ended, [1, null]);
    assert.match(failed(), new RegExp(`${name} is missing or wrong`));
  }
  const env = await environment(), other = createServer();
  await listen(other, Number(new URL(env.CAMOFOX_URL).port));
  t.after(() => other.close());
  const { ended, failed } = await run(t, env);
  assert.deepEqual(await ended, [1, null]);
  assert.match(failed(), /EADDRINUSE/);
});
