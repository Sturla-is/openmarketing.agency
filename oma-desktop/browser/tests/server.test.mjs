/** The server process itself, with a small program in place of Camofox. */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CamofoxServer, memoryMb } from '../src/server.mjs';

const FAKE = `const http = require('node:http');
const server = http.createServer((request, response) => {
  if (request.url === '/crash') { console.log('last words of ' + process.pid); process.exit(7); }
  response.end(JSON.stringify(request.url === '/env' ? process.env : { ok: true, browserRunning: true }));
});
if (process.env.DIES) setTimeout(() => process.exit(1), Number(process.env.DIES));
else if (!process.env.SLOW) server.listen(process.env.CAMOFOX_PORT, process.env.CAMOFOX_BIND_HOST);
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300)); process.stdin.resume().on('close', () => process.exit(0));`;

function make(more = {}, options = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oma-server-'))), serverFolder = join(folder, 'modules', 'camofox');
  mkdirSync(serverFolder, { recursive: true });
  writeFileSync(join(serverFolder, 'server.js'), FAKE);
  const system = { closed: ({ command, args }) => ({ command, args, environment: {} }), executable: (path) => path, processes: async () => root, ...more };
  return new CamofoxServer({ window: false, folder, serverFolder, browserFolder: folder, node: process.execPath, key: 'k', gate: 1, system, ...options });
}
const began = 'Wed Dec 30 15:37:50 2026', root = [{ pid: 1, parent: 0, started: began }, { pid: process.pid, parent: 1, started: began }];
const ask = async (server, path) => (await fetch(`http://127.0.0.1:${server.port}${path}`)).json();

test("gets none of the app's own environment", async () => {
  process.env.OMA_TEST_SECRET = 'secret';
  const server = make();
  await server.ensure();
  const environment = await ask(server, '/env');
  assert.equal(environment.OMA_TEST_SECRET, undefined);
  assert.equal(environment.CAMOFOX_BIND_HOST, '127.0.0.1');
  await server.stop();
  assert.equal(server.running, false);
});

test('a start during a stop waits, and then there is a new server', async () => {
  const server = make();
  await server.ensure();
  const { pid } = server, stopped = server.stop();
  assert.equal(server.running, false, 'nobody sends work to a server that ends');
  assert.equal(server.gone, false, 'it still saves the sign-ins');
  await server.ensure();
  assert.notEqual(server.pid, pid);
  assert.equal((await ask(server, '/health')).ok, true);
  await stopped; await server.stop();
  assert.equal(server.gone, true);
});

test('tells about a crash, and rests after several', async () => {
  const server = make();
  let crashes = 0;
  server.onCrash = () => { crashes++; };
  for (let time = 1; time <= 4; time++) {
    await server.ensure();
    await ask(server, '/crash').catch(() => {});
    while (server.running) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(crashes, time);
  }
  await assert.rejects(server.ensure(), /stopped several times/);
});

test('the log of the last crash stays, also after later starts and stops, and there is only one', { timeout: 20_000 }, async () => {
  const server = make(), { folder } = server.options;
  const words = (name) => readFileSync(join(folder, `camofox-background.${name}`), 'utf8').match(/last words of \d+/g);
  const crash = async () => {
    await server.ensure();
    const { pid } = server;
    await ask(server, '/crash').catch(() => {});
    while (server.running) await pause(20);
    await server.over();
    return [`last words of ${pid}`];
  };
  const first = await crash();
  for (let time = 0; time < 2; time++) { await server.ensure(); await server.stop(); }
  assert.deepEqual(words('old.log'), first);
  const second = await crash();
  await server.ensure();
  assert.deepEqual([words('old.log'), words('log')], [second, null]);
  assert.deepEqual(readdirSync(folder).filter((name) => name.endsWith('.log')).sort(), ['camofox-background.log', 'camofox-background.old.log']);
  await server.stop();
});

test('of the browser\'s processes only those that outlive the server get a signal, and no stranger does', async (t) => {
  // The system's list and its signals are made up. Strangers have the numbers of ended browser processes.
  const sent = [];
  t.mock.method(process, 'kill', (pid, name) => { sent.push([pid, name]); return true; });
  let server, over = false;
  const left = { pid: 90_001, parent: 1, started: began };
  server = make({ processes: async () => over ? [...root, ...(sent.some(([, name]) => name === 'SIGKILL') ? [] : [left]),
    ...Array.from({ length: 80 }, (_, at) => ({ pid: 90_002 + at, parent: 1, started: 'Wed Dec 30 15:41:02 2026' }))]
    : [...root, { pid: server.pid, parent: process.pid, started: began }, ...Array.from({ length: 81 }, (_, at) => ({ pid: 90_001 + at, parent: server.pid, started: began }))] });
  await server.ensure();
  over = true; // `stop` looks once more, and then the list is that of after the end
  await server.stop();
  assert.deepEqual(sent, [[90_001, 'SIGTERM'], [90_001, 'SIGKILL']]);
});

test('small computers give the browser less memory', () => {
  assert.equal(memoryMb(8 * 1024 ** 3), 2048);
  assert.equal(memoryMb(16 * 1024 ** 3), 3072);
});

