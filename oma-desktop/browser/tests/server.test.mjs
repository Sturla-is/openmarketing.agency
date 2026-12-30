/** The server process itself, with a small program in place of Camofox. */

import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CamofoxServer, memoryMb } from '../src/server.mjs';

const FAKE = `const http = require('node:http');
const server = http.createServer((request, response) => {
  if (request.url === '/crash') process.exit(7);
  response.end(JSON.stringify(request.url === '/env' ? process.env : { ok: true, browserRunning: true }));
}).listen(process.env.CAMOFOX_PORT, process.env.CAMOFOX_BIND_HOST);
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 300)); process.stdin.resume();`;

function make(more = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oma-server-'))), serverFolder = join(folder, 'modules', 'camofox');
  mkdirSync(serverFolder, { recursive: true });
  writeFileSync(join(serverFolder, 'server.js'), FAKE);
  const system = { closed: ({ command, args }) => ({ command, args, environment: {} }), executable: (path) => path, processes: async () => [], ...more };
  return new CamofoxServer({ window: false, folder, serverFolder, browserFolder: folder, node: process.execPath, key: 'k', gate: 1, system });
}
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

test('of the browser\'s processes only those that outlive the server get a signal, and no stranger does', async (t) => {
  // The system's list and its signals are made up. Strangers have the numbers of ended browser processes.
  const sent = [], began = 'Wed Dec 30 15:37:50 2026';
  t.mock.method(process, 'kill', (pid, name) => { sent.push([pid, name]); return true; });
  let server, over = false;
  const root = [{ pid: 1, parent: 0, started: began }, { pid: process.pid, parent: 1, started: began }], left = { pid: 90_001, parent: 1, started: began };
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
