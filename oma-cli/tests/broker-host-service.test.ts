import { expect, spyOn, test } from 'bun:test';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { appAddresses, appCopies, reconnectEvery, tunnelControl, tunnelReconnect } from '../src/broker-host-actions';
import { changes, looks } from '../src/broker-host-commands';
import { planLife } from '../src/broker-host-plans';
import { cliRunner, hostSecrets, lastPart, withoutSecrets, type CliResult } from '../src/broker-host-run';
import { brokerHostService, type BrokerHostOptions } from '../src/broker-host-service';
import { setConsoleEditPolicy } from '../src/console-edit-policy';
import { AppBridgeError, serveHostAppManager, type AppManagerBackend, type AppRequest } from '../src/host-app-manager';
import * as hosting from '../src/hosting-command';
import { incidentJournal } from '../src/incidents';
import * as connector from '../src/managed-tunnel-connector';
import { startNativeAppManager } from '../src/native-app-manager';
import type { TunnelSample } from '../src/tunnel-health';
import { catalogFixture, containerId } from './fixtures/catalog-runtime';

const operator = 'a'.repeat(64), reader = 'b'.repeat(64), provisioner = 'c'.repeat(64), broker = 'd'.repeat(64);
const maintenance = { profile: 'maintenance', campaign_id: null };
const deployment = 'cd697359-4249-4790-a07c-93de711ef66e';
type Call = (path: string, body?: unknown, key?: string) => Promise<{ status: number; data: any }>;
type Setup = { call: Call; ran: string[][]; did: AppRequest[]; clock: { now: number }; oma: string;
  answers: (argv: string[]) => Partial<CliResult> | undefined; fixture: Parameters<Parameters<typeof catalogFixture>[0]>[0] };

/** The real listener with a made-up CLI and app manager behind it. */
function host(use: (setup: Setup) => Promise<void>, extra: Partial<BrokerHostOptions> = {}, app: Partial<AppManagerBackend> = {}) {
  return catalogFixture(async fixture => {
    await fixture.configure();
    const ran: string[][] = [], did: AppRequest[] = [], clock = { now: Date.now() };
    const setup = { ran, did, clock, oma: fixture.oma, fixture, answers: () => undefined } as unknown as Setup;
    const adapter: AppManagerBackend = {
      inventory: async () => ({ instance_id: 'inst_fixture', initialized: true, apps: ['wordpress', 'ghost'].map(id => ({
        app_id: id, name: id, description: '', version: '1', installable: true, settings: [{ name: 'ADMIN_PASSWORD', required: false, secret: true }, { name: 'TITLE', required: false }],
        deployment: id === 'wordpress' ? { deployment_id: deployment, version: '1', state: 'running', url: null } : null })) }),
      preview: async request => ({ steps: [`Plan ${request.action}`], revision: JSON.stringify(request) }),
      execute: async request => { did.push(request); }, ...app,
    };
    const run = async (argv: string[]) => {
      ran.push(argv);
      const plan = { ok: true, data: { targets: ['wordpress'], steps: ['x'] } };
      return { exit: 0, stdout: argv.includes('--plan') ? JSON.stringify(plan) : 'fine\n', stderr: '', ...setup.answers(argv) };
    };
    const service = brokerHostService({ dir: join(fixture.oma, '..'), adapter, docker: fixture.docker, run, policy: () => ({}), now: () => clock.now, ...extra });
    const server = serveHostAppManager({ port: 0, operatorKey: operator, inventoryKey: reader, provisionKey: provisioner, adapter, broker: { key: broker, service } });
    setup.call = async (path, body, key = broker) => {
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
      return { status: response.status, data: await response.json() };
    };
    try { await use(setup); } finally { await server.close(); }
  });
}
const ask = (call: Call, command: string, input: object = { app: 'wordpress' }) => call('/broker/changes', { command, input, by: maintenance });
const answer = (call: Call, id: string, approve = true, key = operator) => call(`/broker/approvals/${id}`, { approve }, key);
async function settled(call: Call, id: string) {
  for (let i = 0; i < 300; i++) {
    const { approval } = (await call(`/broker/changes/${id}`)).data;
    if (approval.state !== 'running') return approval;
    await Bun.sleep(5);
  }
  throw new Error('The change did not end.');
}

