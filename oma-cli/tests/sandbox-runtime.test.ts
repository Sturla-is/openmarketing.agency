import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { brokerArgv } from '../src/native-agent';
import { assertNoOtherManagedSettings, brokerReady, hasSandboxFiles, prepareSandbox, removeSandboxFiles, shortFolder, socketLink, takesMemoryLimit } from '../src/sandbox-runtime';

const install = 'oma-0123456789abcdef';
let root: string, oma: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync('/tmp/oma-sbx-'));
  oma = join(root, '.oma');
  mkdirSync(oma, { mode: 0o700 });
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const mode = (path: string) => statSync(path).mode & 0o777;
const prepare = (at = oma, callerOwned = true, memoryMb?: number) => prepareSandbox({ oma: at, install, image: 'example/session@sha256:1', identity: { uid: process.getuid!(), gid: process.getgid!() }, callerOwned,
  dockerHost: 'unix:///docker.sock', dockerFolder: '/opt/docker/bin', takenPorts: [3000], memoryMb, link: join(root, 'link') });

test('prepares the broker folder, a new host key and the managed settings, and names them for the services', async () => {
  const sandbox = await prepare(), home = join(oma, 'sandbox');
  expect(sandbox.services).toMatchObject({ OMA_SESSION_SANDBOX: 'required', OMA_BROKER_DIR: join(home, 'run'), OMA_INSTALL_ID: install,
    OMA_SESSION_IMAGE: 'example/session@sha256:1', HERMES_MANAGED_DIR: join(home, 'managed'), DOCKER_HOST: 'unix:///docker.sock' });
  // Only the broker talks to the host service, and only the launcher in the agent services to Docker.
  expect(sandbox.services).not.toHaveProperty('OMA_BROKER_HOST_KEY_FILE');
  expect(sandbox.broker).not.toHaveProperty('DOCKER_HOST');
  expect(readFileSync(sandbox.broker.OMA_BROKER_HOST_KEY_FILE, 'utf8')).toBe(sandbox.hostKey);
  expect(sandbox.hostKey).toMatch(/^[0-9a-f]{64}$/);
  expect(Bun.YAML.parse(readFileSync(join(home, 'managed', 'config.yaml'), 'utf8'))).toEqual({ terminal: { backend: 'oma_session', container_persistent: false } });
  expect([home, join(home, 'run'), join(home, 'managed')].map(mode)).toEqual([0o700, 0o700, 0o700]);
  expect(mode(join(home, 'host.key'))).toBe(0o400);
  const ports = [sandbox.broker.OMA_BROKER_GATE_PORT, sandbox.broker.OMA_BROKER_PROXY_PORT];
  if (process.platform === 'darwin') {
    expect(new Set(ports).size).toBe(2);
    for (const port of ports) expect(port).toMatch(/^[23][0-9]{4}$/);
  } else expect(ports.filter(Boolean)).toEqual([]);

  // A second start repairs changed settings and makes a new key.
  writeFileSync(join(home, 'managed', 'config.yaml'), 'terminal: {backend: local}');
  const again = await prepare();
  expect(again.hostKey).not.toBe(sandbox.hostKey);
  expect(readFileSync(join(home, 'managed', 'config.yaml'), 'utf8')).toContain('oma_session');
});

test('every name matches the ones the agent side reads', async () => {
  const protocol = readFileSync(join(import.meta.dir, '../../oma-agent/hermes_cli/oma_broker/protocol.py'), 'utf8');
  // Only OMA Desktop sets the others. Its sandbox needs no Docker.
  const names = [...protocol.matchAll(/^ENV_[A-Z_]+ = "([A-Z_]+)"/gm)].map(match => match[1]!)
    .filter(name => name !== 'OMA_SANDBOX_BACKEND' && !name.startsWith('OMA_DESKTOP_'));
  expect(names).toHaveLength(8);
  expect((await prepare()).services).not.toHaveProperty('OMA_SESSION_MEMORY_MB'); // The launcher has the default.
  const { broker } = await prepare(oma, true, 6144);
  const macOnly = ['OMA_BROKER_GATE_PORT', 'OMA_BROKER_PROXY_PORT'];
  expect(Object.keys(broker).sort()).toEqual([...names.filter(name => process.platform === 'darwin' || !macOnly.includes(name)), 'HERMES_MANAGED_DIR'].sort());
  expect(protocol).toContain('BACKEND = "oma_session"');
  expect(takesMemoryLimit(join(import.meta.dir, '../../oma-agent'))).toBe(true);
});

test('an installation with sudo keeps the settings readable but not writable for the agent group', async () => {
  chmodSync(oma, 0o710);
  await prepare(oma, false);
  const home = join(oma, 'sandbox');
  expect([home, join(home, 'managed'), join(home, 'managed', 'config.yaml'), join(home, 'run')].map(mode)).toEqual([0o710, 0o750, 0o640, 0o700]);
});

