import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { browserSettings, closeCamofox, gateProgram, isCamofoxClosed } from '../src/camofox-gate';
import { nativeComposeSpec, resolveNativeSettings } from '../src/native-compose';

const consoleImage = 'ghcr.io/openmarketing-agency/oma-console@sha256:' + '1'.repeat(64);
const camofox = 'ghcr.io/jo-inc/camofox-browser@sha256:' + '2'.repeat(64);
const settings = resolveNativeSettings({ ports: { camofox: 19377 } });
const spec = (more: Partial<Parameters<typeof nativeComposeSpec>[0]> = {}) =>
  nativeComposeSpec({ consoleImage, camofox, uid: 1000, gid: 1000, settings, closedBrowser: { uid: 1001, gid: 1002 }, ...more });

test('a closed browser is on an isolated network alone with its gate, which publishes its ports', () => {
  const closed = JSON.parse(spec()), open = JSON.parse(spec({ closedBrowser: undefined }));
  expect(isCamofoxClosed(spec())).toBe(true);
  expect(isCamofoxClosed(spec({ closedBrowser: undefined }))).toBe(false);
  expect(closed.services.camofox.networks).toEqual(['browser-closed']);
  expect(closed.services.camofox.ports).toBeUndefined();
  expect(closed.networks).toEqual({ 'browser-gate': {}, 'browser-closed': { internal: true, enable_ipv6: false,
    driver_opts: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } } });
  const gate = closed.services['camofox-gate'];
  expect(gate).toMatchObject({ image: consoleImage, profiles: ['browser'], user: '1001:1002', read_only: true, cap_drop: ['ALL'], ports: open.services.camofox.ports });
  // Only the way to the web proxy: no broker socket, no key.
  expect(gate.volumes).toEqual([{ type: 'bind', source: './.oma/sandbox/camofox', target: '/run/oma-web', read_only: true, bind: { create_host_path: false } }]);
  expect(JSON.stringify(gate)).not.toContain('OMA_CAMOFOX');
  expect(gate.extra_hosts).toBeUndefined();
  expect(JSON.parse(spec({ bridgeDev: true })).services['camofox-gate'].extra_hosts).toEqual(['host.docker.internal:host-gateway']);
  // Everything else of the browser stays: its limits, sign-ins, screen and health check, and the Console.
  const { networks: _, ports: __, environment, ...kept } = open.services.camofox;
  expect(closed.services.camofox).toMatchObject({ ...kept, environment });
  expect(closed.services.console).toEqual(open.services.console);
  expect(closed.volumes).toEqual(open.volumes);
});

test('the proxy is set in the browser and not in the server, which would change its language, time zone and place', () => {
  const { services, configs } = JSON.parse(spec());
  expect(Object.keys(services.camofox.environment).filter(name => /^PROXY_|^CAMOFOX_(LOCALE|TIMEZONE)/.test(name))).toEqual([]);
  expect(services.camofox.configs).toEqual([{ source: 'camofox-web', target: '/root/.cache/camoufox/defaults/pref/oma-web.js' }]);
  expect(configs['camofox-web'].content).toBe(browserSettings);
  expect(browserSettings).toContain('pref("network.proxy.allow_hijacking_localhost", true, locked);\n');
  expect(browserSettings.trim().split('\n').every(line => /^pref\("[a-z0-9._]+", (".*"|\d+|true|false), locked\);$/.test(line))).toBe(true);
});

test('Compose gets the program as it is written, and a file without Camofox stays as it was', () => {
  const [, , program] = JSON.parse(spec()).services['camofox-gate'].entrypoint;
  expect(program.replaceAll('$$', '$')).toBe(gateProgram);
  const plain = { services: { console: { image: 'x' } } };
  expect(closeCamofox(plain, { user: { uid: 1, gid: 1 }, onMac: false, log: {} })).toBe(plain);
});

