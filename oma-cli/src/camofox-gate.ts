// While the session sandbox is on, Camofox's container has no way out but the broker's web proxy, so no page in it reaches
// this computer, its network or a cloud's metadata address. Its network has no gateway and no route, and one small helper
// container, the gate, joins that network to the rest: the API and the browser's screen come in through it, and web
// requests go out through it to the proxy, which checks every address (oma-agent/hermes_cli/oma_broker/webproxy.py).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { currentUser } from './file-access';
import type { NativeAgentIdentity } from './native-agent';
import { ownedFolder, sandboxFolder } from './sandbox-runtime';

export const camofoxGate = 'camofox-gate';
/** The gate's name on Camofox's network only: `camofox-gate` is its name on both. */
const proxyHost = 'camofox-web', proxyPort = 3128;
/** Networks of their own names: Docker can't change `browser`, which Camofox has while the sandbox is off. */
export const closedNetwork = 'browser-closed';
export const outerNetwork = 'browser-gate';
/** What the broker shares with the gate and with nobody else. The broker puts its socket and `access.json` there. */
export const camofoxFolder = (oma: string) => join(sandboxFolder(oma), 'camofox');

/** Compose can't start the gate before its folder exists, and the broker, which starts later, never makes it. */
export function prepareCamofoxFolder(oma: string, identity: NativeAgentIdentity, callerOwned: boolean) {
  ownedFolder(sandboxFolder(oma), { uid: currentUser(), gid: identity.gid }, callerOwned ? 0o700 : 0o710);
  ownedFolder(camofoxFolder(oma), identity, 0o700);
}

/** Whether a Compose file has the closed browser. */
export const isCamofoxClosed = (compose: string) => compose.includes(`"${camofoxGate}"`);

/**
 * Passes bytes. In a web request it only adds the proxy's token to the first head: a page can't see it there, and Camofox
 * isn't told about a proxy login. The proxy ends a connection after one plain request, and a tunnel has one head, so the
 * first head is the only one. `access.json` is read each time, because a restarted broker writes a new one.
 */
export const gateProgram = `const net = require('node:net'), fs = require('node:fs'), folder = process.env.OMA_GATE_FOLDER;
const join = (client, there) => {
  client.on('error', () => there.destroy()); there.on('error', () => client.destroy());
  client.on('close', () => there.destroy()); there.on('close', () => client.destroy());
  client.pipe(there).pipe(client);
};
const listen = (port, host, use) => net.createServer({ allowHalfOpen: true }, use).listen(port, host);
for (const port of [9377, 6080]) listen(port, '0.0.0.0', client => join(client, net.connect({ host: 'camofox', port, allowHalfOpen: true })));
const web = client => {
  let head = Buffer.alloc(0);
  const failed = () => client.destroy();
  client.on('error', failed);
  client.on('data', function read(data) {
    head = Buffer.concat([head, data]);
    const end = head.indexOf('\\r\\n') + 2;
    if (end < 2) return head.length > 65536 ? client.destroy() : undefined;
    client.off('data', read);
    client.pause();
    let access;
    try { access = JSON.parse(fs.readFileSync(folder + '/access.json', 'utf8')); } catch { return client.destroy(); }
    const there = net.connect({ allowHalfOpen: true, ...(access.port ? { host: 'host.docker.internal', port: access.port } : { path: folder + '/proxy.sock' }) });
    const login = Buffer.from('camofox:' + access.token).toString('base64');
    there.write(Buffer.concat([head.subarray(0, end), Buffer.from('Proxy-Authorization: Basic ' + login + '\\r\\n'), head.subarray(end)]));
    join(client, there);
  });
};
// Only on Camofox's own network: nothing on the other one may use the proxy.
require('node:dns').lookup('${proxyHost}', { family: 4 }, (error, address) => { if (error) throw error; listen(${proxyPort}, address, web); });`;

/**
 * Defaults of the browser itself. The server's own PROXY_* settings would do more than set a proxy: Camofox then guesses a
 * time zone, language and place from the address, and grants every page the location permission. Locked, so nothing in the
 * image changes them back.
 */
export const browserSettings = Object.entries({
  'network.proxy.type': 1,
  'network.proxy.http': proxyHost, 'network.proxy.http_port': proxyPort,
  'network.proxy.ssl': proxyHost, 'network.proxy.ssl_port': proxyPort,
  // Also for localhost, which is the container itself: a page has no business with Camofox's own ports.
  'network.proxy.no_proxies_on': '', 'network.proxy.allow_hijacking_localhost': true,
  // This Firefox can't open a wss:// address through a proxy over HTTP/2.
  'network.http.http2.websockets': false,
  // Camoufox gives a page no WebRTC candidates at all behind a proxy, which looks odd. The closed network keeps it in.
  'media.peerconnection.ice.proxy_only_if_behind_proxy': false,
}).map(([name, value]) => `pref(${JSON.stringify(name)}, ${JSON.stringify(value)}, locked);\n`).join('');
const settingsFile = '/root/.cache/camoufox/defaults/pref/oma-web.js';

type Camofox = { ports: string[]; environment: object };
type Spec = { services: { console: { image: string }; camofox?: Camofox }; networks?: object };

/** The Compose file with a closed browser, from the one with an open browser. */
export function closeCamofox<T extends Spec>(spec: T, { user, onMac, log }: { user: { uid: number; gid: number }; onMac: boolean; log: object }) {
  const { console, camofox } = spec.services;
  if (!camofox) return spec;
  const { ports, ...rest } = camofox, proxy = `http://${proxyHost}:${proxyPort}`, folder = '/run/oma-web';
  const literal = (text: string) => text.replaceAll('$', () => '$$'); // as in native-compose.ts
  return { ...spec,
    services: { ...spec.services,
      camofox: { ...rest, depends_on: [camofoxGate], networks: [closedNetwork],
        // Names outside this network are the proxy's to look up. Nothing answers here, so a lookup fails at once.
        dns: ['127.0.0.1'],
        // For the server beside the browser, which downloads the browser's ad blocker at the first start.
        environment: { ...camofox.environment, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: 'localhost,127.0.0.1', NODE_USE_ENV_PROXY: '1' },
        configs: [{ source: 'camofox-web', target: settingsFile }] },
      [camofoxGate]: { image: console.image, profiles: ['browser'], init: true, restart: 'unless-stopped', ...log, read_only: true,
        cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], user: `${user.uid}:${user.gid}`,
        sysctls: { 'net.ipv4.ip_forward': '0' }, // on two networks, but never a router between them
        entrypoint: ['node', '-e', literal(gateProgram)], command: [], environment: { OMA_GATE_FOLDER: folder },
        networks: { [closedNetwork]: { aliases: [proxyHost] }, [outerNetwork]: {} }, ports, ...(onMac ? { extra_hosts: ['host.docker.internal:host-gateway'] } : {}),
        volumes: [{ type: 'bind', source: './.oma/sandbox/camofox', target: folder, read_only: true, bind: { create_host_path: false } }] },
    },
    networks: { ...Object.fromEntries(Object.entries(spec.networks ?? {}).filter(([name]) => name !== 'browser')),
      // Isolated: otherwise the network's gateway address is this computer.
      [closedNetwork]: { internal: true, enable_ipv6: false, driver_opts: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } },
      [outerNetwork]: {} },
    configs: { 'camofox-web': { content: literal(browserSettings) } },
  };
}
