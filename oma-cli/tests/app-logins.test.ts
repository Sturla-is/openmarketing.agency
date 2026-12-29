import { afterEach, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listManifests, loadManifest } from '../src/app-manager/catalog';
import { Context } from '../src/app-manager/core/context';
import { saveEnv, writeJson } from '../src/app-manager/core/fs';
import { type InstalledApp } from '../src/app-manager/schemas';
import { adminLoginSource } from '../src/app-manager/workspace-apps';
import { serveHostAppManager, type AppManagerBackend } from '../src/host-app-manager';
import { createNativeAppBackend } from '../src/native-app-manager';

const keys = { operator: 'a', inventory: 'b', provision: 'c', broker: 'd', incidents: 'e', recovery: 'f' } as const;
const token = (name: keyof typeof keys) => keys[name].repeat(64);
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function manager() {
  const dir = mkdtempSync(join(tmpdir(), 'oma-app-logins-'));
  dirs.push(dir);
  const ctx = new Context({ home: dir });
  cpSync('catalog', ctx.p('catalog'), { recursive: true });
  await ctx.saveConfig({
    instance_id: 'inst_fixture', base_domain: 'localhost',
    ingress: { http_port: 18080, https_port: 18443, private_port: 18090, tls: 'off', acme_email: null },
    channel: 'pinned', release_url: 'https://example.test', updates: 'off',
    backup: { repository: null, policy: 'self-managed', nightly_window: '01:00-05:00' }, heartbeat: { url: null },
  });
  await writeJson(ctx.p('state', 'catalog.lock.json'), { version: '1.0', channel: 'pinned', sha256: '', signature: false });
  return ctx;
}

/** Installs an app on disk with a different dummy value in every .env entry, and returns those values. */
async function installed(ctx: Context, id: string, fields: Partial<InstalledApp> = {}, extra: Record<string, string> = {}) {
  const manifest = await loadManifest(ctx.p('catalog'), id);
  await writeJson(ctx.p('apps', id, 'app.lock.json'), {
    id, deployment_id: randomUUID(), manifest, version: manifest.version, catalog: '1.0', fingerprint: '',
    desired_state: 'running', state: 'running', links: {}, domains: {}, outputs: [],
    installed_at: 'before', updated_at: 'before', last_verify: { ok: true, at: 'before' }, last_backup: null, ...fields,
  });
  const env: Record<string, string> = { ...Object.fromEntries(manifest.env.map(({ name }) => [name, `dummy$${id}-${name}`])), ...extra };
  await saveEnv(ctx.p('apps', id, '.env'), env);
  return env;
}

async function serve(adapter: AppManagerBackend, use: (get: (key?: keyof typeof keys, path?: string, method?: string) => Promise<Response>) => Promise<void>) {
  const server = serveHostAppManager({
    port: 0, operatorKey: token('operator'), inventoryKey: token('inventory'), provisionKey: token('provision'), adapter,
    broker: { key: token('broker'), service: { waitFor() {}, async close() {}, handle: async () => Response.json({}) } as never },
    incidentReader: { key: token('incidents'), journal: {} as never },
    incidentRecovery: { key: token('recovery'), recover: async () => 'started' },
  });
  try {
    await use((key, path = '/apps/logins', method = 'GET') => fetch(`http://127.0.0.1:${server.port}${path}`, {
      method, headers: key ? { Authorization: `Bearer ${token(key)}` } : {},
    }));
  } finally { await server.close(); }
}
const native = (ctx: Context) => createNativeAppBackend(ctx.home, async () => { throw new Error('unexpected lookup'); });
const backend = (logins: AppManagerBackend['logins']): AppManagerBackend => ({
  inventory: async () => ({ instance_id: null, initialized: false, apps: [] }),
  preview: async () => ({ steps: [], revision: '' }), execute: async () => {}, logins,
});

