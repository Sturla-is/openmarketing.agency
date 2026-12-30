// The switch with a real supervisor and real processes. Docker, the agent services and the broker are small stand-ins.
import { afterEach, beforeEach, expect, spyOn, test as anyTest } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
import * as catalog from '../src/catalog-runtime';
import { run } from '../src/docker';
import * as agent from '../src/native-agent';
import * as bridge from '../src/native-app-manager';
import { nativeComposeSpec, nativeDeploymentSettings } from '../src/native-compose';
import * as docker from '../src/native-docker';
import { nativeStack } from '../src/native-stack';
import * as control from '../src/native-supervisor';
import * as release from '../src/release';
import { runSandbox, sandboxText } from '../src/sandbox-command';
import { readSandboxSetting, setSandboxEnabled, setSandboxMemory } from '../src/sandbox-setting';

const test = anyTest.skipIf(process.geteuid?.() === 0);
const version = '1.2.3', digest = 'ab'.repeat(32), image = `${release.sessionImageRepository}@sha256:${digest}`;
const cwd = process.cwd(), mask = process.umask();
let dir: string, oma: string, install: string, repo: string, supervisor: Promise<void> | undefined, brokerKey: string | undefined;
let mocks: { mockRestore(): void }[];
const read = (path: string) => { try { return fs.readFileSync(join(dir, path), 'utf8'); } catch { return ''; } };
const put = (path: string, text: string, mode = 0o600) => { fs.mkdirSync(join(dir, path, '..'), { recursive: true, mode: 0o700 }); fs.writeFileSync(join(dir, path), text, { mode }); };
const dockerCalls = () => read('docker.log').split('\n').filter(Boolean);
const order = () => read('.oma/agent/order').split('\n').filter(Boolean);
/** The agent services start at the same moment, so the order they report in is not fixed. */
const agentsStarted = ['start gateway', 'start kanban', 'start workspace'];
const serviceEnv = (service: string) => JSON.parse(read(`.oma/agent/env-${service}.json`)) as Record<string, string>;

const hermes = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2), env = process.env, home = env.HERMES_HOME;
const service = { gateway: 'gateway', serve: 'kanban', 'hermes_cli.oma_workspace.server': 'workspace', 'hermes_cli.oma_broker': 'broker' }[args[0] === '--run-module' ? args[1] : args[0]];
if (!service) { if (args.includes('ensure')) console.log('{"board":"maintenance"}'); process.exit(0); }
const note = text => fs.appendFileSync(home + '/order', text + ' ' + service + '\\n');
fs.writeFileSync(home + '/env-' + service + '.json', JSON.stringify({ ...env, PID: String(process.pid) }));
note('start');
process.on('SIGTERM', () => { note('stop'); process.exit(0); });
if (service === 'broker') {
  if (fs.existsSync(home + '/broken')) process.exit(78);
  fs.rmSync(env.OMA_BROKER_DIR + '/control.sock', { force: true });
  Bun.serve({ unix: env.OMA_BROKER_DIR + '/control.sock', fetch: () => Response.json({ status: 'ok' }) });
} else {
  const port = Number({ gateway: env.API_SERVER_PORT, kanban: args.at(-1), workspace: env.OMA_WORKSPACE_PORT }[service]);
  Bun.serve({ hostname: '127.0.0.1', port, fetch: () => Response.json({ status: 'ok', data: [], boards: [] }) });
}
`;
const python = `#!/bin/sh
case "$*" in
  *--read-native-credentials*) printf '{"gateway":"gateway-key","workspace":"${'c'.repeat(64)}"}' ;;
  *.oma-dashboard-token) printf dashboard-key ;;
esac
`;
// Files beside it say what this computer has: the version, the image, free kilobytes, and leftovers of a crash.
const fakeDocker = `#!/bin/sh
cd "$(dirname "$0")"
echo "$*" >> docker.log
case "$1 $2" in
  "info "*) echo $((8 * 1024 * 1024 * 1024)) ;;
  "version "*) [ -f down ] && { echo 'Cannot connect to the Docker daemon' >&2; exit 1; }; cat version ;;
  "run "*) for last; do :; done
    case "$*" in
      *rp_filter*) cat rp_filter ;;
      *"--network oma-check-"*) [ -f no-macvlan ] && { echo 'failed to create the macvlan port: operation not supported' >&2; exit 125; } ;;
      *sandbox-check-*) if [ -f closed ]; then echo "closed /root"; else [ -f lost ] || echo ok > "$last/file"; fi ;;
      *) [ -f unshared ] || echo shared; echo "overlay 1 1 $(cat free) 1% /" ;;
    esac ;;
  "image ls") cat tags 2>/dev/null ;;
  "image inspect") if echo "$*" | grep -q oma-session && [ ! -f image ]; then echo 'No such image' >&2; exit 1; fi; echo sha256:1 ;;
  "pull "*) [ -f offline ] && exit 1; touch image ;;
  "ps "*) cat containers 2>/dev/null ;;
  "network ls") cat networks 2>/dev/null ;;
  "rm "*) rm -f containers ;;
  "network rm") case "$3" in oma-check-*) ;; *) rm -f networks ;; esac ;;
  "compose "*) [ -f no-rm ] && echo "$*" | grep -q ' rm ' && { echo 'Docker is unwell' >&2; exit 1; }
    echo "$*" | grep -q ' ps ' && cat compose-ps 2>/dev/null ;;
