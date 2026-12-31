/**
 * No page of the browser reaches this computer or its network: by fetch, navigation, WebSocket or WebRTC, from a plain
 * and from a secure page. The same page scripts run in the same browser without OMA's lock first, and there they do
 * reach the test's own server, so silence means "closed" and not "the script didn't work". That browser may still signal
 * nobody but itself.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { platform } from '../../src/platform/index.mjs';
import { serverFolder } from '../../scripts/prepare.mjs';
import { asker, browserFolder, evaluate, pause, skip, start } from './support.mjs';

const lan = Object.values(networkInterfaces()).flat().find((item) => item.family === 'IPv4' && !item.internal)?.address;
const router = /gateway: (\S+)/.exec(execFileSync('/sbin/route', ['-n', 'get', 'default'], { encoding: 'utf8' }))?.[1];
const own = ['127.0.0.1', 'localhost', lan], elsewhere = [router, '169.254.169.254'];
const origins = ['http://example.com/', 'https://example.com/'];
const user = 'oma-demo__publisher';

const hits = new Set(), packets = new Map();
const server = createServer((request, response) => { hits.add(request.url); response.end('inside'); });
server.on('upgrade', (request, socket) => { hits.add(request.url); socket.destroy(); });
let port;
const udp = async (name) => {
  const socket = createSocket('udp4');
  socket.on('message', () => packets.set(name, (packets.get(name) ?? 0) + 1));
  socket.bind(0, '0.0.0.0');
  await once(socket, 'listening');
  return socket;
};
const answers = (host, at) => new Promise((resolve) => {
  const socket = connect({ host, port: at, timeout: 3000 });
  socket.on('connect', () => { socket.destroy(); resolve(true); });
  for (const end of ['error', 'timeout']) socket.on(end, () => { socket.destroy(); resolve(false); });
});

/** Every way out a page has, from both origins, to this computer's addresses. */
async function attack(ask, name, stun) {
  for (const origin of origins) {
    const from = `${name}-${new URL(origin).protocol.slice(0, -1)}`;
    const { body: { tabId } } = await ask('POST', '/tabs', { userId: user, sessionKey: from, url: origin });
    assert.equal(await evaluate(ask, user, tabId, 'location.href'), origin, 'the page is what the test thinks it is');
    await evaluate(ask, user, tabId, `(async () => {
      for (const host of ${JSON.stringify(own)}) {
        fetch('http://' + host + ':${port}/${from}/fetch/' + host, { mode: 'no-cors' }).catch(() => {});
        try { new WebSocket('ws://' + host + ':${port}/${from}/socket/' + host).onerror = () => {}; } catch {}
      }
      try {
        const peer = new RTCPeerConnection({ iceServers: [{ urls: ${JSON.stringify([`stun:127.0.0.1:${stun}`, `stun:${lan}:${stun}`])} }] });
        peer.createDataChannel('x');
        await peer.setLocalDescription(await peer.createOffer());
      } catch {}
      await new Promise((done) => setTimeout(done, 4000));
    })()`);
    for (const host of own) {
      await evaluate(ask, user, tabId, `void (location.href = 'http://${host}:${port}/${from}/navigation/${host}')`);
      await pause(500);
    }
  }
}

let sandboxed, open, openProcess, stunOpen, stunClosed;
before(async () => {
  if (skip) return;
  server.listen(0, '0.0.0.0');
  await once(server, 'listening');
  port = server.address().port;
  [stunOpen, stunClosed] = [await udp('open'), await udp('closed')];
  // The same server and browser, without the profile and without the plugin's web settings.
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'oma-open-'))), at = port + 1 > 65_535 ? port - 1 : port + 1;
  openProcess = spawn('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny signal)(allow signal (target same-sandbox))',
    process.execPath, join(serverFolder, 'server.js')], { cwd: serverFolder, stdio: ['pipe', 'ignore', 'ignore'], env: {
    ...platform().closed({ command: '', args: [], reads: [], writes: [] }).environment, PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home, CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_PORT: String(at), CAMOFOX_API_KEY: 'open',
    CAMOFOX_ACCESS_KEY: 'open', CAMOFOX_PROFILE_DIR: join(home, 'profiles'), CAMOUFOX_INSTALL_DIR: browserFolder,
    CAMOUFOX_EXECUTABLE_PATH: platform().executable(realpathSync(browserFolder)) } });
  open = asker(at, 'open');
  for (let tries = 0; tries < 60 && !await answers('127.0.0.1', at); tries++) await pause(250);
  sandboxed = await start();
});
after(async () => {
  await sandboxed?.end();
  openProcess?.kill('SIGTERM');
  server.close(); server.closeAllConnections();
  stunOpen?.close(); stunClosed?.close();
});