test('the broker key opens only its own routes, and only the operator key answers', () => host(async ({ call, ran, did }) => {
  const { approval } = (await ask(call, 'apps restart')).data;
  for (const key of [reader, provisioner, 'e'.repeat(64)]) {
    for (const path of ['/broker/look', '/broker/changes', '/broker/verify']) expect([401, 403]).toContain((await call(path, {}, key)).status);
    expect([401, 403]).toContain((await answer(call, approval.id, true, key)).status);
  }
  expect((await call('/broker/look', { command: 'status', input: {} }, operator)).status).toBe(404);
  for (const path of ['/apps', '/apps/wordpress/config', '/incidents', '/maintenance', '/sandbox', '/console/domain']) expect((await call(path)).status).toBe(403);
  expect((await call('/apps/plan', { action: 'restart', app_id: 'wordpress', deployment_id: deployment })).status).toBe(403);
  expect((await call('/broker/approvals')).status).toBe(403);
  expect((await answer(call, approval.id, true, broker)).status).toBe(403);
  expect((await call(`/broker/changes/${approval.id}`, { approve: true })).status).toBe(404);
  expect((await call(`/broker/changes/${approval.id}`)).data.approval.state).toBe('pending');
  expect(did).toEqual([]);
  expect(ran).toEqual([]);
}));

test('looking runs one fixed command, whatever the fields hold', () => host(async ({ call, ran }) => {
  const look = (command: string, input: unknown = {}, json = false) => call('/broker/look', { command, input, json });
  expect((await look('apps logs', { app: 'wordpress', tail: 50, since: '30m', service: 'db' }, true)).data).toEqual({ exit: 0, stdout: 'fine\n', stderr: '' });
  expect((await look('logs', { target: 'agent' })).status).toBe(200);
  expect(ran).toEqual([['apps', 'logs', 'wordpress', '--tail', '50', '--since', '30m', '--service', 'db', '--output', 'json'], ['logs', 'agent']]);
  for (const command of ['apps credentials', 'apps exec', 'apps overrides', 'apps restart', 'apps backup init', 'sandbox disable', 'tunnel setup', 'mcp key list',
    'maintenance enable', 'upgrade', 'toString', '__proto__', '']) expect((await look(command, { app: 'wordpress' })).status, command).toBe(403);
  for (const [command, input] of Object.entries({
    'apps logs': [{ app: '--help' }, { app: 'wordpress', tail: 5000 }, { app: 'wordpress', follow: true }, { app: 'wordpress', since: '--follow' }, { app: 'wordpress', service: '-f' }, {}],
    'apps status': [{ app: '../x' }, { app: 'a b' }, { home: '/tmp' }], logs: [{ target: 'supervisor' }, { target: 'agent', follow: true }],
    'incidents list': [{ cursor: '--output' }], 'apps history': [{ op: '../../secrets' }], status: [{ app: 'wordpress' }, 'x'],
  })) for (const fields of input) expect((await look(command, fields)).status, `${command} ${JSON.stringify(fields)}`).toBe(400);
  expect((await look('logs', { target: 'agent' }, true)).status).toBe(400);
  expect(ran).toHaveLength(2);
}));

test('keys kept on the host and anything shaped like one are hidden, and a long log keeps its end', () => host(async setup => {
  const { oma, call } = setup;
  await mkdir(join(oma, 'keys'));
  await writeFile(join(oma, 'keys', 'gateway.key'), 'gateway-key-value');
  await mkdir(join(oma, 'agent', 'profiles', 'spring__writer'), { recursive: true });
  await writeFile(join(oma, 'agent', 'profiles', 'spring__writer', '.env'), 'export SOME_API_KEY="profile value 1"\nLANGUAGE=ordinary-word\n');
  await writeFile(join(oma, 'agent', 'auth.json'), JSON.stringify({ providers: [{ access_token: 'oauth-token-value', name: 'ordinary-name' }] }));
  const lines = ['gateway-key-value', 'profile value 1', 'oauth-token-value', 'Authorization: Bearer abcdefgh12345678', 'postgres://oma:hunter22@db/x',
    'db_password=correcthorse', 'GET /x?token=abcdef123', 'sk-abcdefghijklmnopqrstuv'];
  setup.answers = () => ({ stdout: `${'old line\n'.repeat(200_000)}${lines.join('\n')}\nordinary-word ordinary-name\n`, stderr: 'gateway-key-value' });
  const { stdout, stderr } = (await call('/broker/look', { command: 'logs', input: { target: 'agent' } })).data;
  for (const secret of ['gateway-key-value', 'profile value 1', 'oauth-token-value', 'abcdefgh12345678', 'hunter22', 'correcthorse', 'abcdef123', 'sk-abc']) {
    expect(stdout + stderr).not.toContain(secret);
  }
  expect(stdout.endsWith('ordinary-word ordinary-name\n')).toBe(true);
  expect(stdout.startsWith('[The start is left out.]\nold line\n')).toBe(true);
  expect(stdout.length).toBeLessThan(1024 * 1024 + 100);
  expect((await call('/broker/look', { command: 'status', input: {}, json: true })).data).toMatchObject({ exit: 1, stdout: '' });
  expect(lastPart('short', 10)).toBe('short');
  expect(withoutSecrets('{"secret": true, "token": "missing-copy"}', await hostSecrets(oma, setup.fixture.ctx))).toBe('{"secret": true, "token": "missing-copy"}');
}));

