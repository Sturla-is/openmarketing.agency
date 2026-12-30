/** What the app gets from `createBrowser`: one of everything, and nothing left after `stop`. A small program stands in for Camofox. */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CLOSE_MS, createBrowser } from '../src/index.mjs';
import { LONGEST_STOP_MS } from '../src/server.mjs';
import { platform } from '../src/platform/index.mjs';

const mac = { skip: process.platform !== 'darwin' && 'only a Mac runs it so far', timeout: 30_000 }, KEY = 'key', user = 'oma-demo__publisher';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// It keeps a role's pages, takes a moment for everything, and notes in one file for both servers where a role has a session.
const FAKE = `const http = require('node:http'), { appendFileSync } = require('node:fs');
const where = process.env.CAMOFOX_INTERACTIVE === 'off' ? 'background' : 'window', note = (what) => appendFileSync(process.env.NOTES, where + ' ' + what + '\\n');
let tabs = [], ending = false;
setTimeout(() => http.createServer((request, response) => setTimeout(() => {
  if (request.method === 'POST' && request.url === '/tabs') { tabs.push({ tabId: 'one', url: 'about:blank', listItemId: 'work' }); note('opens'); }
  if (request.method === 'DELETE') { tabs = []; note('leaves'); }
  response.end(JSON.stringify(request.url === '/health' ? { ok: true, browserRunning: true } : { tabs, tabId: 'one' }));
}, request.url === '/health' ? 0 : 100)).listen(process.env.CAMOFOX_PORT, '127.0.0.1'), process.env.READY_MS ?? 700);
const end = () => {
  if (ending || process.env.HANGS && where === 'window') return;
  ending = true;
  setTimeout(() => { note('ends'); process.exit(0); }, 200);
};
process.on('SIGTERM', end); process.stdin.resume().on('close', end);
setTimeout(() => process.exit(1), 60_000); // it outlives no test for long`;

function make({ environment, ...more } = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oma-index-'))), serverFolder = join(folder, 'camofox'), browserFolder = join(folder, 'browser'), children = [];
  // The ad blocker is there already, so nothing is downloaded.
  for (const path of [serverFolder, join(browserFolder, 'addons', 'UBO')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(browserFolder, 'addons', 'UBO', 'manifest.json'), '{}');
  writeFileSync(join(serverFolder, 'server.js'), FAKE);
  // Without the Mac's sandbox around it, which can't start inside another one.
  // And with a made-up list of processes, because `ps` can't run in there either.
  const at = { started: 'Wed Dec 30 15:37:50 2026' }, system = { ...platform('darwin'), processes: async () => [{ pid: 1, parent: 0, ...at }, { pid: process.pid, parent: 1, ...at }] };
  const browser = createBrowser({ system, ...more, folder: join(folder, 'data'), serverFolder, browserFolder, accessFile: join(folder, 'access.json'), key: KEY,
    environment: { ...environment, NOTES: join(folder, 'notes') },
    spawn: (_command, _args, how) => { const child = spawn(process.execPath, [join(serverFolder, 'server.js')], how); children.push(child); child.once('exit', () => { child.endedAt = Date.now(); }); return child; } });
  const notes = () => { try { return readFileSync(join(folder, 'notes'), 'utf8').trim().split('\n'); } catch { return []; } };
  return { browser, children, notes };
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

test('a window browser that hangs takes no time from the background, and the whole stop fits in what the app gives', mac, async () => {
  const lines = [], hangs = { environment: { HANGS: '1' }, stopMs: 2000, patience: 300, log: (line) => lines.push(line) };
  const { browser, children } = make(hangs), { port } = await browser.start();
  assert.equal(await opens(port), 200);
  await browser.openWindow('oma-demo__writer');
  assert.equal(children.length, 2);
  const began = Date.now();
  await browser.stop();
  const [background, window] = children;
  assert.deepEqual([background.exitCode, window.signalCode], [0, 'SIGKILL']);
  assert.ok(background.endedAt - began < 1000, `the background ended after ${background.endedAt - began} ms`);
  assert.ok(Date.now() - began < 2000 + 3 * 300 + 1000, `${Date.now() - began} ms in all`);
  assert.ok(LONGEST_STOP_MS < CLOSE_MS && CLOSE_MS < 40_000, `${LONGEST_STOP_MS} < ${CLOSE_MS} < 40 s, which is what the app gives`);
  assert.deepEqual(lines, []);
});

test('a stop ends in its limit even when nothing else does', mac, async (t) => {
  const lines = [], { browser, children } = make({ environment: { HANGS: '1' }, closeMs: 500, log: (line) => lines.push(line) });
  t.after(() => children.forEach((child) => child.kill('SIGKILL')));
  await browser.start();
  await browser.openWindow(user);
  const began = Date.now();
  await browser.stop();
  assert.ok(Date.now() - began < 1500, `${Date.now() - began} ms`);
  assert.match(lines.join(), /didn't all stop in time/);
});

test('a role on its way to the window or back is in one browser only when the app ends', mac, async () => {
  const seen = new Set();
  for (const way of ['there', 'back']) for (const wait of [0, 50, 150, 250, 350, 450, 550]) {
    const { browser, children, notes } = make({ environment: { READY_MS: '0' } }), { port } = await browser.start();
    assert.equal(await opens(port), 200);
    if (way === 'back') await browser.openWindow(user);
    const moving = (way === 'back' ? browser.closeWindow(user) : browser.openWindow(user)).catch(() => {});
    await pause(wait);
    const began = Date.now();
    await browser.stop();
    await moving;
    assert.ok(Date.now() - began < 3000, `${way}, ${wait}: ${Date.now() - began} ms`);
    assert.ok(children.every(({ exitCode, signalCode }) => exitCode !== null || signalCode), `${way}, ${wait}: one still runs`);
    let holder;
    for (const [where, what] of notes().map((line) => line.split(' '))) {
      if (what === 'opens') { assert.ok(!holder || holder === where, `${way}, ${wait}: ${notes()}`); holder = where; }
      if (what !== 'opens' && holder === where) holder = undefined;
    }
    seen.add(notes().join());
  }
  assert.ok(seen.size > 2, `the app ended at different points of the way: ${[...seen].join(' | ')}`);
});
