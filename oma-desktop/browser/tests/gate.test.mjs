/** The browser's one way out adds the proxy's token, and passes nothing without it. */

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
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

test('listens on this computer only', () => assert.equal(gate.address().address, '127.0.0.1'));