test.skipIf(process.geteuid?.() !== 0)('with sudo the agent account reads the managed settings and cannot change them, and owns only its own folder', async () => {
  const identity = { uid: 1, gid: 1 };
  chownSync(oma, 0, identity.gid);
  chmodSync(oma, 0o710);
  chmodSync(root, 0o755);
  const { broker } = await prepareSandbox({ oma, install, image: 'x', identity, callerOwned: false, dockerHost: '', dockerFolder: '/usr/bin', takenPorts: [], link: join(root, 'link') });
  const asAgent = async (...argv: [string, ...string[]]) => Bun.spawnSync([...await brokerArgv(identity, argv, undefined, async () => ({ code: 1, stdout: '' }))]).exitCode;
  const config = join(broker.HERMES_MANAGED_DIR, 'config.yaml');
  expect(await asAgent('/bin/cat', config)).toBe(0);
  expect(await asAgent('/bin/cat', broker.OMA_BROKER_HOST_KEY_FILE)).toBe(0);
  expect(await asAgent('/usr/bin/touch', join(broker.OMA_BROKER_DIR, 'file'))).toBe(0);
  for (const path of [config, join(broker.HERMES_MANAGED_DIR, 'new'), join(oma, 'sandbox', 'new')]) expect(await asAgent('/usr/bin/touch', path)).not.toBe(0);
  expect(await asAgent('/bin/rm', '-rf', broker.HERMES_MANAGED_DIR)).not.toBe(0);
});

test('refuses folders that are links or open to others, and settings of an administrator', async () => {
  symlinkSync(root, join(oma, 'sandbox'));
  await expect(prepare()).rejects.toThrow('Unsafe OMA sandbox folder');
  rmSync(join(oma, 'sandbox'));
  await prepare();
  chmodSync(join(oma, 'sandbox', 'run'), 0o755);
  await expect(prepare()).rejects.toThrow('Unsafe OMA sandbox folder');
  expect(() => assertNoOtherManagedSettings(root)).toThrow('its own Hermes settings');
  expect(() => assertNoOtherManagedSettings(join(root, 'none'))).not.toThrow();
});

test('a path too long for a socket goes through a short link, and the sockets work there', async () => {
  const long = join(root, 'long'.repeat(20), '.oma');
  mkdirSync(long, { recursive: true, mode: 0o700 });
  chmodSync(long, 0o700);
  const { socket, broker } = await prepare(long);
  expect(broker.OMA_BROKER_DIR).toBe(join(root, 'link', 'run'));
  expect(readlinkSync(join(root, 'link'))).toBe(join(long, 'sandbox'));
  expect(lstatSync(broker.OMA_BROKER_DIR).isDirectory()).toBe(true); // The broker refuses a folder that is itself a link.
  const server = createServer(client => client.once('data', () => client.end('HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n')));
  await new Promise<void>(resolve => server.listen(socket, resolve));
  try { expect(await brokerReady(socket)).toBe(true); } finally { server.close(); }

  await prepare(long); // A restart keeps the link.
  rmSync(join(root, 'link'));
  symlinkSync('/elsewhere', join(root, 'link'));
  await prepare(long);
  expect(readlinkSync(join(root, 'link'))).toBe(join(long, 'sandbox'));
  rmSync(join(root, 'link'));
  mkdirSync(join(root, 'link'));
  await expect(prepare(long)).rejects.toThrow('in the way');
  expect(() => shortFolder(long, join(root, 'x'.repeat(100)))).toThrow('too long');
  for (const uid of [0, 501]) expect(Buffer.byteLength(join(socketLink(install, uid, '/Users/a-rather-long-name'), 'run/gate/broker.sock'))).toBeLessThan(104);
});

test('cleaning up leaves only the audit log', async () => {
  const { broker } = await prepare(), run = broker.OMA_BROKER_DIR;
  expect(hasSandboxFiles(oma)).toBe(true);
  mkdirSync(join(run, 'gate'));
  const outside = join(root, 'keep');
  mkdirSync(outside);
  writeFileSync(join(outside, 'file'), 'kept');
  symlinkSync(outside, join(run, 'link'));
  for (const name of ['audit.jsonl', 'audit.jsonl.1', 'broker.lock', 'approvals.json']) writeFileSync(join(run, name), 'x');
  const asAgent = async (argv: [string, ...string[]]) => ({ code: Bun.spawnSync(argv).exitCode });
  await removeSandboxFiles(oma, install, asAgent);
  expect(readdirSync(join(oma, 'sandbox'))).toEqual(['run']);
  expect(readdirSync(run).sort()).toEqual(['audit.jsonl', 'audit.jsonl.1']);
  expect(readFileSync(join(outside, 'file'), 'utf8')).toBe('kept');
  expect(hasSandboxFiles(oma)).toBe(false);

  await prepare();
  await expect(removeSandboxFiles(oma, install, async () => ({ code: 1 }))).rejects.toThrow('Could not empty');
  expect(hasSandboxFiles(oma)).toBe(true); // So the next start tries again.
});

test('the readiness check accepts only a healthy answer', async () => {
  const path = join(root, 's');
  expect(await brokerReady(path)).toBe(false);
  let answer = 'HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n';
  const server = createServer(client => client.once('data', () => { if (answer) client.end(answer); }));
  await new Promise<void>(resolve => server.listen(path, resolve));
  try {
    expect(await brokerReady(path)).toBe(false);
    answer = 'something else';
    expect(await brokerReady(path)).toBe(false);
    answer = '';
    expect(await brokerReady(path, 100)).toBe(false);
  } finally { server.close(); }
  expect(existsSync(path)).toBe(false);
});
