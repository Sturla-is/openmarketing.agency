/** The address agents know, with two small servers in place of Camofox: who gets a request, and how a role moves. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, beforeEach, test } from 'node:test';
import { Front } from '../src/front.mjs';

const KEY = 'key', user = 'oma-demo__publisher', other = 'oma-demo__writer';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Which server has a role's session open right now. Two at once would write the same profile. */
const owners = new Map();
class Fake {
  constructor(name) { Object.assign(this, { name, running: false, pid: 1, tabs: new Map(), starts: 0, seen: [] }); }
  ensure() { return this.starting ??= this.start().finally(() => { this.starting = undefined; }); }
  async start() {
    if (this.running) return;
    if (this.fail) throw new Error('no browser');
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url, 'http://x'), text = (await Array.fromAsync(request)).join(''), body = text ? JSON.parse(text) : {};
      const id = body.userId ?? url.searchParams.get('userId') ?? decodeURIComponent(url.pathname.split('/')[2]);
      this.seen.push(`${request.method} ${url.pathname}`);
      const mine = this.tabs.get(id) ?? [], reply = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      if (url.pathname === '/health') return reply(200, { ok: true, browserRunning: true, name: this.name });
      if (request.method === 'DELETE') { this.tabs.delete(id); if (owners.get(id) === this.name) owners.delete(id); return reply(200, { ok: true }); }
      if (request.method === 'GET' && url.pathname === '/tabs') return reply(200, { running: true, tabs: mine });
      if (request.method === 'POST' && url.pathname === '/tabs') {
        assert.ok(!owners.has(id) || owners.get(id) === this.name, `${id} is still open in the ${owners.get(id)} server`);
        owners.set(id, this.name);
        const tab = { tabId: randomUUID(), url: body.url ?? 'about:blank', listItemId: body.sessionKey, fields: [] };
        this.tabs.set(id, [...mine, tab]);
        return reply(200, { tabId: tab.tabId, url: tab.url });
      }
      const tab = mine.find(({ tabId }) => url.pathname.startsWith(`/tabs/${tabId}/`));
      if (!tab) return reply(404, { error: 'Tab not found' });
      if (url.pathname.endsWith('/slow')) await pause(300);
      if (url.pathname.endsWith('/screenshot')) return response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from([1, 2, 3]));
      if (body.expression?.includes('JSON.stringify([')) return reply(200, { result: JSON.stringify([{ at: 0, name: 'title', type: 'text', value: 'typed' }]) });
      if (body.expression) tab.fields.push(body.expression);
      return reply(200, { on: this.name, tabId: tab.tabId, result: null });
    }).listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    Object.assign(this, { port: this.server.address().port, running: true, starts: this.starts + 1 });
  }
  async health() { return (await fetch(`http://127.0.0.1:${this.port}/health`)).json(); }
  async stop() { if (!this.running) return; this.running = false; for (const [id, name] of owners) if (name === this.name) owners.delete(id); this.tabs.clear(); this.server.closeAllConnections(); this.server.close(); }
}

