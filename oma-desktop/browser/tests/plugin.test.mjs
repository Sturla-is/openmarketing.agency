/**
 * OMA's plugin beside the code with which the shipped Camofox saves a session: whose save is the last. The events and the
 * saving are Camofox's own. Only the browser is made up.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { serverFolder } from '../scripts/prepare.mjs';

const site = 'https://site.example', pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cookie = (value) => ({ name: 'session', value, domain: 'site.example', path: '/' });

test('the last save of a session is Camofox\'s own', { skip: !existsSync(serverFolder) && 'run npm ci first', timeout: 30_000 }, async () => {
  const from = (path) => import(pathToFileURL(join(serverFolder, path)).href);
  const [{ createPluginEvents }, camofox, ours] = [await from('lib/plugins.js'), await from('plugins/persistence/index.js'), await import('../plugin/oma-desktop/index.js')];
  const folder = mkdtempSync(join(tmpdir(), 'oma-plugin-')), saved = {}, saves = [];
  Object.assign(process.env, { OMA_GATE_PORT: '1', CAMOFOX_INTERACTIVE: 'desktop', CAMOFOX_PROFILE_DIR: folder });
  const events = createPluginEvents(), log = (_level, message, { userId, reason } = {}) => { if (message === 'storage state persisted') saves.push([userId, reason]); };
  // OMA's comes first, as in Camofox: it loads its plugins by name.
  await ours.register({}, { events, log });
  process.stdin.pause();
  await camofox.register({ delete: () => {} }, { events, log, config: {}, auth: () => {} });
  let slowExport = 0;
  events.on('session:storage:export', async ({ userId }) => { await pause(slowExport); saved[userId] = 'export is through'; });

  /** A session whose cookie changes, and in which reading the cookies takes a while, as with a slow page. */
  async function session(userId, readMs) {
    const mine = { value: 'old', reads: 0 };
    const context = {
      pages: () => [{ evaluate: async () => ({ origin: site, localStorage: [{ name: 'session', value: mine.value }] }) }],
      cookies: async () => { const now = [cookie(mine.value)]; mine.reads++; await pause(readMs); return now; },
      storageState: async ({ path }) => { const { writeFile } = await import('node:fs/promises'); await writeFile(path, JSON.stringify({ cookies: [cookie(mine.value)], origins: [] })); },
    };
    await events.emitAsync('session:creating', { userId, contextOptions: {} });
    await events.emitAsync('session:created', { userId, context });
    while (!mine.reads) await pause(5);
    return mine;
  }
  const profiles = () => Object.fromEntries(readdirSync(folder, { recursive: true }).filter((name) => name.endsWith('storage-state.meta.json') || name.endsWith('meta.json')).map((name) => {
    const { userId, storageStatePath } = JSON.parse(readFileSync(join(folder, name), 'utf8'));
    return [userId, JSON.parse(readFileSync(storageStatePath, 'utf8')).cookies[0].value];
  }));

  // The timer still reads the session, and the person signs in and closes the window. Then the same when the whole server stops.
  for (const [userId, end] of [['closes', () => events.emitAsync('session:destroying', { userId: 'closes', reason: 'close' })], ['stops', () => events.emitAsync('server:shutdown', {})]]) {
    const mine = await session(userId, 400);
    mine.value = 'new';
    await end();
    await pause(700);
    assert.equal(profiles()[userId], 'new', userId);
    assert.notEqual(saves.filter(([id]) => id === userId).at(-1)[1], 'storage_export', userId);
    await events.emitAsync('session:destroyed', { userId });
  }
  // The timer's save is under way: the session doesn't count as closed before that is through.
  slowExport = 400;
  await session('writes', 0);
  await pause(50);
  assert.equal(saved.writes, undefined);
  await events.emitAsync('session:destroying', { userId: 'writes', reason: 'close' });
  assert.equal(saved.writes, 'export is through');
  await events.emitAsync('session:destroyed', { userId: 'writes' });
});