/** Counts what is started, and holds a start up at its first step (`prepare`) until somebody lets it go on. */
function held(more = {}) {
  const children = [];
  let go;
  const waits = new Promise((resolve) => { go = resolve; });
  return { children, go, server: make({}, { prepare: () => waits, spawn: (...how) => { const child = spawn(...how); children.push(child); return child; }, ...more }) };
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a stop ends a start that is still under way, and nothing starts afterwards', { timeout: 20_000 }, async () => {
  for (const when of ['at once', 'while it prepares', 'just as it is ready']) {
    const { server, children, go } = held(), starting = assert.rejects(server.ensure(), /was stopped/, when);
    if (when !== 'at once') await pause(100);
    if (when === 'just as it is ready') go();
    await server.stop();
    await starting;
    assert.equal(server.gone, true, when);
    go();
    await pause(300);
    assert.deepEqual([children.length, server.running, server.error], [0, false, undefined], when);
  }
  // Its program runs already, but doesn't answer yet.
  const { server, children, go } = held({ environment: { SLOW: '1' } }), starting = assert.rejects(server.ensure(), /was stopped/);
  go();
  while (!children.length) await pause(10);
  await server.stop();
  await starting;
  assert.ok(children[0].exitCode !== null || children[0].signalCode !== null, 'it has ended');
  assert.deepEqual([children.length, server.gone], [1, true]);
});

test('whoever says it last decides: a start after a stop starts, a stop after a start stops', { timeout: 20_000 }, async () => {
  const { server, children, go } = held(), first = assert.rejects(server.ensure(), /was stopped/);
  const stopped = server.stop(), second = server.ensure();
  go();
  await Promise.all([first, stopped, second]);
  assert.deepEqual([children.length, server.running], [1, true]);
  // A start waits for the stop before it. The second stop is for that start.
  const ending = server.stop(), third = assert.rejects(server.ensure(), /was stopped/);
  await Promise.all([ending, server.stop(), third]);
  await pause(300);
  assert.deepEqual([children.length, server.gone], [1, true]);
  server.retire();
  await assert.rejects(server.ensure(), /was stopped/);
  assert.equal(children.length, 1);
});

test("a log that can't be written, or a program that can't start, ends nothing else", { timeout: 20_000 }, async () => {
  const server = make(), { logs = server.options.folder } = server.options;
  mkdirSync(join(logs, 'camofox-background.log'));
  await server.ensure();
  assert.equal((await ask(server, '/health')).ok, true);
  await server.stop();
  const none = make({}, { node: '/no/such/program' });
  for (let time = 0; time < 2; time++) await assert.rejects(none.ensure());
  assert.deepEqual([none.running, none.gone], [false, true]);
});