let front, background, window, shown, ask;
const fronts = [];
beforeEach(async () => {
  owners.clear(); shown = [];
  [background, window] = [new Fake('background'), new Fake('window')];
  const system = { browserPid: async (pid) => pid, bringToFront: async () => shown.push('front'), hide: async () => shown.push('hide') };
  front = new Front({ key: KEY, background, window, system, doneMs: 500 });
  fronts.push([front, background, window]);
  front.server.listen(0, '127.0.0.1');
  await once(front.server, 'listening');
  ask = async (method, path, body, key = KEY) => {
    const response = await fetch(`http://127.0.0.1:${front.server.address().port}${path}`, { method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: /json/.test(response.headers.get('content-type')) ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
});
after(async () => { for (const [one, ...servers] of fronts) { await one.stop(); for (const server of servers) await server.stop(); } });
const open = async (userId, url = 'https://example.com/') => (await ask('POST', '/tabs', { userId, sessionKey: 'work', url })).body.tabId;

test('a request with the wrong key starts nothing', async () => {
  for (const key of ['', 'kez', 'key2']) assert.equal((await ask('POST', '/tabs', { userId: user }, key)).status, 401);
  assert.equal((await ask('POST', '/oma/window', { userId: user, open: true }, 'kez')).status, 401);
  assert.equal(background.starts + window.starts, 0);
});

test('health and the list of tabs need no browser, a tab does', async () => {
  assert.equal((await ask('GET', '/health')).body.ok, true);
  assert.deepEqual((await ask('GET', `/tabs?userId=${user}`)).body.tabs, []);
  assert.equal(background.starts, 0);
  const tab = await open(user);
  assert.equal(background.starts, 1);
  assert.deepEqual((await ask('GET', `/tabs/${tab}/screenshot?userId=${user}`)).body, Buffer.from([1, 2, 3]));
});

test('only the asked role moves to the window, its tab keeps its id, and it comes back', async () => {
  const mine = await open(user), theirs = await open(other);
  await front.open(user);
  assert.equal(owners.get(user), 'window');
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'window');
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.tabId, mine, 'answers name the id agents know');
  assert.equal((await ask('GET', `/tabs?userId=${user}`)).body.tabs[0].tabId, mine);
  assert.match(window.tabs.get(user)[0].fields[0], /"value":"typed"/);
  assert.equal((await ask('POST', `/tabs/${theirs}/click`, { userId: other })).body.on, 'background');
  await front.done(user);
  assert.deepEqual(shown, ['front', 'hide']);
  assert.equal(front.state(user).state, 'done');
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'window', 'the page stays as the person left it');
  await front.close(user);
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'background');
  assert.equal(window.running, false);
});

test('requests wait while a role moves, and the move waits for the one under way', async () => {
  const mine = await open(user), slow = ask('POST', `/tabs/${mine}/slow`, { userId: user });
  await pause(50);
  const moving = front.open(user), during = ask('POST', `/tabs/${mine}/click`, { userId: user });
  assert.equal((await slow).body.on, 'background');
  assert.equal((await during).body.on, 'window');
  await moving;
});

test('a window that can\'t open leaves the role in the background, and says why', async () => {
  const mine = await open(user);
  window.fail = true;
  assert.equal((await ask('POST', '/oma/window', { userId: user, open: true })).body.state, 'opening');
  while (front.state(user).state === 'opening') await pause(20);
  assert.deepEqual((await ask('GET', `/oma/window?userId=${user}`)).body, { state: 'closed', error: 'no browser' });
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'background');
});

test('two roles can have a window, and the last one closes the browser', async () => {
  await Promise.all([front.open(user, 'https://one.example/'), front.open(other, 'https://two.example/')]);
  assert.equal(window.starts, 1);
  assert.equal(window.tabs.get(other)[0].url, 'https://two.example/');
  await front.close(user);
  assert.equal(window.running, true);
  await front.close(other);
  assert.equal(window.running, false);
});

test('the app opens, lists and closes a window through the address', async () => {
  const mine = await open(user), say = async (body) => (await ask('POST', '/oma/window', { userId: user, ...body })).status;
  const until = async (state) => { for (const end = Date.now() + 3000; front.state(user).state !== state && Date.now() < end;) await pause(20); assert.equal(front.state(user).state, state); };
  assert.equal(await say({ open: true }), 200); await until('open');
  assert.deepEqual((await ask('GET', '/oma/window')).body, { windows: [{ identity: user, state: 'open' }] });
  assert.equal(await say({ close: true }), 200); await until('closed');
  assert.deepEqual((await ask('GET', '/oma/window')).body, { windows: [] });
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'background');
  for (const wrong of [{}, { open: 'yes' }, { close: false }]) assert.equal(await say(wrong), 400);
});

test('a window the person closed, and one that waits too long after Done, give the role back', async () => {
  const mine = await open(user);
  await front.open(user);
  window.tabs.set(user, []);
  for (const end = Date.now() + 6000; front.state(user).state !== 'closed' && Date.now() < end;) await pause(50);
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'background');
  await front.open(user); await front.done(user);
  for (const end = Date.now() + 6000; front.state(user).state !== 'closed' && Date.now() < end;) await pause(50);
  assert.equal(owners.get(user), 'background');
});
