/** What the app gets from `createBrowser`: one of everything, and nothing left after `stop`. A small program stands in for Camofox. */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createBrowser } from '../src/index.mjs';
import { platform } from '../src/platform/index.mjs';

const mac = { skip: process.platform !== 'darwin' && 'only a Mac runs it so far', timeout: 30_000 }, KEY = 'key', user = 'oma-demo__publisher';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const FAKE = `const http = require('node:http');
setTimeout(() => http.createServer((request, response) => response.end(JSON.stringify(request.url === '/health' ? { ok: true, browserRunning: true } : { tabs: [], tabId: 'one' })))
  .listen(process.env.CAMOFOX_PORT, '127.0.0.1'), 700);
process.on('SIGTERM', () => process.exit(0)); process.stdin.resume().on('close', () => process.exit(0));`;

function make() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oma-index-'))), serverFolder = join(folder, 'camofox'), browserFolder = join(folder, 'browser'), children = [];
  // The ad blocker is there already, so nothing is downloaded.
  for (const path of [serverFolder, join(browserFolder, 'addons', 'UBO')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(browserFolder, 'addons', 'UBO', 'manifest.json'), '{}');
  writeFileSync(join(serverFolder, 'server.js'), FAKE);
  // Without the Mac's sandbox around it, which can't start inside another one.
  // And with a made-up list of processes, because `ps` can't run in there either.
  const at = { started: 'Wed Dec 30 15:37:50 2026' }, system = { ...platform('darwin'), processes: async () => [{ pid: 1, parent: 0, ...at }, { pid: process.pid, parent: 1, ...at }] };
  const browser = createBrowser({ system, folder: join(folder, 'data'), serverFolder, browserFolder, accessFile: join(folder, 'access.json'), key: KEY,
    spawn: (_command, _args, how) => { const child = spawn(process.execPath, [join(serverFolder, 'server.js')], how); children.push(child); return child; } });
  return { browser, children };
}
const answers = (port) => new Promise((resolve) => { const socket = connect(port, '127.0.0.1', () => { socket.destroy(); resolve(true); }).on('error', () => resolve(false)); });
const opens = (port) => fetch(`http://127.0.0.1:${port}/tabs`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ userId: user, sessionKey: 'work' }) }).then(({ status }) => status, () => 'cut');

test('two starts at once give one address, and a stop closes it', mac, async () => {
  const { browser } = make(), [one, two] = await Promise.all([browser.start(), browser.start()]);
  assert.equal(one.port, two.port);
  assert.equal((await browser.start()).port, one.port);
  await Promise.all([browser.stop(), browser.stop()]);
  assert.deepEqual([await answers(one.port), browser.status().state], [false, 'stopped']);
});

test('a stop during a start leaves nothing open, and a start during a stop starts anew', mac, async () => {
  const { browser } = make(), starting = browser.start();
  await browser.stop();
  assert.equal(await answers((await starting).port), false);
  assert.equal(browser.status().state, 'stopped');
  await assert.rejects(browser.openWindow(user), /isn't started/);
  await browser.start();
  const stopping = browser.stop(), { port } = await browser.start();
  await stopping;
  assert.deepEqual([await answers(port), browser.status().state], [true, 'idle']);
  await browser.stop();
  assert.equal(await answers(port), false);
});

test('after a stop no browser runs, also when an agent or a window was just starting one', mac, async () => {
  for (const wait of [0, 50, 300]) {
    const { browser, children } = make(), { port } = await browser.start();
    const asked = opens(port), shown = browser.openWindow('oma-demo__writer').then(() => 'open', () => 'no');
    await pause(wait);
    const began = Date.now();
    await browser.stop();
    assert.ok(Date.now() - began < 6000, `${Date.now() - began} ms`);
    assert.notEqual(await asked, 200);
    assert.equal(await shown, 'no');
    await pause(400);
    assert.deepEqual(children.filter(({ exitCode, signalCode }) => exitCode === null && signalCode === null).length, 0, `after ${wait} ms`);
  }
});