test('a change waits for the owner, runs once, and its answer counts for nothing else', () => host(async ({ call, did, ran }) => {
  const first = (await ask(call, 'apps restart')).data.approval, second = (await ask(call, 'apps stop')).data.approval;
  expect(first).toMatchObject({ agent: 'maintenance', campaign_id: null, target: 'wordpress', action: 'apps restart', summary: 'Restart wordpress', irreversible: false, state: 'pending', result: null });
  expect(first.details.length).toBeGreaterThan(0);
  expect((await ask(call, 'apps restart')).data.approval.id).toBe(first.id);
  expect((await call('/broker/approvals', undefined, operator)).data.approvals.map((item: any) => item.id)).toEqual([second.id, first.id]);
  await Bun.sleep(20);
  expect(did).toEqual([]);

  const both = await Promise.all([answer(call, first.id), answer(call, first.id)]);
  expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(await settled(call, first.id)).toMatchObject({ state: 'done' });
  expect(did).toEqual([{ action: 'restart', app_id: 'wordpress', deployment_id: deployment }]);
  expect((await answer(call, first.id)).status).toBe(409);
  expect((await call(`/broker/changes/${second.id}`)).data.approval.state).toBe('pending');

  expect((await answer(call, second.id, false)).data.approval.state).toBe('refused');
  expect((await answer(call, second.id)).status).toBe(409);
  expect((await answer(call, `host-${'0'.repeat(32)}`)).status).toBe(404);
  expect((await call(`/broker/approvals/${second.id}`, { approve: 'yes' }, operator)).status).toBe(400);
  expect(did).toHaveLength(1);
  expect(ran).toEqual([]);
}));

test('a preview asks nobody, and what the host does not offer can never be asked for', () => host(async ({ call, did }) => {
  const plan = await call('/broker/changes', { command: 'apps stop', input: { app: 'wordpress' }, by: maintenance, preview: true });
  expect(plan.data).toMatchObject({ title: 'Stop wordpress' });
  for (const command of ['apps credentials', 'apps exec', 'app-copy allow', 'sandbox disable', 'apps backup prune', 'constructor']) {
    expect((await ask(call, command)).status, command).toBe(403);
  }
  for (const [command, input] of [['apps stop', { app: '--all' }], ['apps remove', { app: 'wordpress', purge: true }], ['apps restore', { app: 'wordpress', snapshot: 'latest' }],
    ['apps install', { app: 'ghost', settings: { 'x y': '1' } }], ['console domain set', { url: '--help' }], ['tunnel sync', { publish: ['--apply'] }]] as const) {
    expect((await ask(call, command, input)).status, command).toBe(400);
  }
  expect((await ask(call, 'apps start', { app: 'ghost' })).status).toBe(404);
  const secret = await ask(call, 'apps install', { app: 'ghost', settings: { ADMIN_PASSWORD: 'x' } });
  expect(secret.status).toBe(422);
  expect(secret.data.error).toContain('ADMIN_PASSWORD');
  expect((await call('/broker/approvals', undefined, operator)).data).toEqual({ approvals: [] });
  expect(did).toEqual([]);
}));