test("nothing starts, and nobody hears that all is gone, while the system doesn't tell its processes", { timeout: 20_000 }, async () => {
  const ways = { throws: async () => { throw new Error('no list'); }, 'says nothing': async () => [], 'never answers': () => new Promise(() => {}) };
  for (const [way, broken] of Object.entries(ways)) for (const end of ['a stop', 'a crash']) {
    let list = async () => root;
    const starts = [], server = make({ processes: () => list() }, { patience: 200, spawn: (...how) => { const child = spawn(...how); starts.push(child); return child; } });
    await server.ensure();
    list = broken;
    if (end === 'a stop') await assert.rejects(server.stop(), /hasn't surely ended/, way);
    else { starts[0].kill('SIGKILL'); while (server.running) await pause(5); await assert.rejects(server.over(), /hasn't surely ended/, way); }
    assert.ok(starts[0].exitCode !== null || starts[0].signalCode !== null, 'the server itself has ended all the same');
    assert.deepEqual([server.gone, server.running], [false, false], `${way}, ${end}`);
    await assert.rejects(server.ensure(), /hasn't surely ended/, way); // asked anew each time
    assert.equal(starts.length, 1);
    list = async () => root;
    await server.over();
    assert.equal(server.gone, true);
    await server.ensure();
    assert.deepEqual([server.running, starts.length], [true, 2]);
    await server.stop();
  }
});

test('a port that another program takes first costs one more try, not more', { timeout: 20_000 }, async (t) => {
  for (const [taken, tries] of [[1, 2], [9, 2]]) {
    const ports = [], others = [];
    const server = make({}, { spawn: (command, args, how) => {
      ports.push(Number(how.env.CAMOFOX_PORT));
      if (ports.length <= taken) others.push(createServer().listen(ports.at(-1), '127.0.0.1').unref());
      return spawn(command, args, how);
    } });
    t.after(async () => { await server.stop(); for (const other of others) other.close(); });
    const began = Date.now(), result = await server.ensure().then(() => 'runs', (error) => error.message);
    assert.equal(result, taken === 1 ? 'runs' : "OMA's browser could not start.");
    assert.ok(Date.now() - began < 4000, `${Date.now() - began} ms`);
    assert.equal(new Set(ports).size, tries);
    assert.equal(server.running, taken === 1);
  }
});

/** A server with one part that runs on for a while after the server itself has ended, as the browser does. The system's list is made up. */
function withLeftover(t, leftMs = 700, options = {}) {
  const sent = [], starts = [];
  t.mock.method(process, 'kill', (pid, name) => { sent.push([pid, name]); return true; });
  const children = [], left = () => children.filter(({ endedAt }) => endedAt && Date.now() - endedAt < leftMs);
  const server = make({ processes: async () => [...root, ...children.filter(({ endedAt }) => !endedAt).flatMap(({ child, part }) => [
    { pid: child.pid, parent: process.pid, started: began }, { pid: part, parent: child.pid, started: began }]),
    ...left().map(({ part }) => ({ pid: part, parent: 1, started: began }))] }, { ...options, spawn: (...how) => {
    starts.push(left().length);
    const child = spawn(...how), one = { child, part: 90_001 + children.length };
    child.once('exit', () => { one.endedAt = Date.now(); });
    children.push(one);
    return child;
  } });
  return { server, sent, starts, children, left };
}

test('whatever ended a server, the next one starts only when nothing of it runs any more', { timeout: 60_000 }, async (t) => {
  const ways = {
    'a stop': async ({ server }) => { await server.ensure(); void server.stop(); },
    'a crash': async ({ server, children }) => { await server.ensure(); children.at(-1).child.kill('SIGKILL'); while (server.running) await pause(5); },
    'a stop right after a crash': async ({ server, children }) => { await server.ensure(); children.at(-1).child.kill('SIGKILL'); while (server.running) await pause(5); void server.stop(); },
    'a crash during a stop': async ({ server, children }) => { await server.ensure(); void server.stop(); children.at(-1).child.kill('SIGKILL'); while (server.pid) await pause(5); },
    'a stop during a start': async ({ server, children }) => { server.ensure().catch(() => {}); while (!children.length) await pause(5); void server.stop(); while (server.pid) await pause(5); },
  };
  for (const [way, end] of Object.entries(ways)) {
    const all = withLeftover(t), { server, starts, sent, left } = all;
    await end(all);
    while (server.pid) await pause(5);
    assert.deepEqual([left().length, server.gone, server.running], [1, false, false], `${way}: its browser still runs`);
    await server.over();
    assert.deepEqual([left().length, server.gone], [0, true], way);
    await server.ensure();
    assert.deepEqual([starts, sent], [[0, 0], []], way);
    children(all).at(-1).kill('SIGKILL');
    while (server.running) await pause(5);
    const next = server.ensure(); // asked for at once
    await next;
    assert.deepEqual(starts, [0, 0, 0], `${way}, asked for at once`);
    await server.stop();
    t.mock.restoreAll();
  }
});
const children = ({ children: list }) => list.map(({ child }) => child);

test('a start that fails tries again only when nothing of the first try runs any more', { timeout: 20_000 }, async (t) => {
  const all = withLeftover(t, 700, { environment: { DIES: '1500' } }), { server, starts, sent } = all;
  await assert.rejects(server.ensure(), /could not start/);
  assert.deepEqual([starts, sent], [[0, 0], []]);
  await server.over();
  assert.equal(server.gone, true);
});

test("a port that another program takes is no crash, however often: the next good start has no rest time", { timeout: 20_000 }, async (t) => {
  for (const taken of [3, 5]) {
    const others = [], lines = [];
    const server = make({}, { log: (line) => lines.push(line), spawn: (command, args, how) => {
      if (others.length < taken) others.push(createServer().listen(Number(how.env.CAMOFOX_PORT), '127.0.0.1').unref());
      return spawn(command, args, how);
    } });
    let crashes = 0;
    server.onCrash = () => { crashes++; };
    t.after(async () => { await server.stop(); for (const other of others) other.close(); });
    for (let time = 0; time < (taken - 1) / 2; time++) await assert.rejects(server.ensure(), /could not start/);
    await server.ensure();
    assert.deepEqual([server.running, others.length, crashes, lines], [true, taken, 0, []]);
    await ask(server, '/crash').catch(() => {});
    while (server.running) await pause(5);
    assert.deepEqual([crashes, lines.length], [1, 1], 'a real one still counts');
  }
});

test('a browser that nobody could note still counts, and gets no signal', { timeout: 20_000 }, async (t) => {
  // The system told nothing, or only a part, for as long as the server ran. So what it had started has no proven number.
  for (const before of [[], [{ pid: 90_001, parent: 1, started: began, program: 'something' }]]) {
    const sent = [];
    let list = before, child;
    const server = make({ processes: async () => list }, { spawn: (...how) => (child = spawn(...how)) });
    await server.ensure();
    t.mock.method(process, 'kill', (...how) => { sent.push(how); return true; });
    list = [...root, { pid: 90_002, parent: 1, started: began, program: server.options.browserFolder }]; // its browser, by the stand-in's `executable`
    child.kill('SIGKILL');
    while (server.running) await pause(5);
    let over = false;
    const waits = server.over().then(() => { over = true; });
    await pause(600);
    assert.deepEqual([over, server.gone], [false, false]);
    list = root;
    await waits;
    assert.deepEqual([server.gone, sent], [true, []]);
    t.mock.restoreAll();
  }
});