// The program itself, with its two names leading to this machine and free ports.
let folder: string, servers: Server[], gate: ReturnType<typeof Bun.spawn> | undefined;
beforeEach(() => { folder = realpathSync(mkdtempSync('/tmp/oma-gate-')); servers = []; });
afterEach(async () => {
  gate?.kill();
  await gate?.exited;
  for (const server of servers) server.close();
  rmSync(folder, { recursive: true, force: true });
});
const listen = (server: Server, at: string | number) => new Promise<number>(resolve => {
  servers.push(server);
  server.listen(at as number, () => { const address = server.address(); resolve(typeof address === 'object' ? address!.port : 0); });
});
const freePort = async () => { const server = createServer(), port = await listen(server, 0); await new Promise(done => server.close(done)); return port; };
const send = (port: number, ...parts: string[]) => new Promise<string>((resolve, reject) => {
  let answer = '';
  const client = createConnection({ port, host: '127.0.0.1' }, async () => { for (const part of parts) { client.write(part); await Bun.sleep(30); } });
  client.on('data', data => { answer += data; });
  client.on('error', reject);
  client.on('close', () => resolve(answer));
});
async function startGate(api: number) {
  const [entry, way, screen] = [await freePort(), await freePort(), await freePort()];
  const local = gateProgram.replace('[9377, 6080]', `[[${entry}, ${api}], [${screen}, 1]]`).replace('const port of', 'const [at, port] of').replace("listen(port, '0.0.0.0'", "listen(at, '127.0.0.1'")
    .replace("host: 'camofox'", "host: '127.0.0.1'").replace("lookup('camofox-web'", "lookup('localhost'").replace('listen(3128,', `listen(${way},`);
  gate = Bun.spawn(['node', '-e', local], { env: { PATH: process.env.PATH, OMA_GATE_FOLDER: folder }, stdout: 'inherit', stderr: 'inherit' });
  for (let tries = 0; tries < 200; tries++) {
    if (await Promise.all([entry, way].map(port => new Promise<boolean>(done => {
      const probe = createConnection({ port, host: '127.0.0.1' }, () => { probe.destroy(); done(true); });
      probe.on('error', () => done(false));
    }))).then(ready => ready.every(Boolean))) break;
    await Bun.sleep(25);
  }
  return { entry, way };
}

test('the gate adds the current token to a web request, passes the rest on unchanged, and opens nothing without the broker', async () => {
  const seen: string[] = [];
  const proxy = (name: string) => createServer(client => client.once('data', data => { seen.push(`${name} ${data}`); client.end('HTTP/1.1 200 ok\r\n\r\n'); }));
  const api = createServer(client => client.once('data', data => client.end(`api got ${data}`)));
  const { entry, way } = await startGate(await listen(api, 0));
  expect(await send(entry, 'GET /health')).toBe('api got GET /health');

  expect(await send(way, 'CONNECT example.com:443 HTTP/1.1\r\n\r\n')).toBe('');
  await listen(proxy('one'), join(folder, 'proxy.sock') as never);
  writeFileSync(join(folder, 'access.json'), JSON.stringify({ token: 'first', port: null }));
  const login = (token: string) => `Proxy-Authorization: Basic ${btoa(`camofox:${token}`)}\r\n`;
  expect(await send(way, 'CONNECT exam', 'ple.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n')).toBe('HTTP/1.1 200 ok\r\n\r\n');
  expect(seen).toEqual([`one CONNECT example.com:443 HTTP/1.1\r\n${login('first')}Host: example.com:443\r\n\r\n`]);

  // A broker that started again has a new token; the gate isn't restarted for it.
  writeFileSync(join(folder, 'access.json'), JSON.stringify({ token: 'second', port: null }));
  await send(way, 'GET http://example.com/ HTTP/1.1\r\n\r\n');
  expect(seen[1]).toBe(`one GET http://example.com/ HTTP/1.1\r\n${login('second')}\r\n`);
}, 20_000);