test('an approved plan is refused when the app changed after it was asked for', () => host(async setup => {
  const { call, did, ran, fixture } = setup;
  await fixture.install('wordpress');
  const restart = (await ask(call, 'apps restart')).data.approval, update = (await ask(call, 'apps update')).data.approval;
  await fixture.ctx.saveApp({ ...await fixture.ctx.app('wordpress'), desired_state: 'stopped' });
  for (const { id } of [restart, update]) {
    expect((await answer(call, id)).status).toBe(200);
    expect(await settled(call, id)).toMatchObject({ state: 'failed', result: expect.stringContaining('OMA did nothing') });
  }
  const again = (await ask(call, 'apps update')).data.approval;
  setup.answers = argv => argv.includes('--plan') ? { stdout: JSON.stringify({ ok: true, data: { targets: ['wordpress'], steps: ['another version'] } }) } : undefined;
  await answer(call, again.id);
  expect(await settled(call, again.id)).toMatchObject({ state: 'failed' });
  expect(did).toEqual([]);
  expect(ran.every(argv => argv.includes('--plan'))).toBe(true);
}));

test('CLI changes are planned first, applied as shown, and a restore needs no words from the agent', () => host(async setup => {
  const { call, ran } = setup;
  const { approval } = (await ask(call, 'apps restore', { app: 'wordpress', snapshot: 'abcdef12' })).data;
  expect(approval).toMatchObject({ irreversible: true, target: 'wordpress' });
  await answer(call, approval.id);
  expect(await settled(call, approval.id)).toMatchObject({ state: 'done', result: 'fine\n' });
  const plan = ['apps', 'restore', 'wordpress', '--snapshot', 'abcdef12'], json = ['--output', 'json'];
  expect(ran).toEqual([[...plan, '--plan', ...json], [...plan, '--plan', ...json], [...plan, '--confirm', 'wordpress', ...json]]);
  setup.answers = argv => argv.includes('--plan') ? { exit: 9, stdout: JSON.stringify({ ok: false, error: { message: 'App ghost is not installed' } }) } : undefined;
  expect((await ask(call, 'apps setup', { app: 'ghost' })).data).toEqual({ error: 'App ghost is not installed' });
  setup.answers = argv => argv.includes('--plan') ? { stdout: JSON.stringify({ ok: true, data: { targets: [], steps: ['x'] } }) } : undefined;
  expect((await ask(call, 'apps update')).data.error).toContain('up to date');
  expect((await ask(call, 'tunnel sync', { publish: ['blog.example.test'] })).data.error).toContain('no saved Cloudflare token');
}));

test('requests expire, and nobody can fill the list', () => host(async ({ call, clock, did }) => {
  const { approval } = (await ask(call, 'apps restart')).data;
  clock.now += planLife + 1;
  expect((await answer(call, approval.id)).status).toBe(409);
  expect((await call(`/broker/changes/${approval.id}`)).data.approval.state).toBe('expired');
  const statuses = [];
  for (let i = 0; i < 17; i++) statuses.push((await ask(call, 'apps install', { app: 'ghost', settings: { TITLE: `t${i}` } })).status);
  expect(statuses.slice(0, 16).every(status => status === 200)).toBe(true);
  expect(statuses[16]).toBe(429);
  expect(did).toEqual([]);
}));

test('the host operator\'s own limits and a running stack operation also hold for approvals', async () => {
  let allowed = true, busy = false;
  await host(async ({ call, ran }) => {
    const { approval } = (await ask(call, 'apps domain add', { app: 'wordpress', host: 'blog.example.test' })).data;
    allowed = false;
    expect((await answer(call, approval.id)).status).toBe(403);
    expect((await ask(call, 'apps domain refresh')).status).toBe(403);
    allowed = true;
    busy = true;
    expect((await answer(call, approval.id)).status).toBe(429);
    expect((await call('/broker/verify', { app: 'wordpress' })).status).toBe(429);
    expect((await call(`/broker/changes/${approval.id}`)).data.approval.state).toBe('pending');
    busy = false;
    await answer(call, approval.id);
    expect(await settled(call, approval.id)).toMatchObject({ state: 'done' });
    expect(ran.at(-1)).toEqual(['apps', 'domain', 'add', 'wordpress', 'blog.example.test', '--output', 'json']);
    await call('/broker/verify', { app: 'wordpress' });
    expect(ran.at(-1)).toEqual(['apps', 'verify', 'wordpress', '--output', 'json']);
    expect((await call('/broker/verify', { app: 'wordpress', repair: true })).status).toBe(400);
  }, { policy: () => ({ 'apps.domains': allowed }), stackBusy: () => busy });
});

