// The files, settings and ports of a running session sandbox. All of it lives in .oma/sandbox:
//   managed/   Hermes' managed settings: the agent can read them, only the administrator can change them (installs with sudo)
//   host.key   the broker's key for the host service, new at every start
//   run/       the agent account's own folder with the broker's sockets, approvals and audit log
//   camofox/   the browser's way to the broker's web proxy (camofox-gate.ts)
// None of it is part of a backup.
import { randomBytes } from 'node:crypto';
import { chownSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { camofoxFolder, prepareCamofoxFolder } from './camofox-gate';
import { currentUser, hasMode, onWindows, setMode } from './file-access';
import { freeLoopbackPort, type NativeAgentIdentity } from './native-agent';

export type SandboxRuntime = {
  /** Settings for the agent services. */
  services: Record<string, string>;
  /** Settings for the broker, which isn't told where Docker is. */
  broker: Record<string, string>;
  /** The folder of the `docker` command, for the agent services. */
  dockerFolder: string;
  socket: string;
  /** What `host.key` holds, for the host service. */
  hostKey: string;
  /** The owner's memory limit for each session container, when there is one. */
  memoryMb?: number;
};

export const sandboxFolder = (oma: string) => join(oma, 'sandbox');
/** True from the first start with the sandbox on until it was cleaned up after being turned off. */
export const hasSandboxFiles = (oma: string) => Boolean(lstatSync(join(sandboxFolder(oma), 'managed'), { throwIfNoEntry: false }));

const hermesManagedFolder = '/etc/hermes';
/** Hermes reads one managed folder. Ours would silently replace the one an administrator made. */
export function assertNoOtherManagedSettings(folder = hermesManagedFolder) {
  if (existsSync(folder)) {
    throw new Error(`This computer has its own Hermes settings in ${folder}, and the sandbox would replace them. Move that folder away first, or leave the sandbox off.`);
  }
}

export function assertBrokerShipped(repoDir: string, version: string) {
  if (!existsSync(join(repoDir, 'hermes_cli', 'oma_broker', '__main__.py'))) {
    throw new Error(`OMA ${version} has no session sandbox. ${version === 'dev' ? 'Run make dev-install' : 'Run oma upgrade'}, or turn it off with oma sandbox disable.`);
  }
}

/** Whether a release gives its containers the owner's memory limit. One from before it would ignore the setting. */
export function takesMemoryLimit(repoDir: string) {
  const protocol = join(repoDir, 'hermes_cli', 'oma_broker', 'protocol.py');
  return existsSync(protocol) && readFileSync(protocol, 'utf8').includes('"OMA_SESSION_MEMORY_MB"');
}

export function ownedFolder(path: string, owner: NativeAgentIdentity, mode: number) {
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    mkdirSync(path, { mode: 0o700 });
    const made = lstatSync(path);
    if (made.uid !== owner.uid || made.gid !== owner.gid) chownSync(path, owner.uid, owner.gid);
    setMode(path, mode);
  }
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== owner.uid || info.gid !== owner.gid || !hasMode(info, mode)) {
    throw new Error(`Unsafe OMA sandbox folder: ${path}`);
  }
}

function file(path: string, text: string, owner: NativeAgentIdentity, mode: number) {
  rmSync(path, { force: true });
  writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
  const made = lstatSync(path);
  if (made.uid !== owner.uid || made.gid !== owner.gid) chownSync(path, owner.uid, owner.gid);
  setMode(path, mode);
}

const longestSocket = join('run', 'gate', 'broker.sock');
const socketLimit = process.platform === 'darwin' ? 103 : 107;
/** Where a link to .oma/sandbox goes when the installation's own path is too long for a socket. */
export function socketLink(install: string, uid = currentUser(), home = homedir()) {
  return uid === 0 ? join(process.platform === 'darwin' ? '/private/var/run' : '/run', install) : join(home, '.local', 'state', 'oma', install);
}

export function removeSocketLink(install: string) {
  const link = socketLink(install);
  if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(link);
}

// On Windows the broker has a port in place of a socket, so every path is short enough.
const fits = (path: string) => onWindows || Buffer.byteLength(join(path, longestSocket)) <= socketLimit;
/** The broker's control socket, for a command that only looks. */
export const controlSocket = (oma: string, install: string) =>
  join(fits(sandboxFolder(oma)) ? sandboxFolder(oma) : socketLink(install), 'run', 'control.sock');

/** The sandbox folder under a path short enough for its sockets. */
export function shortFolder(target: string, link: string) {
  if (fits(target)) return target;
  if (!fits(link)) throw new Error(`The path ${target} is too long for the sandbox. Install OMA in a folder with a shorter path.`);
  mkdirSync(join(link, '..'), { recursive: true, mode: 0o700 });
  const old = lstatSync(link, { throwIfNoEntry: false });
  if (old && (!old.isSymbolicLink() || old.uid !== process.geteuid?.())) throw new Error(`${link} is in the way of the sandbox. Remove it and start OMA again.`);
  if (old && readlinkSync(link) === target) return link;
  if (old) rmSync(link);
  symlinkSync(target, link);
  return link;
}

/** Two free ports, below the range systems hand out by themselves, so they are still free when the broker restarts. */
async function gatePorts(taken: readonly number[]) {
  const found: number[] = [];
  for (let tries = 0; found.length < 2 && tries < 200; tries++) {
    const port = 20_000 + randomBytes(2).readUInt16BE() % 12_000;
    if (!taken.includes(port) && !found.includes(port) && await freeLoopbackPort(port)) found.push(port);
  }
  if (found.length < 2) throw new Error('No free local port for the sandbox.');
  return found;
}

