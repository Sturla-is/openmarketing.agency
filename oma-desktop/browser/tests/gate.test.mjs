/** The browser's one way out adds the proxy's token, and passes nothing without it. */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createGate, listen } from '../src/gate.mjs';

const accessFile = join(mkdtempSync(join(tmpdir(), 'oma-gate-')), 'access.json');
const heard = [];
const proxy = createServer((socket) => socket.on('data', (data) => { heard.push(String(data)); socket.end(`HTTP/1.1 200 OK\r\n\r\n${heard.length}`); }));
const gate = createGate(accessFile);
const [port, there] = [await listen(gate), await listen(proxy)];
after(() => { gate.close(); proxy.close(); });

async function say(...parts) {
  const socket = connect(port, '127.0.0.1');
  let answer = '';
  socket.on('data', (data) => { answer += data; });
  socket.on('error', () => {});
  for (const part of parts) { socket.write(part); await new Promise((resolve) => setTimeout(resolve, 20)); }
  if (!socket.closed) await once(socket, 'close');
  return answer;
}

test('passes nothing while the broker has not written its access file', async () => {
  assert.equal(await say('CONNECT example.com:443 HTTP/1.1\r\n\r\n'), '');
  writeFileSync(accessFile, '{"token": 5}');
  assert.equal(await say('CONNECT example.com:443 HTTP/1.1\r\n\r\n'), '');
  assert.deepEqual(heard, []);
});

test('adds the token to the first head, also when it comes in pieces', async () => {
  writeFileSync(accessFile, JSON.stringify({ token: 'made-up', port: there }));
  assert.match(await say('CONNECT exam', 'ple.com:443 HTTP/1.1\r\nHost: example.com\r\n\r\n'), /200 OK/);
  const login = Buffer.from('camofox:made-up').toString('base64');
  assert.equal(heard.at(-1), `CONNECT example.com:443 HTTP/1.1\r\nProxy-Authorization: Basic ${login}\r\nHost: example.com\r\n\r\n`);
});

test('opens nothing for a client that has gone meanwhile', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'oma-gate-')), slow = join(folder, 'access.json'), open = new Set();
  let came = 0;
  const lasting = createServer((socket) => { came++; open.add(socket); socket.on('error', () => {}).on('close', () => open.delete(socket)); });
  // The gate reads this for some time.
  writeFileSync(slow, JSON.stringify({ token: 'made-up', port: await listen(lasting) }) + ' '.repeat(60_000_000));
  const late = createGate(slow), at = await listen(late);
  try {
    for (let time = 0; time < 3; time++) {
      const socket = connect(at, '127.0.0.1');
      await once(socket, 'connect');
      socket.write('CONNECT example.com:443 HTTP/1.1\r\n\r\n');
      await new Promise((resolve) => setTimeout(resolve, 5));
      socket.resetAndDestroy();
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.deepEqual([came, open.size], [0, 0]);
  } finally { late.close(); for (const socket of open) socket.destroy(); lasting.close(); rmSync(folder, { recursive: true }); }
});

test('listens on this computer only', () => assert.equal(gate.address().address, '127.0.0.1'));