test('an install gives the app its address, and a failed change says why', async () => {
  const published: string[] = [];
  let fail = false;
  await host(async ({ call }) => {
    const install = (await ask(call, 'apps install', { app: 'ghost', settings: { TITLE: 'News' } })).data.approval;
    expect(install.details).toContain('Set TITLE to News');
    await answer(call, install.id);
    expect(await settled(call, install.id)).toMatchObject({ state: 'done' });
    expect(published).toEqual(['ghost']);
    fail = true;
    const remove = (await ask(call, 'apps remove')).data.approval;
    await answer(call, remove.id);
    expect(await settled(call, remove.id)).toMatchObject({ state: 'failed', result: expect.stringContaining('campaigns') });
  }, { afterInstall: async app => { published.push(app); } }, { execute: async () => { if (fail) throw new AppBridgeError('bound'); } });
});

test('the connector restarts only while the host finds the tunnel down, with a pause between tries', async () => {
  let sample: TunnelSample = { expected: false }, restarts = 0, now = 0, works = false;
  const signal = new AbortController().signal;
  const reconnect = tunnelReconnect({ sample: async () => sample, restart: async () => { restarts++; return works; } }, () => now);
  await expect(reconnect(signal)).rejects.toThrow(/nothing to reconnect/);
  for (const up of [{ expected: true, connector: 'ready', reachable: false }, { expected: true, connector: 'not-ready', reachable: true }] as const) {
    sample = up;
    expect((await reconnect(signal)).status).toBe('up');
  }
  expect(restarts).toBe(0);
  sample = { expected: true, connector: 'not-ready', reachable: false };
  expect((await reconnect(signal)).status).toBe('down');
  now += reconnectEvery - 1;
  await expect(reconnect(signal)).rejects.toThrow(/Try again in 1 min/);
  now += 1;
  works = true;
  const both = await Promise.allSettled([reconnect(signal), reconnect(signal)]);
  expect(both.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
  expect(restarts).toBe(2);
});

test('a restart of the connector keeps its saved state and touches nothing else', () => catalogFixture(async ({ oma, docker, configure }) => {
  await configure();
  const order: string[] = [], settings = { console: { OMA_APP_URL: 'http://localhost:3000' } } as unknown as ReturnType<typeof hosting.hostingSettingsFor>;
  let state: 'starting' | 'ready' = 'starting';
  const spies = [
    spyOn(hosting, 'hostingSettingsFor').mockReturnValue(settings),
    spyOn(connector, 'stopManagedConnector').mockImplementation(async () => { order.push('stop'); }),
    spyOn(connector, 'startManagedConnector').mockImplementation(async (_oma, _docker, used) => { expect(used).toBe(settings); order.push('start'); }),
    spyOn(connector, 'managedConnectorStatus').mockImplementation(async () => { const now = state; state = 'ready'; return { state: now }; }),
  ];
  try {
    const control = tunnelControl(join(oma, '..'), docker), { signal } = new AbortController();
    expect(await control.sample(signal)).toEqual({ expected: false });
    expect(await control.restart(signal)).toBe(true);
    expect(order).toEqual(['stop', 'start']);
  } finally { for (const spy of spies) spy.mockRestore(); }
}));

test('an app copy runs only after the owner allowed that very container', () => catalogFixture(async ({ oma, docker, configure }) => {
  const container = { id: containerId(1), name: '/spring-app', running: false, labels: null as Record<string, string> | null,
    ports: { '5000/tcp': [{ HostIp: '127.0.0.1', HostPort: '5000' }] } as Record<string, { HostIp: string; HostPort: string }[] | null> };
  const calls: string[][] = [];
  const copies = appCopies(oma, docker, async (_ctx, args) => {
    calls.push(args);
    if (args[1] !== 'inspect') { container.running = args[1] === 'start'; return { exitCode: 0, stdout: '', stderr: '' }; }
    return args.at(-1) === container.name.slice(1) ? { exitCode: 0, stdout: JSON.stringify(container), stderr: '' }
      : { exitCode: 1, stdout: '', stderr: `Error: No such container: ${args.at(-1)}` };
  });
  await mkdir(oma, { recursive: true, mode: 0o700 });
  await configure();
  await host(async ({ call }) => {
    const copy = (action: string, campaign_id: string | null = 'spring') => call('/broker/app-copy', { action, by: { profile: 'spring__producer', campaign_id } });
    const open = async (campaign_id = 'spring') => (await call('/broker/app-copy/addresses', { campaign_id })).data.addresses;
    expect((await copy('stop')).status).toBe(403);
    expect((await copy('start', 'autumn')).status).toBe(404);
    expect((await copy('start', null)).status).toBe(400);
    expect((await copy('start', '../x')).status).toBe(400);
    expect((await copy('remove')).status).toBe(400);
    const { approval } = (await copy('start')).data;
    expect(approval).toMatchObject({ agent: 'spring__producer', campaign_id: 'spring', state: 'pending' });
    expect(container.running).toBe(false);
    container.running = true; // The owner started it, but has not said yes.
    expect(await open()).toEqual([]);
    container.running = false;
    await answer(call, approval.id);
    expect(await settled(call, approval.id)).toMatchObject({ state: 'done', result: 'spring-app is running. Open it at http://spring-app:5000' });
    expect(container.running).toBe(true);
    const address = { host: 'spring-app', port: 5000, ip: '127.0.0.1', tls: false };
    expect(await open()).toEqual([address]);
    expect(await open('autumn')).toEqual([]);
    expect((await call('/broker/app-copy/addresses', { campaign_id: '../x' })).status).toBe(400);
    expect((await call('/broker/app-copy/addresses', { campaign_id: 'spring' }, operator)).status).toBe(404);
    expect((await copy('stop')).data).toEqual({ status: 'stopped', message: 'spring-app is stopped.' });
    expect(await open()).toEqual([]);
    expect((await copy('start')).data).toEqual({ status: 'running', message: 'spring-app is running. Open it at http://spring-app:5000' });
    const ports = container.ports, at = (HostIp: string, HostPort: string) => [{ HostIp, HostPort }];
    // Not on loopback, not TCP, not published, or a port of OMA itself: the Console, its app ingress and the browser screen.
    container.ports = { '1/tcp': at('192.0.2.7', '5001'), '2/udp': at('127.0.0.1', '5002'), '3/tcp': null, '4/tcp': at('127.0.0.1', '3000'),
      '5/tcp': at('0.0.0.0', '18080'), '6/tcp': at('127.0.0.1', '9378') };
    expect(await open()).toEqual([]);
    expect((await copy('start')).data.message).toContain('The owner has to publish its port on 127.0.0.1');
    container.ports = { '80/tcp': [...at('0.0.0.0', '5003'), ...at('::', '5003')], ...ports };
    expect((await copy('start')).data.message).toEndWith('Open it at http://spring-app:5003 or http://spring-app:5000');
    container.ports = ports;
    expect(calls.filter(args => args[1] !== 'inspect')).toEqual([['container', 'start', containerId(1)], ['container', 'stop', '--time', '20', containerId(1)], ['container', 'start', containerId(1)]]);
    container.id = containerId(2); // Another container took the name.
    expect(await open()).toEqual([]);
    expect((await copy('stop')).status).toBe(403);
    const { approval: second } = (await copy('start')).data;
    container.id = containerId(3);
    await answer(call, second.id);
    expect(await settled(call, second.id)).toMatchObject({ state: 'failed' });
    container.labels = { 'oma.managed': 'true' };
    expect((await copy('start')).status).toBe(403);
  }, { copies });
  expect(JSON.parse(await readFile(join(oma, 'app-copies.json'), 'utf8'))).toEqual({ spring: containerId(1) });
  expect((await stat(join(oma, 'app-copies.json'))).mode & 0o777).toBe(0o600);
}));

test('recovery needs the incident\'s own card, and keeps its one guarded try', () => catalogFixture(async ({ oma, ctx, docker, configure, install, setScenario, calls }) => {
  await configure();
  const deployment_id = await install('wordpress'), project = ctx.appProject('wordpress'), ingress = ctx.appProject('traefik');
  await install('traefik');
  await setScenario({ services: { [project]: ['wordpress'], [ingress]: ['traefik'] }, containers: [
    { app: 'wordpress', project, service: 'wordpress', container_id: containerId(1), state: 'exited' },
    { app: 'traefik', project: ingress, service: 'traefik', container_id: containerId(2), state: 'running', health: 'healthy' }] });
  const journal = incidentJournal(oma);
  const { id } = journal.record({ source: 'catalog', target: 'wordpress', app_id: 'wordpress', instance_id: 'inst_fixture', deployment_id, evidence: { reason: 'exited' } });
  journal.delivered(journal.due()!, 't_card');
  await setConsoleEditPolicy(oma, 'apps.domains', false);
  const server = startNativeAppManager({ oma, ports: { appManager: 0, workspace: 18643 }, docker, incidents: journal,
    credentials: { operatorKey: operator, inventoryKey: reader, workspaceKey: 'f'.repeat(64), brokerKey: broker } });
  const call = async (path: string, body?: object, key = broker) => {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const recover = async (task_id: string, incident_id = id) => (await call('/broker/recover', { incident_id, task_id })).data;
  const starts = async () => (await calls()).filter(({ args }) => args[0] === 'start').map(({ args }) => args);
  try {
    await call('/apps', undefined, operator); // The first request waits for the start's own look at the apps.
    expect(await recover('t_other')).toEqual({ status: 'refused' });
    expect(await recover('t_card', deployment_id)).toEqual({ status: 'stale' });
    expect(await starts()).toEqual([]);
    expect(await recover('t_card')).toEqual({ status: 'started' });
    expect(await recover('t_card')).toEqual({ status: 'healthy' });
    expect(await starts()).toEqual([['start', containerId(1)]]);
    expect((await call('/broker/changes', { command: 'apps domain refresh', input: { app: 'wordpress' }, by: maintenance })).status).toBe(403);
    expect((await call('/sandbox', undefined, operator)).data).toEqual({ enabled: true, editable: false, operation: null });
  } finally { await server.close(); journal.close(); }
  expect(() => startNativeAppManager({ oma, ports: { appManager: 0, workspace: 18643 }, docker,
    credentials: { operatorKey: operator, inventoryKey: reader, workspaceKey: broker, brokerKey: broker } })).toThrow(/different keys/);
}), 20_000);

test('without a broker key there are no broker routes', () => catalogFixture(async ({ oma, docker, configure }) => {
  await configure();
  const server = startNativeAppManager({ oma, ports: { appManager: 0, workspace: 18643 }, docker, credentials: { operatorKey: operator, inventoryKey: reader, workspaceKey: 'f'.repeat(64) } });
  const get = async (path: string, key: string) => fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { Authorization: `Bearer ${key}` } });
  try {
    expect((await get('/broker/approvals', operator)).status).toBe(404);
    expect((await get('/broker/approvals', broker)).status).toBe(401);
    expect(await (await get('/sandbox', operator)).json()).toEqual({ enabled: false, editable: false, operation: null });
  } finally { await server.close(); }
}));