/** Writes everything the broker and the agent services need. Called before they start; a restart writes it all again. */
export async function prepareSandbox({ oma, install, image, identity, callerOwned, dockerHost, dockerFolder, takenPorts, memoryMb, link = socketLink(install) }: {
  oma: string; install: string; image: string; identity: NativeAgentIdentity; callerOwned: boolean;
  dockerHost: string; dockerFolder: string; takenPorts: readonly number[]; memoryMb?: number; link?: string;
}): Promise<SandboxRuntime> {
  assertNoOtherManagedSettings();
  const admin = { uid: currentUser(), gid: identity.gid }, home = sandboxFolder(oma);
  prepareCamofoxFolder(oma, identity, callerOwned); // makes home too
  const managed = join(home, 'managed'), key = join(home, 'host.key'), hostKey = randomBytes(32).toString('hex');
  ownedFolder(managed, admin, callerOwned ? 0o700 : 0o750);
  file(join(managed, 'config.yaml'), 'terminal:\n  backend: oma_session\n  container_persistent: false\n', admin, callerOwned ? 0o600 : 0o640);
  ownedFolder(join(home, 'run'), identity, 0o700);
  file(key, hostKey, identity, 0o400);
  const run = join(shortFolder(home, link), 'run');
  // A container on macOS can't use the host's sockets, so there the gate reaches the broker through two local ports. Windows has no sockets.
  const [gate, proxy] = process.platform === 'darwin' || onWindows ? await gatePorts(takenPorts) : [];
  // The names are in oma-agent/hermes_cli/oma_broker/protocol.py.
  const shared = { OMA_SESSION_SANDBOX: 'required', OMA_BROKER_DIR: run, OMA_SESSION_IMAGE: image, OMA_INSTALL_ID: install, HERMES_MANAGED_DIR: managed,
    ...(memoryMb ? { OMA_SESSION_MEMORY_MB: String(memoryMb) } : {}),
    ...(gate ? { OMA_BROKER_GATE_PORT: String(gate), OMA_BROKER_PROXY_PORT: String(proxy) } : {}) };
  return { hostKey, memoryMb, socket: join(run, 'control.sock'), broker: { ...shared, OMA_BROKER_HOST_KEY_FILE: key },
    services: { ...shared, DOCKER_HOST: dockerHost }, dockerFolder };
}

/**
 * Cleans up after the sandbox was turned off. The broker's audit log stays, so the owner can still read what agents did.
 * `asAgent` runs a command as the agent account: it owns run/ and camofox/, so an administrator must not follow what is in there.
 */
export async function removeSandboxFiles(oma: string, install: string, asAgent: (argv: [string, ...string[]]) => Promise<{ code: number }>) {
  const home = sandboxFolder(oma), run = join(home, 'run'), camofox = camofoxFolder(oma);
  removeSocketLink(install);
  for (const path of [run, camofox]) {
    if (!existsSync(path)) continue;
    const { code } = await asAgent(['/usr/bin/find', path, '-mindepth', '1', '-maxdepth', '1', '!', '-name', 'audit.jsonl*', '-exec', '/bin/rm', '-rf', '--', '{}', '+']);
    if (code !== 0) throw new Error(`Could not empty ${path}.`);
  }
  if (existsSync(camofox)) rmdirSync(camofox);
  rmSync(join(home, 'host.key'), { force: true });
  rmSync(join(home, 'managed'), { recursive: true, force: true }); // Last: while it is there, the next start tries again.
}

/**
 * Where the broker's control socket is. On Windows it is a port of this computer, and the file at the socket's path says which, and
 * the key that each request needs (oma-agent/hermes_cli/oma_broker/local_socket.py). Undefined while the broker isn't there.
 */
function controlAddress(socket: string): { at: string | { host: string; port: number }; key: string } | undefined {
  if (!onWindows) return { at: socket, key: '' };
  try {
    const { port, key } = JSON.parse(readFileSync(socket, 'utf8')) as { port?: unknown; key?: unknown };
    if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key) || !Number.isInteger(port)) return undefined;
    return { at: { host: '127.0.0.1', port: port as number }, key: `X-OMA-Control-Key: ${key}\r\n` };
  } catch { return undefined; }
}

/** Whether the broker answers that everything it runs is ready. */
export function brokerReady(socket: string, timeout = 1_800): Promise<boolean> {
  const address = controlAddress(socket);
  if (!address) return Promise.resolve(false);
  return new Promise(resolve => {
    const client = new Socket(); // Listening first: Bun can report a missing socket while it still connects.
    let answer = '';
    client.setEncoding('latin1');
    client.setTimeout(timeout, () => client.destroy());
    client.on('data', chunk => { answer += chunk; if (answer.length > 4096) client.destroy(); });
    client.on('error', () => resolve(false));
    client.on('close', () => resolve(/^HTTP\/1\.1 200 /.test(answer)));
    const ask = () => client.write(`GET /health HTTP/1.1\r\nHost: oma\r\n${address.key}Connection: close\r\n\r\n`);
    if (typeof address.at === 'string') client.connect(address.at, ask);
    else client.connect(address.at, ask);
  });
}