esac
exit 0
`;

beforeEach(() => {
  if (process.geteuid?.() === 0) return;
  // A short path: this test is not about long ones.
  dir = fs.realpathSync(fs.mkdtempSync('/tmp/oma-sbx-'));
  fs.chownSync(dir, process.getuid!(), process.getgid!()); // macOS gives new files the group of their folder.
  oma = join(dir, '.oma');
  install = 'oma-0123456789abcdef';
  const folder = `.oma/agent-runtime/releases/${version}`, identity = agent.nativeCallerIdentity();
  repo = `${folder}/repo`;
  put(`${repo}/hermes_cli/oma_broker/__main__.py`, '');
  put(`${folder}/hermes`, hermes, 0o755);
  put(`${folder}/python`, python, 0o755);
  for (const name of ['site', 'tools']) fs.mkdirSync(join(dir, folder, name));
  put(`${folder}/manifest.json`, JSON.stringify({ runtime: { storePython: 'python', sitePackages: 'site', repoDir: 'repo', commands: { hermes: 'hermes' }, toolsDir: 'tools' } }));
  fs.chmodSync(join(oma, 'agent-runtime'), 0o755);
  fs.mkdirSync(join(oma, 'agent'), { mode: 0o700 });
  const settings = nativeDeploymentSettings(dir, false);
  delete settings.ingress;
  Object.assign(settings.ports, { gateway: 18_742, dashboard: 18_743, workspace: 18_744, appManager: 18_745, console: 18_746 });
  put('.oma/native-install.json', JSON.stringify({ schema: 1, agentUser: String(identity.uid), identity, consoleIdentity: identity, settings, sessionImage: image }));
  put('.oma/oma-native-stack.json', JSON.stringify({ schema: 2, version, session: image, images: {
    console: { ref: `ghcr.io/openmarketing-agency/oma-console@sha256:${digest}` }, camofox: `ghcr.io/jo-inc/camofox-browser@sha256:${digest}` },
  agent: Object.fromEntries(['amd64', 'arm64'].map(arch => [`linux/${arch}`, { asset: `oma-agent-v${version}-linux-${arch}.tar.gz`, sha256: digest }])) }));
  put('docker', fakeDocker, 0o755);
  put('version', '29.1.0');
  put('free', String(9 * 1024 ** 2));
  put('image', '');
  const env = { ...docker.installedBaseEnv, PATH: '/usr/bin:/bin', DOCKER_HOST: '' }, binary = join(dir, 'docker');
  brokerKey = undefined;
  mocks = [
    spyOn(docker, 'installedDocker').mockReturnValue({ binary, env, pin: { binary, host: 'unix:///fixture.sock' }, verify() {}, command: args => run(binary, args, true, env) }),
    spyOn(bridge, 'startNativeAppManager').mockImplementation(options => { brokerKey = options.credentials.brokerKey; return { async close() {}, hostname: '127.0.0.1', port: 0 }; }),
    spyOn(console, 'log').mockImplementation(() => {}), spyOn(console, 'warn').mockImplementation(() => {}),
  ];
  process.chdir(dir);
});
afterEach(async () => {
  if (process.geteuid?.() === 0) return;
  try { await stop(); }
  finally {
    for (const mock of mocks.reverse()) mock.mockRestore();
    process.chdir(cwd);
    process.umask(mask);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function start() {
  let failure: unknown;
  supervisor = nativeStack(dir, install).supervise(version, undefined, 'core');
  supervisor.catch(error => { failure = error; });
  await until(async () => { if (failure) throw failure; return (await control.queryAgentSupervisor(control.agentSocket, 'status').catch(() => null))?.phase === 'ready'; });
}
async function stop() {
  if (!supervisor) return;
  await control.queryAgentSupervisor(control.agentSocket, 'stop').catch(() => {});
  await supervisor.catch(() => {});
  supervisor = undefined;
}
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 400; i++) { if (await check()) return; await Bun.sleep(25); }
  throw new Error('The fixture did not reach the expected state.');
}
const names = (env: Record<string, string>) => Object.keys(env).filter(name => /^OMA_(BROKER|SESSION|INSTALL)|^HERMES_MANAGED|^DOCKER/.test(name));

/** As a release from before the sandbox. */
function withoutSessionImage() {
  for (const [path, key] of [['.oma/native-install.json', 'sessionImage'], ['.oma/oma-native-stack.json', 'session']]) {
    const data = JSON.parse(read(path!));
    delete data[key!];
    put(path!, JSON.stringify(data));
  }
}

test('without a choice the sandbox is on, and a release from before it starts as it always did', async () => {
  await start();
  expect(order()[0]).toBe('start broker');
  const status = await nativeStack(dir, install).status(JSON.parse(read('.oma/oma-native-stack.json')));
  expect(status.sandbox).toEqual({ enabled: true, active: true, sessions: 0 });
  await stop();
  fs.rmSync('.oma/agent/order');
  withoutSessionImage();
  await start();
  expect(order().sort()).toEqual(agentsStarted);
  expect((await nativeStack(dir, install).status(JSON.parse(read('.oma/oma-native-stack.json')), true)).sandbox).toEqual({ enabled: false, active: false });
  expect(fs.existsSync(join(oma, 'session-sandbox.json'))).toBe(false);
}, 30_000);

test.each(['turned off', 'an older release'])('off (%s): no broker and no Docker call, and status says nothing new', async why => {
  if (why === 'turned off') await setSandboxEnabled(oma, false); else withoutSessionImage();
  await start();
  expect(order().sort()).toEqual(agentsStarted);
  for (const service of agent.nativeAgentServices) expect(names(serviceEnv(service))).toEqual([]);
  expect(serviceEnv('gateway').PATH).toBe('/usr/local/bin:/usr/bin:/bin');
  expect(brokerKey).toBeUndefined();
  expect(dockerCalls().filter(call => /oma\.sandbox|image/.test(call))).toEqual([]);
  expect(fs.existsSync(join(oma, 'sandbox'))).toBe(false);
  expect(fs.existsSync(join(oma, 'logs', 'oma-broker.log'))).toBe(false);
  const manifest = JSON.parse(read('.oma/oma-native-stack.json'));
  const status = await nativeStack(dir, install).status(manifest);
  expect(status).not.toHaveProperty('sandbox');
  expect(status.services.map(({ name }) => name)).toEqual(['agent', 'gateway', 'kanban', 'workspace', 'console']);
  expect((await nativeStack(dir, install).status(manifest, true)).sandbox).toEqual({ enabled: false, active: false });
}, 20_000);

test('on: the broker starts first and stops last, comes back after a crash, and leftovers of this install are removed', async () => {
  await setSandboxEnabled(oma, true);
  put('containers', 'c1\nc2\n');
  put('networks', 'n1\n');
  await start();
  expect(order()[0]).toBe('start broker');
  expect(order().slice(1).sort()).toEqual(agentsStarted);
  const filters = `--filter label=oma.sandbox=1 --filter label=oma.install=${install}`;
  expect(dockerCalls().slice(0, 4)).toEqual([`ps --all --quiet ${filters}`, 'rm --force --volumes c1 c2', `network ls --quiet ${filters}`, 'network rm n1']);

  const run = join(oma, 'sandbox', 'run');
  for (const service of agent.nativeAgentServices) {
    expect(serviceEnv(service)).toMatchObject({ OMA_SESSION_SANDBOX: 'required', OMA_BROKER_DIR: run, OMA_SESSION_IMAGE: image, OMA_INSTALL_ID: install,
      HERMES_MANAGED_DIR: join(oma, 'sandbox', 'managed'), DOCKER_HOST: 'unix:///fixture.sock' });
    expect(serviceEnv(service)).not.toHaveProperty('OMA_BROKER_HOST_KEY_FILE');
    expect(serviceEnv(service).PATH.split(':')).toContain(dir);
  }
  const broker = serviceEnv('broker'), gateway = serviceEnv('gateway');
  expect(broker).not.toHaveProperty('DOCKER_HOST');
  expect(fs.readFileSync(broker.OMA_BROKER_HOST_KEY_FILE, 'utf8')).toBe(brokerKey!);
  // It runs the same commands as the gateway's terminal did, so it needs the same places.
  const own = (env: Record<string, string>) => Object.entries(env).sort().filter(([name]) => /^(OMA|HERMES)_/.test(name) && name !== 'OMA_BROKER_HOST_KEY_FILE');
  expect(own(broker)).toEqual(own(gateway));

  const manifest = JSON.parse(read('.oma/oma-native-stack.json'));
  put('containers', 'c3\n');
  const status = await nativeStack(dir, install).status(manifest);
  expect(status.sandbox).toEqual({ enabled: true, active: true, sessions: 1 });
  expect(status.services).toContainEqual({ name: 'broker', state: 'active', health: 'healthy' });

  process.kill(Number(broker.PID), 'SIGKILL');
  await until(() => order().filter(line => line === 'start broker').length === 2);
  expect(serviceEnv('broker').OMA_BROKER_GATE_PORT).toBe(broker.OMA_BROKER_GATE_PORT);
  expect(order()).not.toContain('stop gateway');

  await stop();
  expect(order().slice(-4)).toEqual(['stop workspace', 'stop kanban', 'stop gateway', 'stop broker']);
  expect(dockerCalls().slice(-3)).toContain('rm --force --volumes c3');

  // Turned off again: the next start has nothing of it left but the audit log.
  put('.oma/sandbox/run/audit.jsonl', '{}');
  await setSandboxEnabled(oma, false);
  await start();
  expect(names(serviceEnv('gateway'))).toEqual([]);
  expect(brokerKey).toBeUndefined();
  expect(fs.readdirSync(join(oma, 'sandbox'))).toEqual(['run']);
  expect(fs.readdirSync(run)).toEqual(['audit.jsonl']);
}, 40_000);

test('OMA does not start without the sandbox the owner asked for', async () => {
  const refused = async (reason: string) => {
    await expect(start()).rejects.toThrow(reason);
    supervisor = undefined;
    expect(order()).toEqual([]);
  };
  put('.oma/session-sandbox.json', 'damaged');
  await refused('Invalid sandbox setting');
  await setSandboxEnabled(oma, true);
  fs.rmSync(join(dir, repo, 'hermes_cli'), { recursive: true });
  await refused('has no session sandbox');
}, 20_000);

test('enable checks everything first and changes nothing when a check fails', async () => {
  await setSandboxEnabled(oma, false);
  const refused = async (reason: string | RegExp) => {
    await expect(runSandbox('enable', dir)).rejects.toThrow(reason);
    expect(readSandboxSetting(oma)).toEqual({ enabled: false });
    expect(dockerCalls().filter(call => /^(pull|tag|rm|image rm)/.test(call))).toEqual([]);
  };
  put('down', '');
  await refused("Docker can't be reached");
  fs.rmSync('down');
  put('version', '26.1.3');
  await refused('too old');
  put('version', '28.0.0');
  put('unshared', '');
  await refused('does not share the folder');
  fs.rmSync('unshared');
  put('free', String(200 * 1024));
  await refused(/free disk space/);
  fs.rmSync('image');
  put('free', String(2 * 1024 ** 2));
  await refused(/3 GB of free disk space/); // Enough to run, too little for the download.
  put('free', String(9 * 1024 ** 2));
  put('no-macvlan', '');
  put('rp_filter', '0\n0\n');
  await refused("echo 'net.ipv4.conf.all.rp_filter = 2' | sudo tee /etc/sysctl.d/90-oma.conf");
  fs.rmSync('no-macvlan');

  put('offline', '');
  await expect(runSandbox('enable', dir)).rejects.toThrow('pull');
  expect(readSandboxSetting(oma)).toEqual({ enabled: false });
  fs.rmSync('offline');

  put('image', '');
  put('closed', '');
  await expect(runSandbox('enable', dir)).rejects.toThrow("can't get through /root, and OMA's folders are below it");
  fs.rmSync('closed');
  put('lost', '');
  await expect(runSandbox('enable', dir)).rejects.toThrow("doesn't arrive there");
  fs.rmSync('lost');
  fs.rmSync('image');
  expect(readSandboxSetting(oma)).toEqual({ enabled: false });
  expect(fs.readdirSync(oma).filter(name => name.startsWith('sandbox-check'))).toEqual([]);

  const { result, text } = await runSandbox('enable', dir);
  expect(dockerCalls()).toContain(`pull ${image}`);
  const [tried] = dockerCalls().filter(call => call.includes('sandbox-check-')).slice(-1);
  expect(tried).toContain(`--user ${process.getuid!()}:${process.getgid!()} `);
  expect(tried).toContain(`,dst=${fs.realpathSync(oma)}/sandbox-check-`);
  expect(readSandboxSetting(oma)).toEqual({ enabled: true });
  expect(result).toEqual({ enabled: true, active: false, restart_needed: false });
  expect(text).toBe('Session sandbox: on. Agent commands run in containers once OMA starts.');

  fs.rmSync('image');
  expect((await runSandbox('status', dir)).result.problem).toContain('Run oma sandbox enable');
  put('down', '');
  expect((await runSandbox('disable', dir)).text).toBe('Session sandbox: off. Agent commands run directly on this computer.');
  expect(readSandboxSetting(oma)).toEqual({ enabled: false });
}, 30_000);

test('without macvlan OMA starts only when the computer drops what a session sends to it, and doctor says how to change that', async () => {
  await setSandboxEnabled(oma, true);
  put('no-macvlan', '');
  put('rp_filter', '0\n0\n');
  await expect(start()).rejects.toThrow('rp_filter');
  supervisor = undefined;
  expect(order()).toEqual([]);
  const manifest = JSON.parse(read('.oma/oma-native-stack.json')), look = (doctor?: boolean) => nativeStack(dir, install).status(manifest, doctor);
  expect((await look(true)).sandbox?.problem).toContain('sudo sysctl -p');
  expect((await look()).sandbox?.problem).toBeUndefined(); // `oma status` starts no container.

  put('rp_filter', '2\n0\n');
  await start();
  expect((await look(true)).sandbox).toEqual({ enabled: true, active: true, sessions: 0 });
  expect(dockerCalls().filter(call => /^network (create|rm) .*oma-check/.test(call)).length % 2).toBe(0);
}, 30_000);

test('uninstall lets go of the session images of this installation, and asks Docker for none when the sandbox was never used', async () => {
  withoutSessionImage();
  const manifest = JSON.parse(read('.oma/oma-native-stack.json')), removed = () => dockerCalls().filter(call => call.startsWith('image '));
  const own = [version, '1.2.2'].map(each => release.sessionImageTag(oma, each)), other = release.sessionImageTag(join(oma, 'other/.oma'), version);
  put('tags', [...own, other, 'oma-session:dev'].join('\n'));
  put('.oma/compose.native.yaml', '{}');
  await nativeStack(dir, install).uninstall(manifest);
  expect(removed()).toEqual([]);

  fs.renameSync(join(oma, 'oma-native-stack.uninstalled.json'), join(oma, 'oma-native-stack.json'));
  await setSandboxEnabled(oma, true);
  await nativeStack(dir, install).uninstall(manifest);
  expect(removed().slice(1)).toEqual(own.map(tag => `image rm ${tag}`));
}, 20_000);

test('enable names the webhook routes that would drop every event, and only those', async () => {
  const warned = () => (console.warn as unknown as { mock: { calls: string[][] } }).mock.calls.flat().join('\n');
  put('.oma/agent/config.yaml', 'platforms: {webhook: {extra: {routes: {plain: {prompt: x}, stripe: {script: filter.py}, off: {script: a.py, enabled: false}}}}}');
  put('.oma/agent/profiles/news__writer/config.yaml', 'platforms: {webhook: {enabled: false, extra: {routes: {unused: {script: a.py}}}}}');
  put('.oma/agent/profiles/broken/config.yaml', '{');
  put('.oma/agent/webhook_subscriptions.json', JSON.stringify({ github: { script: 'b.sh' }, other: { script: '' } }));
  await runSandbox('enable', dir);
  expect(warned()).toContain('these routes drop every event: github, stripe.');
  expect(readSandboxSetting(oma)).toEqual({ enabled: true });
}, 20_000);

test('with the sandbox on, an upgrade without a usable session image stops before it touches the running release', async () => {
  await setSandboxEnabled(oma, true);
  await start();
  const next: { session?: string } = JSON.parse(read('.oma/oma-native-stack.json'));
  Object.assign(next, { version: '1.2.4' });
  const manifests = spyOn(release, 'withNativeBundle').mockImplementation(async (_file, _platform, _dir, use) =>
    use(next as release.NativeManifest, { agent: 'agent.tar.gz', images: 'images.tar' }));
  const staged = spyOn(release, 'stageNativeAgent').mockResolvedValue('/fixture');
  const ingress = spyOn(catalog, 'validateCatalogIngress').mockResolvedValue(undefined as never);
  try {
    fs.rmSync('image');
    await expect(nativeStack(dir, install).apply('upgrade', { bundle: 'fixture' })).rejects.toThrow('its image is not local');
    put('image', '');
    delete next.session;
    await expect(nativeStack(dir, install).apply('upgrade', { bundle: 'fixture' })).rejects.toThrow('oma sandbox disable');
    expect(order().filter(line => line.startsWith('stop'))).toEqual([]);
    expect((await control.queryAgentSupervisor(control.agentSocket, 'status'))?.broker).toBe('active');
  } finally { manifests.mockRestore(); staged.mockRestore(); ingress.mockRestore(); }
}, 30_000);

test('an upgrade to the first release with the sandbox checks this computer first, says how to go without it, and then turns it on', async () => {
  withoutSessionImage();
  await start();
  const current = JSON.parse(read('.oma/oma-native-stack.json'));
  const next = { ...current, version: '1.2.4', session: image };
  put('.oma/agent-runtime/releases/1.2.4/manifest.json', '{}');
  const manifests = spyOn(release, 'withNativeBundle').mockImplementation(async (_file, _platform, _dir, use) =>
    use(next as release.NativeManifest, { agent: 'agent.tar.gz', images: 'images.tar' }));
  const staged = spyOn(release, 'stageNativeAgent').mockResolvedValue('/fixture');
  const ingress = spyOn(catalog, 'validateCatalogIngress').mockResolvedValue(undefined as never);
  const checked = spyOn(release, 'verifyNativeConsoleImage').mockRejectedValue(new Error('past the sandbox checks'));
  const upgrade = () => nativeStack(dir, install).apply('upgrade', { bundle: 'fixture' });
  try {
    put('version', '27.5.1');
    await expect(upgrade()).rejects.toThrow('Docker 27.5.1 is too old for the sandbox.');
    await expect(upgrade()).rejects.toThrow('run oma sandbox disable and try again');
    put('version', '29.1.0');
    put('lost', '');
    await expect(upgrade()).rejects.toThrow("doesn't arrive there");
    fs.rmSync('lost');
    await expect(upgrade()).rejects.toThrow('past the sandbox checks');
    // The owner's no needs none of them.
    await setSandboxEnabled(oma, false);
    put('version', '27.5.1');
    await expect(upgrade()).rejects.toThrow('past the sandbox checks');
    expect(order().filter(line => line.startsWith('stop'))).toEqual([]);
  } finally { for (const mock of [manifests, staged, ingress, checked]) mock.mockRestore(); }
}, 40_000);

test('a change on a running stack asks for a restart', async () => {
  await setSandboxEnabled(oma, false);
  await start();
  expect((await runSandbox('enable', dir)).result.restart_needed).toBe(true);
  expect(sandboxText({ enabled: true, active: false }, true)).toContain('still run directly on this computer. Run oma restart agent.');
  expect(sandboxText({ enabled: false, active: true }, true)).toContain('Run oma restart agent.');
  expect(sandboxText({ enabled: true, active: true, sessions: 2, problem: 'Docker is gone.' }, true)).toBe(
    'Session sandbox: on. Agent commands run in containers. Running now: 2.\nSession sandbox problem: Docker is gone.');
}, 20_000);

test('a release that would ignore a memory limit refuses one, and never reports it as used', async () => {
  await expect(runSandbox('memory', dir, '6g')).rejects.toThrow('Run oma upgrade first');
  expect(readSandboxSetting(oma)).toEqual({});
  await setSandboxMemory(oma, 6144); // As after going back to an older release.
  await start();
  expect(serviceEnv('gateway')).not.toHaveProperty('OMA_SESSION_MEMORY_MB');
  expect((await runSandbox('status', dir)).text).toContain('up to 6 GB for each container. Not used yet.');
  // Turned off: a restart would not use the limit, so nothing says it would.
  const { result, text } = await runSandbox('disable', dir);
  expect(result).toMatchObject({ enabled: false, memory_mb: 6144, restart_needed: true });
  expect(text).toContain('Session memory: up to 6 GB for each container, once the sandbox is on.');
  expect(text).not.toContain('Not used yet');
}, 20_000);

test('a memory limit fits in Docker, waits for a restart, and then reaches the launcher', async () => {
  put(`${repo}/hermes_cli/oma_broker/protocol.py`, 'ENV_MEMORY = "OMA_SESSION_MEMORY_MB"\n');
  await expect(runSandbox('memory', dir, '9g')).rejects.toThrow('Docker has 8192 MB of memory, less than 9 GB');
  put('down', '');
  await expect(runSandbox('memory', dir, '6g')).rejects.toThrow("Docker can't be reached");
  fs.rmSync('down');
  expect(readSandboxSetting(oma)).toEqual({});
  await start();
  expect(serviceEnv('gateway')).not.toHaveProperty('OMA_SESSION_MEMORY_MB');

  const { result, text } = await runSandbox('memory', dir, '6g');
  expect(result).toEqual({ enabled: true, active: true, memory_mb: 6144, sessions: 0, restart_needed: true });
  expect(text).toContain('Session memory: up to 6 GB for each container. Not used yet. Run oma restart agent.');
  expect((await runSandbox('status', dir)).result.restart_needed).toBe(true);

  await stop();
  await start();
  for (const service of ['gateway', 'broker']) expect(serviceEnv(service).OMA_SESSION_MEMORY_MB).toBe('6144');
  expect((await runSandbox('status', dir)).result).toEqual({ enabled: true, active: true, memory_mb: 6144, sessions: 0, restart_needed: false });
  const back = await runSandbox('memory', dir, 'default');
  expect(back.result).toEqual({ enabled: true, active: true, sessions: 0, restart_needed: true });
  expect(back.text).toContain('Session memory: the default limit for each container. Not used yet.');
}, 40_000);

test('a running Camofox gets the closed network with `oma restart agent`, its usual one back when the sandbox is off, and nothing before', async () => {
  const manifest = JSON.parse(read('.oma/oma-native-stack.json')), pin = JSON.parse(read('.oma/native-install.json')), compose = '.oma/compose.native.yaml';
  const image = manifest.images.camofox, console = manifest.images.console.ref;
  await setSandboxEnabled(oma, false);
  put('.oma/camofox.key', '12'.repeat(32));
  put('compose-ps', JSON.stringify([{ Service: 'camofox', State: 'running' }]));
  put(compose, nativeComposeSpec({ consoleImage: console, camofox: image, ...pin.identity, settings: pin.settings }));
  const open = JSON.parse(read(compose)).services.camofox;
  const started = spyOn(control, 'startAgentSupervisor').mockResolvedValue(false);
  const answers = spyOn(agent, 'loopbackRequest').mockImplementation(async () => Response.json({ ok: true }));
  const changes = async () => {
    fs.rmSync('docker.log', { force: true });
    await nativeStack(dir, install).lifecycle(manifest, 'restart', 'agent');
    return dockerCalls().filter(call => /^compose .* (stop|rm|up) |^network rm/.test(call)).map(call => call.replace(/^compose .*--profile browser /, '').replace(/ oma-native-[0-9a-f]+_/, ' '));
  };
  const up = 'up -d --pull never --wait --wait-timeout 150 camofox';
  try {
    expect(await changes()).toEqual([]); // Off: Camofox is left alone, and so is its Compose file.
    expect(JSON.parse(read(compose)).services.camofox).toEqual(open);
    expect(fs.existsSync(join(oma, 'sandbox'))).toBe(false);

    await setSandboxEnabled(oma, true);
    expect(await changes()).toEqual(['stop --timeout -1 camofox', 'rm --force camofox', 'network rm browser', up]);
    const closed = JSON.parse(read(compose)).services;
    expect(closed.camofox.ports).toBeUndefined();
    expect(closed['camofox-gate'].ports).toEqual(open.ports);
    expect(fs.statSync(join(oma, 'sandbox', 'camofox')).mode & 0o777).toBe(0o700); // Compose doesn't make it, and starts before the broker.
    expect(await changes()).toEqual([]); // Nothing to change: the tabs stay open.

    // A stopped Camofox stays stopped, and starts with the right network later.
    await setSandboxEnabled(oma, false);
    fs.rmSync('compose-ps');
    expect(await changes()).toEqual(['stop --timeout -1 camofox camofox-gate', 'rm --force camofox camofox-gate',
      'network rm browser-closed', 'network rm browser-gate']);
    expect(JSON.parse(read(compose)).services.camofox.ports).toEqual(open.ports);
    expect(JSON.parse(read(compose)).services['camofox-gate']).toBeUndefined();
  } finally { started.mockRestore(); answers.mockRestore(); }
}, 20_000);

test('Camofox follows the sandbox that runs, not a switch that waits for a restart', async () => {
  await setSandboxEnabled(oma, false);
  await start();
  await setSandboxEnabled(oma, true);
  const manifest = JSON.parse(read('.oma/oma-native-stack.json')), pin = JSON.parse(read('.oma/native-install.json')), compose = '.oma/compose.native.yaml';
  put('.oma/camofox.key', '12'.repeat(32));
  put(compose, nativeComposeSpec({ consoleImage: manifest.images.console.ref, camofox: manifest.images.camofox, ...pin.identity, settings: pin.settings }));
  const answers = spyOn(agent, 'loopbackRequest').mockImplementation(async () => Response.json({ ok: true }));
  try {
    // Without a broker a closed browser would have no web at all.
    await nativeStack(dir, install).lifecycle(manifest, 'restart', 'camofox');
    expect(read(compose)).not.toContain('camofox-gate');
  } finally { answers.mockRestore(); }
}, 20_000);

const changes = ['an upgrade to the first release with the sandbox', 'going back to a release from before it'];
test.each(changes.flatMap(change => [[change, 'the previous browser gets its ports back and the previous release runs again'],
  [change, 'the previous files come back even when Docker fails too']]))(
  'after %s fails, %s', async (change, outcome) => {
    const dockerFails = outcome.includes('Docker fails');
    const upgrade = change.startsWith('an upgrade'), next = '1.2.4', compose = '.oma/compose.native.yaml';
    const manifest = JSON.parse(read('.oma/oma-native-stack.json')), pin = JSON.parse(read('.oma/native-install.json'));
    const { session: _, ...before } = manifest;
    if (upgrade) withoutSessionImage();
    put('.oma/camofox.key', '12'.repeat(32));
    put('.oma/console/fixture', 'Console data');
    put(compose, nativeComposeSpec({ consoleImage: manifest.images.console.ref, camofox: manifest.images.camofox, ...pin.identity, settings: pin.settings,
      closedBrowser: upgrade ? undefined : pin.identity }));
    put('compose-ps', JSON.stringify([{ Service: 'camofox', State: 'running' }]));
    fs.cpSync(join(oma, `agent-runtime/releases/${version}`), join(oma, `agent-runtime/releases/${next}`), { recursive: true });
    const candidate = { ...(upgrade ? manifest : before), version: next, agent: Object.fromEntries(Object.entries(manifest.agent).map(([platform, item]) =>
      [platform, { ...item as object, asset: `oma-agent-v${next}-${platform.replace('/', '-')}.tar.gz` }])) };
    let running: string | null = version;
    const mocks = [
      spyOn(release, 'withNativeBundle').mockImplementation(async (_file, _platform, _dir, use) => use(candidate, { agent: 'agent.tar.gz', images: 'images.tar' })),
      spyOn(release, 'stageNativeAgent').mockResolvedValue('/fixture'),
      spyOn(release, 'verifyNativeConsoleImage').mockResolvedValue(`sha256:${digest}`),
      spyOn(catalog, 'validateCatalogIngress').mockResolvedValue(undefined as never),
      spyOn(catalog, 'withCatalogUpgradeLock').mockImplementation((async (_oma: string, work: () => Promise<unknown>) => work()) as never),
      spyOn(agent, 'loopbackRequest').mockImplementation(async () => Response.json({ ok: true })),
      spyOn(agent, 'nativeAgent').mockReturnValue({ setup: async () => ({ credentialsChanged: false }), configureCamofox: async () => {},
        prepareDependencies: async () => true, readiness: async () => ({ ready: true, services: {} }), releasesInUse: async () => ({}) } as never),
      spyOn(control, 'queryAgentSupervisor').mockImplementation((async () => running && { version: running, phase: 'ready', credentialsChanged: false,
        services: { gateway: 'active', kanban: 'active', workspace: 'active' }, ...(running === version && !upgrade ? { broker: 'active' } : {}) }) as never),
      spyOn(control, 'stopAgentSupervisor').mockImplementation((async () => { running = null; }) as never),
      spyOn(control, 'startAgentSupervisor').mockImplementation(async started => {
        if (started === next) {
          if (dockerFails) put('no-rm', '');
          throw new Error('the new agent did not become ready');
        }
        running = started;
        return false;
      }),
    ];
    try {
      const stack = nativeStack(dir, install), kept = read(compose), keptManifest = read('.oma/oma-native-stack.json');
      const message = dockerFails ? /^the new agent did not become ready; rollback failed: / : /^the new agent did not become ready$/;
      if (upgrade) await expect(stack.apply('upgrade', { bundle: 'fixture' })).rejects.toThrow(message);
      else {
        const id = 'pre-1.2.4-Ab12';
        for (const [name, data] of [['oma-native-stack.json', candidate], ['native-install.json', { ...pin, sessionImage: undefined }]] as const) {
          put(`.oma/backups/${id}/${name}`, JSON.stringify(data));
        }
        put(`.oma/backups/${id}/agent/fixture`, 'Agent data');
        put(`.oma/backups/${id}/console/fixture`, 'Console data');
        await expect(stack.rollBack(id)).rejects.toThrow(message);
      }
      expect(read(compose)).toBe(kept);
      expect(read('.oma/oma-native-stack.json')).toBe(keptManifest);
      if (dockerFails) return;
      expect(running).toBe(version);
      const [first, second] = [['camofox'], ['camofox', 'camofox-gate']].sort((a, b) => upgrade ? a.length - b.length : b.length - a.length);
      const calls = dockerCalls().filter(call => /^compose .* (rm|up) /.test(call)).map(call => call.replace(/^compose .*--profile browser /, ''));
      const up = 'up -d --pull never --wait --wait-timeout 150 camofox';
      expect(calls).toEqual([`rm --force ${first!.join(' ')}`, up, `rm --force ${second!.join(' ')}`, up]);
    } finally { for (const mock of mocks) mock.mockRestore(); }
  }, 40_000);