test('app addresses follow the ingress settings', () => catalogFixture(async ({ oma, ctx, configure, install }) => {
  expect(await appAddresses(oma)).toEqual([]);
  await configure();
  await install('wordpress');
  const [route] = (await ctx.app('wordpress')).manifest.routes;
  await install('wordpress', { domains: { [route.name]: ['blog.example.test'] } });
  const ghost = await install('ghost'), { manifest: own } = await ctx.app('ghost');
  await ctx.saveApp({ ...await ctx.app('ghost'), deployment_id: ghost, manifest: { ...own, routes: own.routes.map(item => ({ ...item, private: true })) } });
  const plain = { ip: '127.0.0.1', tls: false };
  expect(await appAddresses(oma)).toEqual(expect.arrayContaining([{ host: 'wordpress.localhost', port: 18080, ...plain },
    { host: 'blog.example.test', port: 18080, ...plain }, { host: '127.0.0.1', port: 8090, ...plain }]));
  const config = await ctx.config();
  await ctx.saveConfig({ ...config, ingress: { ...config.ingress, tls: 'acme', acme_email: 'a@example.test', console_port: 3000, bind_address: '192.0.2.7' } });
  expect(await appAddresses(oma)).toEqual(expect.arrayContaining([{ host: 'wordpress.localhost', port: 3000, ...plain },
    { host: 'blog.example.test', port: 18443, ip: '192.0.2.7', tls: true }]));
}));

