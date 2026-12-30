import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { trueInnerSize, webSettings } from '../plugin/oma-desktop/index.js';
import { platform } from '../src/platform/index.mjs';
import { processes, profile } from '../src/platform/darwin.mjs';

const launch = { command: 'node', args: ['server.js'], listen: 4001, gate: 4002, reads: ['/app "one"'], writes: ['/data'], window: false };

test('on a Mac everything runs in the profile: one port in, one port out, only the named folders', () => {
  const { command, args } = platform('darwin').closed(launch);
  assert.equal(command, '/usr/bin/sandbox-exec');
  assert.deepEqual(args.slice(2), ['node', 'server.js']);
  const text = args[1];
  assert.deepEqual(text.match(/\(allow network[^\n]*/g), ['(allow network-bind network-inbound (local ip "localhost:4001"))', '(allow network-outbound (remote ip "localhost:4002"))']);
  assert.match(text, /\(allow file-write\* \(subpath "\/data"\) \(literal "\/dev\/null"\)/);
  assert.ok(text.includes('(subpath "/app \\"one\\"")'), 'a folder name can\'t end its rule');
  for (const name of ['/Users', '/private/tmp', '/Applications', '/Volumes']) assert.ok(!text.includes(`(subpath "${name}")`));
});

test('only a window may use the clipboard', () => {
  assert.match(profile(launch), /pasteboard/);
  assert.doesNotMatch(profile({ ...launch, window: true }), /pasteboard/);
});

test('where the browser can\'t be closed off, it doesn\'t start', () => {
  assert.throws(() => platform('win32').closed(launch), /doesn't start/);
  assert.throws(() => platform('linux'), /doesn't run on linux/);
});

test('every request of a page goes to the gate, and WebRTC never goes direct', () => {
  const settings = webSettings(4002);
  assert.equal(settings['network.proxy.http_port'], 4002);
  assert.equal(settings['network.proxy.ssl_port'], 4002);
  assert.equal(settings['network.proxy.allow_hijacking_localhost'], true);
  assert.equal(settings['network.proxy.failover_direct'], false);
  assert.equal(settings['media.peerconnection.ice.proxy_only'], true);
});

test('a page says its true inner size, and the rest of the made-up computer stays, however many parts it comes in', () => {
  const made = { 'window.innerWidth': 1720, 'window.innerHeight': 1410, 'window.outerWidth': 1720, 'screen.width': 3440, fonts: Array(40).fill('Á font') };
  const { 'window.innerWidth': _width, 'window.innerHeight': _height, ...rest } = made, text = JSON.stringify(made);
  for (const size of [40, text.length]) { // 40: more than nine parts, so their order counts
    const env = { PATH: '/bin' };
    for (let i = 0; i * size < text.length; i += 1) env[`CAMOU_CONFIG_${i + 1}`] = text.slice(i * size, (i + 1) * size);
    const { PATH, ...parts } = trueInnerSize(env);
    assert.equal(PATH, '/bin');
    assert.deepEqual(JSON.parse(Object.keys(parts).sort((a, b) => a.split('_')[2] - b.split('_')[2]).map((name) => parts[name]).join('')), rest);
  }
  assert.deepEqual(trueInnerSize({ PATH: '/bin' }), { PATH: '/bin' });
});

test('the start time of a process is the same text in every time zone', { skip: process.platform !== 'darwin' && 'only a Mac has it so far' }, async (t) => {
  const mine = (await processes()).find(({ pid }) => pid === process.pid);
  if (!mine) return t.skip('this place may not list processes');
  const began = Date.now() - process.uptime() * 1000;
  assert.ok(Math.abs(Date.parse(`${mine.started} UTC`) - began) < 5000, `${mine.started} is not the time in UTC`);
  // And a program is named as we have started it, in any folder.
  const name = '/Users/josé/a  b/ü', child = spawn('/bin/sleep', ['5'], { argv0: name, stdio: 'ignore' });
  await once(child, 'spawn');
  try { assert.equal((await processes()).find(({ pid }) => pid === child.pid)?.program, name); } finally { child.kill(); }
});