test('GET /apps/logins returns only the admin sign-in OMA made for each installed app', async () => {
  const ctx = await manager();
  const wordpress = await installed(ctx, 'wordpress', { domains: { web: ['blog.example.test'] } });
  const ghost = await installed(ctx, 'ghost', { desired_state: 'stopped' });
  const listmonk = await installed(ctx, 'listmonk', {}, { OMA_CONFIG_SMTP_PASSWORD: 'dummy-smtp-password' });
  const umami = await installed(ctx, 'umami');
  // Only an API key: no admin login.
  const shlink = await installed(ctx, 'shlink');
  const openscreen = await installed(ctx, 'openscreen');
  await serve(native(ctx), async get => {
    const response = await get('provision');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text = await response.text();
    const { apps } = await (await get('operator', '/apps')).json() as { apps: { app_id: string; deployment: { url: string } | null }[] };
    const url = (id: string) => apps.find(app => app.app_id === id)!.deployment!.url;
    expect(url('umami')).toBe('http://umami.localhost:18080');
    expect(JSON.parse(text)).toEqual({ logins: [
      { app_id: 'ghost', name: 'Ghost', url: url('ghost'), identifier: ghost.GHOST_ADMIN_EMAIL, password: ghost.GHOST_ADMIN_PASSWORD },
      { app_id: 'listmonk', name: 'Listmonk', url: url('listmonk'), identifier: listmonk.LISTMONK_ADMIN_USER, password: listmonk.LISTMONK_ADMIN_PASSWORD },
      { app_id: 'umami', name: 'Umami', url: url('umami'), identifier: 'admin', password: umami.UMAMI_ADMIN_PASSWORD },
      { app_id: 'wordpress', name: 'WordPress', url: url('wordpress'), identifier: wordpress.WORDPRESS_ADMIN_USER, password: wordpress.WORDPRESS_ADMIN_PASSWORD },
    ] });
    const allowed = new Set([ghost.GHOST_ADMIN_EMAIL, ghost.GHOST_ADMIN_PASSWORD, listmonk.LISTMONK_ADMIN_USER, listmonk.LISTMONK_ADMIN_PASSWORD,
      umami.UMAMI_ADMIN_PASSWORD, wordpress.WORDPRESS_ADMIN_USER, wordpress.WORDPRESS_ADMIN_PASSWORD]);
    const others = [wordpress, ghost, listmonk, umami, shlink, openscreen].flatMap(env => Object.values(env)).filter(value => !allowed.has(value));
    expect(others).toContain('dummy-smtp-password');
    expect(others).toContain(umami.APP_SECRET);
    for (const value of others) expect(text).not.toContain(value);
    expect(await (await get('operator')).text()).toBe(text);
  });
  // Reading leaves no operation, and no password anywhere outside the .env files.
  expect(existsSync(ctx.p('state', 'ops')) ? readdirSync(ctx.p('state', 'ops')) : []).toEqual([]);
});

test('only the provision and operator keys can read app logins, with a plain GET', async () => {
  let reads = 0;
  await serve(backend(async () => { reads++; return []; }), async get => {
    expect((await get()).status).toBe(401);
    for (const key of ['inventory', 'broker', 'incidents', 'recovery'] as const) expect([key, (await get(key)).status]).toEqual([key, 403]);
    for (const key of ['provision', 'operator'] as const) {
      expect((await get(key, '/apps/logins?app=umami')).status).toBe(404);
      for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) expect([method, (await get(key, '/apps/logins', method)).status]).toEqual([method, 404]);
    }
    expect(reads).toBe(0);
    for (const key of ['provision', 'operator'] as const) expect(await (await get(key)).json()).toEqual({ logins: [] });
    expect(reads).toBe(2);
    // The provision key gained this route only.
    expect((await get('provision', '/apps')).status).toBe(403);
  });
});

test('a backend answer outside the schema, or an error, is refused without quoting it', async () => {
  const login = { app_id: 'umami', name: 'Umami', url: null, identifier: 'admin', password: 'dummy-admin-password' };
  const answers: AppManagerBackend['logins'][] = [
    async () => [{ ...login, database_password: 'dummy-admin-password' }],
    async () => [{ ...login, url: 'javascript:alert(1)' }],
    async () => [{ ...login, password: 'dummy-admin-password\n' }],
    async () => { throw new Error('dummy-admin-password'); },
  ];
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    for (const answer of answers) await serve(backend(answer), async get => {
      const response = await get('provision');
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).not.toContain('dummy-admin-password');
    });
    await serve(backend(async () => [login]), async get => {
      expect(await (await get('provision')).json()).toEqual({ logins: [login] });
    });
    expect(logged.mock.calls).toEqual([]);
  } finally { logged.mockRestore(); }
});

test('app login reads share the read limit', async () => {
  const gate = Promise.withResolvers<void>();
  let started = 0;
  await serve(backend(async () => { started++; await gate.promise; return []; }), async get => {
    const waiting = Array.from({ length: 8 }, () => get('provision'));
    try {
      while (started < 8) await Bun.sleep(5);
      expect((await get('provision')).status).toBe(429);
    } finally { gate.resolve(); }
    expect((await Promise.all(waiting)).map(({ status }) => status)).toEqual(Array(8).fill(200));
  });
});