test('the real command line takes every command as the host builds it', () => catalogFixture(async ({ oma, ctx, docker, configure, install }) => {
  const dir = join(oma, '..');
  await configure();
  await install('wordpress');
  await Bun.spawn(['cp', '-R', new URL('../catalog', import.meta.url).pathname, ctx.p('catalog')]).exited;
  await mkdir(ctx.p('state'), { recursive: true });
  await writeFile(ctx.p('state', 'catalog.lock.json'), JSON.stringify({ version: '1', channel: 'pinned', sha256: '', signature: false }));
  // `docker` is a script that fails: nothing here can reach a real engine.
  await writeFile(docker.dockerBinary, '#!/bin/sh\nexit 1\n');
  const run = cliRunner(dir, { entry: new URL('./project-cli-fixture.ts', import.meta.url).pathname, env: { DOCKER_HOST: 'unix:///none.sock', PATH: `${dir}:/usr/bin:/bin`, HOME: dir, OMA_ANALYTICS: '0' } });
  const app = 'wordpress', input: Record<string, object> = { 'apps link': { consumer: app, provider: 'ghost' }, 'apps unlink': { consumer: app, provider: 'ghost' },
    'apps domain add': { app, host: 'blog.example.test' }, 'apps domain remove': { app, host: 'blog.example.test' }, 'apps restore': { app, snapshot: 'abcdef12' },
    'apps schedule install': {}, 'apps schedule remove': {}, 'tunnel sync': { publish: ['blog.example.test'] } };
  const unknown = /unknown (?:option|command)|too many arguments|missing required|INVALID_USAGE|Unknown (?:command|tunnel)/i;
  const planned = Object.entries(changes).flatMap(([name, rule]) => typeof rule.via === 'function'
    ? [{ name, argv: [...rule.via(rule.input.parse(input[name] ?? { app })).plan, '--output', 'json'], works: !/link|tunnel|update/.test(name) }] : []);
  // The rest would ask the network or this machine's own scheduler.
  const looked = ['apps status', 'apps version', 'apps history', 'apps catalog list', 'apps catalog show', 'apps domain list', 'apps backup list', 'incidents list', 'apps logs',
    'console domain show', 'service status', 'maintenance status', 'camofox status', 'cli status'].map(name => ({ name,
    argv: [...looks[name].argv(looks[name].input.parse(/show|domain list|logs/.test(name) && name.startsWith('apps') ? { app } : {})), '--output', 'json'],
    works: ['apps history', 'apps version', 'apps catalog list', 'apps catalog show', 'apps domain list', 'cli status'].includes(name) }));
  for (const { name, argv, works } of [...planned, ...looked]) {
    const { exit, stdout, stderr } = await run(argv, { timeout: 30_000 });
    expect(stdout + stderr, name).not.toMatch(unknown);
    if (works) expect({ name, exit, stderr }).toEqual({ name, exit: 0, stderr: '' });
    if (works && typeof changes[name]?.via === 'function') expect(JSON.parse(stdout).data.steps.length).toBeGreaterThan(0);
  }
  expect((await ctx.app(app)).desired_state).toBe('running');
}), 120_000);

test('a command that takes too long or whose caller left is stopped', () => catalogFixture(async ({ oma }) => {
  const entry = join(oma, '..', 'slow.ts');
  await writeFile(entry, 'console.log(process.env.OMA_STACK_RUNNER ?? "clean", process.argv.slice(2).join("|")); if (process.argv[2] === "wait") await Bun.sleep(60_000);');
  await mkdir(oma, { recursive: true });
  const run = cliRunner(oma, { entry, env: { OMA_STACK_RUNNER: '1' } });
  expect(await run(['a b', '$(id)'], { timeout: 10_000 })).toEqual({ exit: 0, stdout: 'clean a b|$(id)\n', stderr: '' });
  expect(await run(['wait'], { timeout: 700 })).toMatchObject({ exit: 124, stderr: expect.stringContaining('after 1 seconds') });
  const abort = new AbortController();
  setTimeout(() => abort.abort(), 300);
  expect(await run(['wait'], { timeout: 30_000, signal: abort.signal })).toMatchObject({ exit: 124 });
}), 20_000);