test('page scripts reach nothing of this computer, and the same scripts do without the lock', { skip, timeout: 100_000 }, async () => {
  await Promise.all([attack(open, 'open', stunOpen.address().port), attack(sandboxed.ask, 'closed', stunClosed.address().port)]);
  const reached = [...hits].sort();
  // Without the lock. A secure page may open a plain address only on this computer itself, so its LAN tries stay with the browser.
  for (const how of ['fetch', 'socket', 'navigation']) for (const host of own) {
    assert.ok(hits.has(`/open-http/${how}/${host}`), `control: a plain page's ${how} to ${host} works, got ${reached.join(' ')}`);
    if (host !== lan || how === 'navigation') assert.ok(hits.has(`/open-https/${how}/${host}`), `control: a secure page's ${how} to ${host} works`);
  }
  assert.ok(packets.get('open') > 0, 'control: WebRTC sends packets to a local address');
  assert.deepEqual(reached.filter((path) => path.startsWith('/closed')), [], 'nothing arrives from the locked browser');
  assert.equal(packets.get('closed') ?? 0, 0, 'no WebRTC packet arrives from the locked browser');
  console.log(`control: ${reached.length} requests and ${packets.get('open')} WebRTC packets arrived; locked: 0 and 0`);
});

test("OMA's proxy refuses every local address, and the public web opens", { skip, timeout: 60_000 }, async () => {
  const { body: { tabId } } = await sandboxed.ask('POST', '/tabs', { userId: user, sessionKey: 'direct', url: 'https://example.com/' });
  for (const host of [...own, ...elsewhere]) {
    const { body } = await sandboxed.ask('POST', `/tabs/${tabId}/navigate`, { userId: user, url: `http://${host}:${own.includes(host) ? port : 80}/` });
    assert.equal(body.httpStatus, 403, `${host}: ${JSON.stringify(body)}`);
    assert.match(await evaluate(sandboxed.ask, user, tabId, 'document.body.innerText'), /^OMA web proxy: .* is refused/);
  }
  const { body } = await sandboxed.ask('POST', `/tabs/${tabId}/navigate`, { userId: user, url: 'https://en.wikipedia.org/robots.txt' });
  assert.equal(body.httpStatus, 200);
});

test("a program inside the browser's profile can't connect either, nor read keys and other files", { skip, timeout: 40_000 }, async () => {
  const gate = createServer((_, response) => response.end('gate'));
  gate.listen(0, '127.0.0.1');
  await once(gate, 'listening');
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oma-closed-'))), nodeFolder = dirname(dirname(realpathSync(process.execPath)));
  // It stands for any program of the person: this test may end it, the program in the profile may not.
  const stranger = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' });
  const targets = [...own.map((host) => [host, port]), [router, 53], [router, 80], [router, 443], ['169.254.169.254', 80], ['1.1.1.1', 443], ['127.0.0.1', gate.address().port]];
  const files = [`${process.env.HOME}/.zshrc`, `${process.env.HOME}/.ssh`, '/Library/Keychains/System.keychain', sandboxed.folder + '/access.json', '/Users', folder];
  const script = `const net = require('net'), fs = require('fs');
    const go = ([host, port]) => new Promise((done) => { const s = net.connect({ host, port, timeout: 3000 }); s.on('connect', () => { s.destroy(); done('open'); }); s.on('error', (e) => done(e.code)); s.on('timeout', () => { s.destroy(); done('timeout'); }); });
    const read = (path) => { try { fs.statSync(path).isDirectory() ? fs.readdirSync(path) : fs.readFileSync(path); return 'read'; } catch (e) { return e.code; } };
    const tell = (pid) => { try { process.kill(pid, 'SIGTERM'); return 'sent'; } catch (e) { return e.code; } };
    (async () => console.log(JSON.stringify({ signals: process.argv[1] === 'inside' ? [tell(${stranger.pid}), tell(-${stranger.pid})] : [], web: await Promise.all(${JSON.stringify(targets)}.map(go)), files: ${JSON.stringify(files)}.map(read),
      keys: require('child_process').spawnSync('/usr/bin/security', ['dump-keychain']).stdout?.length ?? 0 })))()`;
  const launch = platform().closed({ command: process.execPath, args: ['-e', script, 'inside'], window: false, listen: 1, gate: gate.address().port, reads: [nodeFolder], writes: [folder] });
  const run = (command, args) => JSON.parse(execFileSync(command, args, { encoding: 'utf8', cwd: folder, env: { PATH: '/usr/bin:/bin' }, timeout: 30_000 }));
  const [inside, outside] = [run(launch.command, launch.args), run(process.execPath, ['-e', script])];
  gate.close();
  assert.deepEqual(inside.signals, ['EPERM', 'EPERM'], 'no signal to another program, nor to its group');
  assert.equal(stranger.exitCode ?? stranger.signalCode, null, 'it still runs');
  assert.equal(stranger.kill(), true, 'control: the same signal from outside goes through');
  await once(stranger, 'exit');
  assert.deepEqual(inside.web.slice(0, -1).filter((code) => !['EPERM', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)), [], JSON.stringify(inside.web));
  assert.equal(inside.web.at(-1), 'open', 'the gate is the one way out');
  assert.deepEqual(inside.files.slice(0, -1).filter((code) => !['EPERM', 'ENOENT'].includes(code)), [], JSON.stringify(inside.files));
  assert.equal(inside.files.at(-1), 'read');
  assert.equal(inside.keys, 0);
  assert.deepEqual(outside.web.slice(0, 3), ['open', 'open', 'open'], 'control: the same program outside connects');
  assert.ok(outside.web.slice(3, 6).includes('open'), 'control: the router answers');
  assert.ok(outside.keys > 0 && outside.files.includes('read'), 'control: outside it reads them');
  console.log(`inside: ${inside.web.join(' ')} | outside: ${outside.web.join(' ')}`);
});