test('one app with a missing or broken .env does not hide the others or reach the log', async () => {
  const ctx = await manager();
  const { UMAMI_ADMIN_PASSWORD } = await installed(ctx, 'umami');
  await installed(ctx, 'wordpress');
  await installed(ctx, 'ghost');
  await installed(ctx, 'listmonk', {}, { LISTMONK_ADMIN_PASSWORD: '' });
  rmSync(ctx.p('apps', 'wordpress', '.env'));
  writeFileSync(ctx.p('apps', 'ghost', '.env'), 'GHOST_ADMIN_EMAIL="owner@example.test"\nGHOST_ADMIN_PASSWORD="dummy-broken" dummy-broken\n');
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  try {
    await serve(native(ctx), async get => {
      const response = await get('provision');
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ logins: [
        { app_id: 'umami', name: 'Umami', url: 'http://umami.localhost:18080', identifier: 'admin', password: UMAMI_ADMIN_PASSWORD },
      ] });
    });
    expect(logged.mock.calls.flat().sort()).toEqual(['ghost', 'listmonk', 'wordpress']
      .map(id => `Could not read the admin login of ${id}. Check its .env file on this host.`));
  } finally { logged.mockRestore(); }
});

test('an app is covered only where the installed version made the admin', async () => {
  const ctx = await manager();
  const { WORDPRESS_ADMIN_USER, WORDPRESS_ADMIN_PASSWORD } = await installed(ctx, 'wordpress');
  // The first Ghost entry had the owner create the account in Ghost.
  const ghost = await loadManifest(ctx.p('catalog'), 'ghost');
  await installed(ctx, 'ghost', { manifest: { ...ghost, env: ghost.env.filter(({ name }) => !name.startsWith('GHOST_ADMIN')) } });
  // An unfinished install may have no admin yet.
  await installed(ctx, 'umami', { setup_pending: true });
  const lock = readFileSync(ctx.p('apps', 'wordpress', 'app.lock.json'), 'utf8');
  await serve(native(ctx), async get => {
    const { logins } = await (await get('provision')).json() as { logins: unknown[] };
    expect(logins).toEqual([{ app_id: 'wordpress', name: 'WordPress', url: 'http://wordpress.localhost:18080',
      identifier: WORDPRESS_ADMIN_USER, password: WORDPRESS_ADMIN_PASSWORD }]);
  });
  expect(readFileSync(ctx.p('apps', 'wordpress', 'app.lock.json'), 'utf8')).toBe(lock);
});

test('an app manager that is not set up has no logins', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oma-app-logins-'));
  dirs.push(dir);
  await serve(native(new Context({ home: join(dir, 'catalog-apps') })), async get => {
    expect(await (await get('provision')).json()).toEqual({ logins: [] });
  });
});

test('the catalog has every admin entry that is read, and its manifests stay readable for older releases', async () => {
  const manifests = await listManifests('catalog');
  const sources = Object.fromEntries(manifests.flatMap(manifest => {
    const source = adminLoginSource({ id: manifest.id, manifest });
    return source ? [[manifest.id, source]] : [];
  }));
  // A renamed entry would drop its app from the owner's list without an error.
  expect(sources).toEqual({
    ghost: { username_env: 'GHOST_ADMIN_EMAIL', password_env: 'GHOST_ADMIN_PASSWORD' },
    listmonk: { username_env: 'LISTMONK_ADMIN_USER', password_env: 'LISTMONK_ADMIN_PASSWORD' },
    umami: { username: 'admin', password_env: 'UMAMI_ADMIN_PASSWORD' },
    wordpress: { username_env: 'WORDPRESS_ADMIN_USER', password_env: 'WORDPRESS_ADMIN_PASSWORD' },
  });
  // An operator's own app under the same name, where that entry is no password OMA made.
  const umami = manifests.find(({ id }) => id === 'umami')!;
  const env = umami.env.map(entry => entry.name === 'UMAMI_ADMIN_PASSWORD' ? { ...entry, generate: undefined, value: 'theirs' } : entry);
  expect(adminLoginSource({ id: 'umami', manifest: { ...umami, env } })).toBeNull();
  expect(adminLoginSource({ id: 'operators-own-app', manifest: umami })).toBeNull();
  // An installed app keeps its manifest, and releases refuse a field they don't know.
  for (const manifest of manifests) expect(Object.keys(manifest)).not.toContain('admin_login');
});
