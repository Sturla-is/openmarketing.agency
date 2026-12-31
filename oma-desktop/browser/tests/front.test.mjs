/** The address agents know, with two small servers in place of Camofox: who gets a request, and how a role moves. */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, afterEach, beforeEach, test } from 'node:test';
import { Front } from '../src/front.mjs';

const KEY = 'key', user = 'oma-demo__publisher', other = 'oma-demo__writer';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Which server has a role's session open right now, or still something of it that runs. Two at once would write the same profile. */
let owners, pids = 0; // each test has its own, because the fronts of those before may still move a role
const clashes = [];
class Fake {
  /** `refuse` says which requests fail, as `METHOD /path`. A tab then leaves its session open; a session stays open, or with 'after' closes and doesn't say so. */
  constructor(name) { Object.assign(this, { name, owners, running: false, tabs: new Map(), starts: 0, seen: [], refuse: () => false, tabMs: 0 }); }
  /** With `unclear` nobody can tell what still runs, so it may be all of it. */
  over() { return Promise.resolve(this.ending).then(() => { if (this.unclear) throw new Error('not certain'); if (this.held) this.close(); }); }
  ensure() { return this.starting ??= this.over().then(() => this.start()).finally(() => { this.starting = undefined; }); }
  async start() {
    if (this.running) return;
    const { owners } = this;
    await pause(this.startMs ?? 0);
    if (this.fail) throw new Error('no browser');
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url, 'http://x'), text = (await Array.fromAsync(request)).join(''), body = text ? JSON.parse(text) : {};
      const id = body.userId ?? url.searchParams.get('userId') ?? decodeURIComponent(url.pathname.split('/')[2]);
      this.seen.push(`${request.method} ${url.pathname}`);
      const mine = this.tabs.get(id) ?? [], reply = (status, value) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      if (url.pathname === '/health') return reply(200, { ok: true, browserRunning: true, name: this.name, activeSessions: this.tabs.size });
      const refused = this.refuse(`${request.method} ${url.pathname}`, body);
      if (refused === 'crash' && request.method === 'DELETE') return void this.crash();
      if (request.method === 'DELETE') await pause(this.closeMs ?? 0);
      if (request.method === 'DELETE' && url.pathname.startsWith('/tabs/')) {
        if (refused) return reply(500, { error: 'It hangs' });
        if (this.strict && !mine.some(({ tabId, listItemId }) => url.pathname === `/tabs/${tabId}` || url.pathname === `/tabs/group/${listItemId}`)) return reply(404, { error: 'Tab not found' });
        this.tabs.set(id, mine.filter(({ tabId, listItemId }) => url.pathname !== `/tabs/${tabId}` && url.pathname !== `/tabs/group/${listItemId}`));
        return reply(200, { ok: true });
      }
      if (refused && refused !== 'after' && request.method === 'DELETE') return reply(500, { error: 'It hangs' });
      if (request.method === 'DELETE') { this.tabs.delete(id); if (owners.get(id) === this.name) owners.delete(id); return refused ? reply(500, { error: 'It hangs' }) : reply(200, { ok: true }); }
      if (request.method === 'GET' && url.pathname === '/tabs') { const old = this.staleMs && [...this.tabs.get(id) ?? []]; await pause(this.staleMs ?? this.listMs ?? 0); if (old) return reply(200, { running: true, tabs: old }); return refused ? reply(500, { error: 'No answer' }) : reply(200, { running: true, tabs: this.tabs.get(id) ?? [] }); }
      if (request.method === 'POST' && url.pathname === '/tabs') {
        if (owners.has(id) && owners.get(id) !== this.name) { clashes.push(`${id} is still open in the ${owners.get(id)} server`); return reply(500, { error: clashes.at(-1) }); }
        owners.set(id, this.name);
        await pause(this.tabMs);
        if (refused === 'crash') return void this.stop();
        if (refused) return reply(500, { error: 'No page' });
        const tab = { tabId: randomUUID(), url: body.url ?? 'about:blank', listItemId: body.sessionKey, fields: [], late: this.late ?? 0 };
        this.tabs.set(id, [...mine, tab]);
        return reply(200, { tabId: tab.tabId, url: tab.url });
      }
      const tab = mine.find(({ tabId }) => url.pathname.startsWith(`/tabs/${tabId}/`));
      if (!tab) return reply(404, { error: 'Tab not found' });
      if (url.pathname.endsWith('/slow')) await pause(300);
      if (url.pathname.endsWith('/long')) await pause(5600);
      if (url.pathname.endsWith('/screenshot')) return response.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from([1, 2, 3]));
      if (body.expression && tab.odd !== undefined) return reply(200, { result: tab.odd });
      if (body.expression && !body.expression.includes('dispatchEvent')) return reply(200, { result: JSON.stringify([{ at: 0, name: 'title', type: 'text', value: tab.typed ?? 'typed' }]) });
      if (body.expression) {
        tab.fields.push(body.expression);
        if (tab.late-- > 0) return reply(200, { result: /(\[\{.*?\}\])\.filter/.exec(body.expression)[1] }); // the page has no form yet
        tab.typed = /"value":"([^"]*)"/.exec(body.expression)?.[1];
        return reply(200, { result: '[]' });
      }
      return reply(200, { on: this.name, tabId: tab.tabId, result: null });
    }).listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    Object.assign(this, { port: this.server.address().port, running: true, pid: ++pids, starts: this.starts + 1 });
  }
  async health() { return (await fetch(`http://127.0.0.1:${this.port}/health`)).json(); }
  stop() {
    if (!this.running) return this.over();
    this.running = false;
    return this.ending = pause(this.stopMs ?? 0).then(() => this.ends()).finally(() => { this.ending = undefined; });
  }
  /** Its process is gone at once. What it leaves behind runs for `leftMs` more. */
  crash() {
    this.running = false; this.pid = this.port = undefined; this.tabs.clear(); this.server.closeAllConnections(); this.server.close();
    this.ending = pause(this.leftMs ?? 0).then(() => this.ends()).catch(() => {}).finally(() => { this.ending = undefined; });
  }
  ends() { this.held = this.unclear; if (this.unclear) throw new Error('not certain'); this.close(); }
  close() { this.held = false; this.pid = this.port = undefined; for (const [id, name] of this.owners) if (name === this.name) this.owners.delete(id); this.tabs.clear(); this.server.closeAllConnections(); this.server.close(); }
}

let front, background, window, shown, ask;
const fronts = [];
beforeEach(() => fresh());
async function fresh() {
  owners = new Map(); shown = [];
  [background, window] = [new Fake('background'), new Fake('window')];
  const system = { browserPid: async (pid) => pid, bringToFront: async () => shown.push('front'), hide: async () => shown.push('hide') };
  front = new Front({ key: KEY, background, window, system, doneMs: 500, releaseMs: 1500, failedMs: 800 });
  fronts.push([front, background, window]);
  front.server.listen(0, '127.0.0.1');
  await once(front.server, 'listening');
  ask = async (method, path, body, key = KEY) => {
    const response = await fetch(`http://127.0.0.1:${front.server.address().port}${path}`, { method,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: /json/.test(response.headers.get('content-type')) ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
}
afterEach(() => { assert.deepEqual(clashes.splice(0), [], 'a role was in both servers at once'); });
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

test('that a window didn\'t open is said for a while, however often somebody asks, and not on a later card', async () => {
  const state = async () => (await ask('GET', `/oma/window?userId=${user}`)).body;
  await open(user);
  window.fail = true;
  await assert.rejects(front.open(user), /no browser/);
  for (let look = 0; look < 4; look++) { assert.deepEqual(await state(), { state: 'closed', error: 'no browser' }); await pause(50); }
  await pause(800);
  assert.deepEqual(await state(), { state: 'closed' });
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

const closed = async (identity) => { for (const end = Date.now() + 9000; front.state(identity).state !== 'closed' && Date.now() < end;) await pause(20); assert.equal(front.state(identity).state, 'closed'); };
const on = async (userId, tab) => (await ask('POST', `/tabs/${tab}/click`, { userId })).body.on;

test("a window that doesn't open leaves the windows of others alone, and its role waits until it is really out", async () => {
  const mine = await open(user), theirs = await open(other);
  await front.open(other);
  let hangs = true;
  window.refuse = (what, { userId } = {}) => what === 'POST /tabs' && userId === user || hangs && what === `DELETE /sessions/${user}`;
  const opening = front.open(user).then(() => 'opened', (error) => error.message);
  await pause(500);
  assert.equal(window.running, true);
  assert.equal(await on(other, theirs), 'window', 'the other person still has the window');
  assert.equal(owners.get(user), 'window', 'two servers never have one profile, so the role is not back yet');
  hangs = false;
  assert.equal(await opening, 'No page');
  assert.equal(await on(user, mine), 'background');
  assert.equal(background.tabs.get(user)[0].typed, 'typed');
  assert.deepEqual([window.starts, front.windows()], [1, [{ identity: other, state: 'open' }]]);
});

test("a window that doesn't close leaves the windows of others alone too", async () => {
  const mine = await open(user), theirs = await open(other);
  await front.open(user); await front.open(other);
  let hangs = true;
  window.refuse = (what) => hangs && what === `DELETE /sessions/${user}`;
  const closing = front.close(user);
  await pause(300);
  assert.equal(await on(other, theirs), 'window');
  hangs = false; await closing;
  assert.deepEqual([await on(user, mine), await on(other, theirs), window.starts], ['background', 'window', 1]);
  window.refuse = (what) => what === `DELETE /sessions/${other}`;
  await front.close(other); // nobody else is there, so the whole browser may end
  assert.deepEqual([window.running, await on(other, theirs)], [false, 'background']);
});

test('all tabs of a role move, each with what was typed in it', async () => {
  const tabs = [];
  for (let at = 0; at < 9; at++) { tabs.push(await open(user, `https://site-${at}.example/`)); background.tabs.get(user)[at].typed = `text ${at}`; }
  const known = (server) => server.tabs.get(user).map(({ url, typed }) => [url, typed]), all = tabs.map((_, at) => [`https://site-${at}.example/`, `text ${at}`]);
  await front.open(user);
  assert.deepEqual(known(window), all);
  await front.close(user);
  assert.deepEqual(known(background), all);
  for (const tab of tabs) assert.equal((await ask('POST', `/tabs/${tab}/click`, { userId: user })).body.tabId, tab);
});

test('what was typed stays when the person closes the window instead of pressing Done', async () => {
  await open(user);
  await front.open(user);
  window.tabs.get(user)[0].typed = 'their words';
  await pause(2500);
  window.tabs.set(user, []);
  await closed(user);
  assert.equal(background.tabs.get(user)[0].typed, 'their words');
});

test('a page that the agent closes in the window stays closed', async () => {
  const [one, two] = [await open(user, 'https://one.example/'), await open(user, 'https://two.example/')];
  await front.open(user); await front.done(user);
  for (const [path, left] of [[`/tabs/${two}?userId=${user}`, [one]], [`/tabs/group/work?userId=${user}`, []]]) {
    assert.equal((await ask('DELETE', path)).status, 200);
    await front.close(user);
    assert.deepEqual((await ask('GET', `/tabs?userId=${user}`)).body.tabs.map(({ tabId }) => tabId), left);
    if (left.length) { await front.open(user); await front.done(user); }
  }
  // The role's whole session, too.
  await open(user); await front.open(user);
  await ask('DELETE', `/sessions/${user}`);
  await closed(user);
  assert.deepEqual((await ask('GET', `/tabs?userId=${user}`)).body.tabs, []);
});

test('a form that the page draws late still gets its text', async () => {
  await open(user);
  window.late = 2;
  await front.open(user);
  assert.equal(window.tabs.get(user)[0].typed, 'typed');
});

test("a page that doesn't open holds up no other, and is tried again on the way back", async () => {
  const [first, down, last] = [await open(user, 'https://one.example/'), await open(user, 'https://down.example/'), await open(user, 'https://three.example/')];
  window.refuse = (what, { url } = {}) => what === 'POST /tabs' && url.includes('down');
  await front.open(user);
  assert.deepEqual([await on(user, first), await on(user, last)], ['window', 'window']);
  await front.close(user);
  for (const tab of [first, down, last]) assert.equal(await on(user, tab), 'background');
});

test("pages stay in the background when it can't let go of them, or doesn't say that it did", async () => {
  const mine = await open(user);
  for (const how of ['before', 'after']) {
    background.refuse = (what) => what.startsWith('DELETE') && how;
    await assert.rejects(front.open(user), /It hangs/);
    assert.equal(await on(user, mine), 'background');
    assert.equal(background.tabs.get(user).length, 1);
  }
});

test('the idle check never stops the server that a role is moving to', async () => {
  const mine = await open(user);
  await front.open(user);
  await background.stop();
  front.lastUse = 0; // nobody has asked for anything in a long time
  background.tabMs = 400;
  const closing = front.close(user);
  for (let time = 0; time < 12; time++) { await pause(50); await front.rest(1000); }
  await closing;
  assert.equal(background.running, true);
  assert.equal(background.tabs.get(user)?.length, 1);
  assert.equal(await on(user, mine), 'background');
  background.tabs.clear(); front.lastUse = 0;
  await front.rest(1000);
  assert.equal(background.running, false, 'and it does stop when nobody uses it');
});

test('two windows that fail together do not wait for each other', { timeout: 15_000 }, async () => {
  const [mine, theirs] = [await open(user), await open(other)];
  window.refuse = (what) => what !== 'GET /tabs';
  const opened = await Promise.race([Promise.allSettled([front.open(user), front.open(other)]), pause(6000)]);
  window.refuse = () => false;
  assert.deepEqual(opened?.map(({ reason }) => reason?.message), ['No page', 'No page']);
  assert.deepEqual([await on(user, mine), await on(other, theirs), window.running], ['background', 'background', false]);
});

const list = async (userId) => (await ask('GET', `/tabs?userId=${userId}`)).body.tabs.map(({ tabId }) => tabId);
/** The person closes the window of one page, or of all. */
const shut = (userId, ...at) => window.tabs.set(userId, at.length ? window.tabs.get(userId).filter((_, i) => !at.includes(i)) : []);

test('nobody hears that a page is gone when the person has just closed its window', async () => {
  const mine = await open(user);
  await front.open(user);
  shut(user);
  assert.deepEqual(await list(user), [mine], 'Approvals looks before the front has noticed');
  assert.equal(await on(user, mine), 'background');
  await front.open(user);
  shut(user);
  assert.equal(await on(user, mine), 'background', 'an agent asks for the page itself');
  // And the person wants it back at once.
  await front.open(user);
  shut(user);
  await front.open(user);
  assert.deepEqual([front.state(user).state, await on(user, mine)], ['open', 'window']);
  // The front notices it at the same moment.
  for (const at of [[], [0]]) {
    const second = at.length ? await open(user, 'https://second.example/') : undefined;
    if (second) { await front.close(user); await front.open(user); }
    shut(user, ...at); window.listMs = 100;
    const looks = list(user);
    await pause(30);
    const closing = front.close(user);
    assert.ok((await looks).includes(mine));
    window.listMs = 0; await closing;
    await front.open(user);
  }
  // The window's browser ended.
  await window.stop();
  assert.ok((await list(user)).includes(mine));
  assert.equal(await on(user, mine), 'background');
});

test('a page whose window the person closed is not lost while other windows stay', async () => {
  const [asked, second] = [await open(user, 'https://asked.example/'), await open(user, 'https://second.example/')];
  background.tabs.get(user)[0].typed = 'their words';
  await front.open(user);
  window.tabs.get(user).push({ tabId: randomUUID(), url: 'https://popup.example/', listItemId: 'work', fields: [], late: 0 });
  await pause(2500);
  shut(user, 0, 2);
  assert.deepEqual((await list(user)).sort(), [asked, second].sort(), 'a popup that is gone is gone');
  assert.equal(front.state(user).state, 'open', 'the person may still work in the other window');
  assert.equal(window.tabs.get(user).length, 1, 'looking opens nothing');
  await front.open(user); // Show the window
  assert.deepEqual(window.tabs.get(user).map(({ url, typed }) => [url, typed]), [['https://second.example/', 'typed'], ['https://asked.example/', 'their words']]);
  shut(user, 1);
  await front.done(user);
  assert.deepEqual([await on(user, asked), await on(user, asked), window.tabs.get(user).length], ['window', 'window', 2], 'the agent asks for it, and it opens once');
  shut(user, 1);
  await front.close(user);
  assert.deepEqual([await on(user, asked), await on(user, second), background.tabs.get(user).length], ['background', 'background', 2]);
});

test('a page that opens nowhere right now is kept for a few tries', async () => {
  const [mine, down] = [await open(user, 'https://one.example/'), await open(user, 'https://down.example/')];
  const refuse = (what, { url } = {}) => what === 'POST /tabs' && url.includes('down');
  Object.assign(window, { refuse }); Object.assign(background, { refuse });
  await front.open(user); await front.close(user);
  assert.deepEqual((await list(user)).sort(), [mine, down].sort());
  background.refuse = () => false;
  assert.equal(await on(user, down), 'background');
  // The background browser itself can't start.
  await front.open(user);
  await background.stop(); background.fail = true;
  await front.close(user);
  assert.deepEqual((await list(user)).sort(), [mine, down].sort());
  background.fail = false;
  assert.deepEqual([await on(user, mine), await on(user, down)], ['background', 'background']);
  assert.equal(background.tabs.get(user)[0].typed, 'typed');
  // One whose site stays away is gone in the end, and the agent hears it.
  background.refuse = window.refuse = refuse;
  await front.open(user); await front.close(user);
  assert.equal((await ask('POST', `/tabs/${down}/click`, { userId: user })).status, 404);
  assert.deepEqual(await list(user), [mine]);
});

test('a role never moves away under a request, however long that takes', { timeout: 40_000 }, async () => {
  const mine = await open(user), long = ask('POST', `/tabs/${mine}/long`, { userId: user });
  await pause(50);
  const moving = front.open(user);
  assert.deepEqual([(await long).status, (await long).body.on], [200, 'background']);
  await moving;
  await front.close(user);
  background.tabMs = 5600;
  const made = open(user, 'https://late.example/');
  await pause(50);
  background.tabMs = 0;
  await front.open(user);
  assert.equal(await on(user, await made), 'window');
  // One that never ends: the window doesn't open, and nothing is cut off.
  await front.close(user);
  front.busyMs = 200;
  const other = ask('POST', `/tabs/${mine}/slow`, { userId: user });
  await pause(20);
  await assert.rejects(front.open(user), /busy/);
  assert.deepEqual([(await other).body.on, front.state(user).state, await on(user, mine)], ['background', 'closed', 'background']);
  await front.open(user);
  const last = ask('POST', `/tabs/${mine}/slow`, { userId: user });
  await pause(20);
  await assert.rejects(front.close(user), /busy/);
  assert.deepEqual([(await last).body.on, front.state(user).state, await on(user, mine)], ['window', 'open', 'window']);
  // Not when the person closed the window meanwhile, either: a tab that opens there now would belong to two browsers.
  window.tabMs = 700;
  const late = open(user, 'https://late.example/');
  await pause(20);
  shut(user);
  await assert.rejects(front.close(user), /busy/);
  await late;
  assert.equal(owners.get(user), 'window');
});

test('a role never opens in the window while its first request still starts the background browser', async () => {
  background.startMs = 400;
  const mine = open(user);
  await pause(50);
  await front.open(user);
  assert.equal(await on(user, await mine), 'window');
});

test('a closed window is noticed also when it could not come to the front', async () => {
  const mine = await open(user);
  front.system.bringToFront = async () => { throw new Error('no'); };
  await assert.rejects(front.open(user), /no/);
  assert.equal(front.state(user).state, 'open');
  shut(user);
  await closed(user);
  assert.equal(await on(user, mine), 'background');
});

test("a window that can't be shown again stays the agent's", { timeout: 20_000 }, async () => {
  const mine = await open(user), { bringToFront } = front.system;
  await front.open(user);
  await front.done(user);
  // The window's browser doesn't answer. Two presses at once must not take each other's state for the one before.
  window.refuse = (asked) => asked === 'GET /tabs';
  const presses = [front.open(user), front.open(user)];
  assert.equal(front.state(user).state, 'open', 'Approvals hears at once that it is on its way');
  for (const { status } of await Promise.allSettled(presses)) assert.equal(status, 'rejected');
  assert.deepEqual(front.state(user), { state: 'done' });
  window.refuse = () => false;
  // It answers, but nothing comes to the front.
  front.system.bringToFront = async () => { throw new Error('not allowed'); };
  await assert.rejects(front.open(user), /not allowed/);
  assert.deepEqual(front.state(user), { state: 'done' });
  front.system.bringToFront = bringToFront;
  await front.open(user);
  assert.deepEqual(front.state(user), { state: 'open' });
  // One that the person has already is not taken from them by a press that fails.
  window.refuse = (asked) => asked === 'GET /tabs';
  await assert.rejects(front.open(user), /No answer/);
  assert.equal(front.state(user).state, 'open');
  window.refuse = () => false;
  // Done, while the window still comes: it stays away.
  window.listMs = 100; shown.length = 0;
  const late = front.open(user);
  await pause(20);
  await front.done(user);
  await late;
  assert.deepEqual([front.state(user), shown], [{ state: 'done' }, ['hide']]);
  window.listMs = 0;
  // Nobody has the window, so it goes back by itself as after each Done.
  window.refuse = (asked) => asked === 'GET /tabs';
  await assert.rejects(front.open(user), /No answer/);
  window.refuse = () => false;
  for (let time = 0; time < 100 && front.state(user).state !== 'closed'; time++) await pause(50);
  assert.deepEqual(front.state(user), { state: 'closed' });
  assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).body.on, 'background');
});

test('a page that the agent opens in the window is its own too, when the person closes that window', async () => {
  const mine = await open(user, 'https://first.example/');
  await front.open(user);
  const [late, last] = [await open(user, 'https://late.example/'), await open(user, 'https://last.example/')];
  window.tabs.get(user)[1].typed = 'their words';
  await pause(2500);
  shut(user, 1, 2);
  assert.deepEqual((await list(user)).sort(), [mine, late, last].sort());
  assert.equal(await on(user, late), 'window');
  assert.equal(window.tabs.get(user).at(-1).typed, 'their words');
  assert.equal(front.state(user).state, 'open');
  await front.close(user);
  assert.deepEqual([await on(user, mine), await on(user, late), await on(user, last)], ['background', 'background', 'background']);
});

test('a page that says something odd about its form holds up no other', async () => {
  const [mine, odd] = [await open(user, 'https://one.example/'), await open(user, 'https://odd.example/')];
  for (const said of ['{not json', '{"length":3}', '7', '']) {
    background.tabs.get(user)[1].odd = said;
    background.tabs.get(user)[0].typed = 'my words';
    await front.open(user);
    assert.deepEqual([window.tabs.get(user).length, window.tabs.get(user)[0].typed], [2, 'my words'], said);
    for (const tab of window.tabs.get(user)) tab.odd = tab.url.includes('odd') ? said : undefined;
    window.tabs.get(user)[0].typed = 'their words';
    await front.close(user);
    assert.deepEqual([background.tabs.get(user).length, background.tabs.get(user)[0].typed], [2, 'their words'], said);
    assert.deepEqual([await on(user, mine), await on(user, odd)], ['background', 'background']);
  }
});

test('a list that is older than what the agent did since says nothing', { timeout: 20_000 }, async () => {
  const mine = await open(user);
  await front.open(user);
  // The list shows only the first page. Meanwhile the agent opens another one.
  window.staleMs = 200;
  const looks = list(user);
  await pause(50);
  const late = await open(user, 'https://late.example/');
  assert.deepEqual((await looks).sort(), [mine, late].sort());
  // The list still shows both. Meanwhile the agent closes them.
  const again = list(user);
  await pause(50);
  for (const tab of [mine, late]) await ask('DELETE', `/tabs/${tab}?userId=${user}`);
  assert.deepEqual(await again, []);
  window.staleMs = undefined;
  await closed(user);
  assert.deepEqual([await list(user), background.tabs.get(user)], [[], undefined], 'what the agent has closed stays closed');
});

test('a page that the agent closes stays closed, also when the agent does not wait for the answer', async () => {
  const [mine, gone] = [await open(user, 'https://one.example/'), await open(user, 'https://gone.example/')];
  await front.open(user);
  window.closeMs = 200;
  const cut = new AbortController();
  const asked = fetch(`http://127.0.0.1:${front.server.address().port}/tabs/${gone}?userId=${user}`, { method: 'DELETE', signal: cut.signal, headers: { Authorization: `Bearer ${KEY}` } });
  await pause(50); cut.abort();
  await assert.rejects(asked);
  await pause(400);
  assert.deepEqual(await list(user), [mine]);
  await front.close(user);
  assert.deepEqual(await list(user), [mine]);
});

test('a request whose agent has gone is not sent on', async () => {
  const mine = await open(user);
  window.startMs = 400;
  const moving = front.open(user), cut = new AbortController();
  const asked = fetch(`http://127.0.0.1:${front.server.address().port}/tabs/${mine}/press`, { method: 'POST', signal: cut.signal, headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify({ userId: user }) });
  await pause(100); cut.abort();
  await assert.rejects(asked);
  await moving; await pause(100);
  assert.deepEqual([...background.seen, ...window.seen].filter((what) => what.endsWith('/press')), []);
});

test('a browser that ends while it opens the pages costs none of them', async () => {
  const mine = await open(user);
  for (let time = 0; time < 4; time++) {
    window.refuse = (what) => what === 'POST /tabs' && 'crash';
    await assert.rejects(front.open(user));
    assert.equal(await on(user, mine), 'background');
  }
  window.refuse = () => false;
  await front.open(user);
  assert.equal(await on(user, mine), 'window');
});

test("an agent hears that a page doesn't open right now, not that it is gone", async () => {
  const [mine, down] = [await open(user, 'https://one.example/'), await open(user, 'https://down.example/')];
  await front.open(user);
  shut(user, 1);
  window.refuse = (what, { url } = {}) => what === 'POST /tabs' && url.includes('down');
  const { status, body } = await ask('POST', `/tabs/${down}/click`, { userId: user });
  assert.deepEqual([status, body.retryable], [503, true]);
  assert.deepEqual((await list(user)).sort(), [mine, down].sort());
  window.refuse = () => false;
  assert.equal(await on(user, down), 'window');
});

test('no more pages are kept for a role than Camofox gives it', async () => {
  await open(user, 'https://first.example/');
  await front.open(user);
  for (let at = 0; at < 14; at++) { await open(user, `https://site-${at}.example/`); shut(user, 1); await list(user); }
  assert.equal((await list(user)).length, 10);
  await front.close(user);
  assert.equal(background.tabs.get(user).length, 10);
});

test('the end of the app waits for nothing that hangs, and starts nothing', { timeout: 20_000 }, async () => {
  const mine = await open(user);
  await front.open(user);
  window.refuse = () => false;
  window.closeMs = 10_000; window.tabMs = 10_000; // the window's browser hangs
  shut(user);
  const waits = ask('POST', `/tabs/${mine}/click`, { userId: user }).catch(() => 'cut');
  background.tabMs = 10_000;
  await pause(300);
  const [starts, began] = [background.starts, Date.now()];
  await front.stop();
  assert.ok(Date.now() - began < 8000, `${Date.now() - began} ms`);
  await waits; await pause(200);
  assert.deepEqual([background.starts, front.windows()], [starts, []]);
  await assert.rejects(front.open(user), /stopped/);
});

test('a page that the agent closes while others open again is not opened', async () => {
  const [one, two, stays] = [await open(user, 'https://one.example/'), await open(user, 'https://two.example/'), await open(user, 'https://stays.example/')];
  await front.open(user);
  shut(user, 0, 1);
  window.tabMs = 300;
  const again = front.open(user); // opens one, and then two
  await pause(100);
  await ask('DELETE', `/tabs/${two}?userId=${user}`);
  await again;
  assert.deepEqual((await list(user)).sort(), [one, stays].sort());
  assert.deepEqual(window.tabs.get(user).map(({ url }) => url).sort(), ['https://one.example/', 'https://stays.example/']);
});

test("a page that the server doesn't close is still there", async () => {
  const [mine, stays] = [await open(user, 'https://one.example/'), await open(user, 'https://stays.example/')];
  await front.open(user);
  window.refuse = (what) => what.startsWith('DELETE /tabs/');
  assert.equal((await ask('DELETE', `/tabs/${stays}?userId=${user}`)).status, 500);
  window.refuse = () => false;
  assert.deepEqual((await list(user)).sort(), [mine, stays].sort());
  await front.close(user);
  assert.equal(await on(user, stays), 'background');
});

test('the agent can close a page that is open nowhere, and it stays closed', async () => {
  const pages = [];
  for (const name of ['one', 'two', 'three', 'stays']) pages.push(await open(user, `https://${name}.example/`));
  const [one, two, three, stays] = pages, close = async (tab) => (await ask('DELETE', `/tabs/${tab}?userId=${user}`)).status;
  await front.open(user);
  window.strict = background.strict = true;
  shut(user, 0);
  assert.equal((await list(user)).length, 4); // everybody knows that the person has closed the first one
  assert.equal(await close(one), 200);
  shut(user, 0);
  assert.equal(await close(two), 200, 'nobody has noticed yet that this one is closed');
  assert.deepEqual((await list(user)).sort(), [three, stays].sort());
  // One that didn't open again after the move, and no browser that must start for it.
  background.refuse = (what, { url } = {}) => what === 'POST /tabs' && url.includes('three');
  await front.close(user);
  background.refuse = () => false;
  await background.stop();
  const { starts } = background;
  assert.equal(await close(three), 200);
  assert.equal(background.starts, starts);
  assert.equal((await list(user)).includes(three), false);
  assert.equal((await ask('DELETE', `/tabs/unknown?userId=${user}`)).status, 404, 'about any other page the server decides');
});

test('a window that never closes holds its role up for a while, not for good', { timeout: 30_000 }, async () => {
  for (const how of ['fails', 'hangs']) {
    const mine = await open(user), theirs = await open(other);
    await front.open(user); await front.open(other);
    if (how === 'fails') window.refuse = (what) => what === `DELETE /sessions/${user}`; else window.closeMs = 9000;
    const began = Date.now(), closing = front.close(user);
    await pause(100);
    assert.equal(await on(user, mine), 'background', how); // the agent waits with its request
    assert.ok(Date.now() - began < 6000, `${how}: ${Date.now() - began} ms`);
    await closing;
    await closed(other); // the whole browser had to end, and the other role comes back too
    assert.equal(await on(other, theirs), 'background');
    window.refuse = () => false; window.closeMs = 0;
    await front.open(other); // and it may have a window again
    assert.equal(await on(other, theirs), 'window');
    await front.close(other);
  }
});

test('a browser that no longer answers holds up no window for long', { timeout: 30_000 }, async () => {
  const mine = await open(user);
  await front.open(user);
  window.listMs = 12_000; // longer than anybody waits for a list
  const began = Date.now();
  await front.close(user);
  assert.ok(Date.now() - began < 20_000, `${Date.now() - began} ms`);
  assert.equal(await on(user, mine), 'background');
});

test('a window waits for a background server that still stops and saves', async () => {
  await open(user);
  background.stopMs = 800;
  const stopping = background.stop();
  await pause(50);
  const opening = front.open(user, 'https://sign-in.example/');
  await pause(400);
  assert.equal(owners.get(user), 'background', 'it still writes the profile');
  assert.equal(window.tabs.size, 0);
  await opening; await stopping;
  assert.deepEqual([owners.get(user), window.tabs.get(user).length, window.tabs.get(user)[0].url], ['window', 1, 'https://sign-in.example/']);
  // The other way: the window's server still stops, and the agent asks.
  window.stopMs = 800;
  const closing = front.close(user);
  await pause(50);
  assert.equal((await ask('POST', '/tabs', { userId: user, sessionKey: 'work', url: 'https://agent.example/' })).status, 200);
  assert.equal(owners.get(user), 'background');
  await closing;
});

/**
 * Every way in which the server that a role leaves can end, or not, in both directions. `leaves` prepares the server, and
 * says so when the role must stay there. No case may ever have the role in both (`clashes`), and the page is always somewhere.
 */
const ways = {
  'runs': () => {},
  'still stops': (server) => { server.stopMs = 700; void server.stop(); },
  'has crashed, and its browser still runs': (server) => { server.leftMs = 700; server.crash(); },
  'crashes while the role leaves': (server) => { server.leftMs = 700; server.refuse = (what) => what.startsWith('DELETE /sessions/') && 'crash'; },
  'has crashed, and starts again for somebody else': (server) => { server.leftMs = 400; server.startMs = 400; server.crash(); void server.ensure(); },
  "fails to close the session, and says so": (server) => { server.refuse = (what) => what === `DELETE /sessions/${user}`; return 'stays'; },
  'closes the session, but its answer is an error': (server) => { server.refuse = (what) => what === `DELETE /sessions/${user}` && 'after'; return 'stays'; },
};
for (const [way, leaves] of Object.entries(ways)) for (const others of [false, true]) {
  test(`to the window, from a background server that ${way}${others ? ', with another window open' : ''}`, { timeout: 15_000 }, async () => {
    if (others) { await open(other); await front.open(other); }
    const mine = await open(user), stays = leaves(background);
    const result = await front.open(user, 'https://sign-in.example/').then(() => 'open', (error) => error.message);
    background.refuse = () => false;
    assert.equal(result, stays ? 'It hangs' : 'open');
    assert.equal(front.state(user).state, stays ? 'closed' : 'open');
    if (stays) assert.equal(await on(user, mine), 'background');
    else assert.deepEqual([owners.get(user), window.tabs.get(user).length], ['window', 1]);
    if (others) assert.equal(owners.get(other), 'window');
  });
  test(`back from a window server that ${way}${others ? ', with another window open' : ''}`, { timeout: 15_000 }, async () => {
    if (others) { await open(other); await front.open(other); }
    const mine = await open(user);
    await front.open(user);
    leaves(window);
    const asked = on(user, mine), closing = front.close(user);
    assert.equal(await asked, 'background', 'the agent waits, and then has its page');
    await closing;
    window.refuse = () => false;
    assert.deepEqual([owners.get(user), front.state(user).state], ['background', 'closed']);
  });
}

test('at the end of the app each role is in one server only, whatever happens to the servers meanwhile', { timeout: 40_000 }, async () => {
  for (const [way, leaves] of Object.entries(ways)) for (const during of ['a move to the window', 'a move back', 'nothing']) {
    await open(user); await open(other);
    if (during !== 'a move to the window') await front.open(user);
    leaves(during === 'a move to the window' ? background : window);
    const moves = (during === 'nothing' ? Promise.resolve() : during === 'a move back' ? front.close(user) : front.open(user)).catch(() => {});
    await pause(30);
    const began = Date.now();
    await front.stop();
    await Promise.all([moves, background.stop(), window.stop()]);
    assert.ok(Date.now() - began < 7000, `${way}, ${during}: ${Date.now() - began} ms`);
    assert.deepEqual([background.running, window.running, owners.size, clashes], [false, false, 0, []], `${way}, ${during}`);
    await fresh();
  }
});

test('"Show the window" that fails says nothing about a window that is still there', async () => {
  await open(user);
  await front.open(user);
  for (const state of ['open', 'done']) {
    if (state === 'done') await front.done(user);
    window.refuse = (what) => what === 'GET /tabs';
    await assert.rejects(front.open(user), /No answer/);
    window.refuse = () => false;
    assert.deepEqual(front.state(user), { state });
  }
});

test('a role leaves a server only after the page that Camofox still opens there, also when its agent has given up', { timeout: 20_000 }, async () => {
  const gives = async () => {
    const cut = new AbortController(), asked = fetch(`http://127.0.0.1:${front.server.address().port}/tabs`, { method: 'POST', signal: cut.signal,
      headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: user, sessionKey: 'work', url: 'https://late.example/' }) });
    await pause(100); cut.abort();
    await assert.rejects(asked);
  };
  await background.ensure();
  background.tabMs = 400;
  await gives();
  await front.open(user);
  await pause(500);
  assert.deepEqual([background.tabs.get(user), window.tabs.get(user).length, owners.get(user)], [undefined, 1, 'window']);
  background.tabMs = 0; window.tabMs = 400;
  await gives();
  await front.close(user);
  await pause(500);
  assert.deepEqual([window.tabs.get(user), background.tabs.get(user).map(({ url }) => url), owners.get(user)],
    [undefined, ['https://late.example/', 'https://late.example/'], 'background'], 'the page is the agent\'s, as on a server');
});

test("a role moves nowhere while nobody can tell whether its server's browser is gone, and does so by itself after that", { timeout: 40_000 }, async () => {
  for (const others of [false, true]) {
    if (others) { await fresh(); await open(other); await front.open(other); }
    // To the window: it fails with the normal words, and the role stays with the background.
    const mine = await open(user);
    background.unclear = true; background.crash();
    await assert.rejects(front.open(user), /not certain/);
    assert.deepEqual([front.state(user), owners.get(user), window.tabs.has(user)], [{ state: 'closed', error: 'not certain' }, 'background', false]);
    assert.equal((await ask('POST', `/tabs/${mine}/click`, { userId: user })).status, 503, 'an agent may try again later');
    background.unclear = false;
    await front.open(user, 'https://sign-in.example/');
    assert.deepEqual([front.state(user), owners.get(user)], [{ state: 'open' }, 'window']);
    // Back: the window goes away for the person, but its role waits.
    const tab = (await list(user))[0];
    window.unclear = true; window.crash();
    await assert.rejects(front.close(user), /not certain/);
    assert.deepEqual([front.state(user), owners.get(user), background.tabs.has(user)], [{ state: 'closing' }, 'window', false]);
    assert.equal((await ask('POST', `/tabs/${tab}/click`, { userId: user })).status, 503);
    await assert.rejects(front.open(user), /not certain/); // a press doesn't help either
    assert.equal(front.state(user).state, 'closing');
    window.unclear = false;
    await closed(user); // nobody has to ask for that
    assert.equal(await on(user, tab), 'background');
    if (others) { await closed(other); assert.equal(owners.get(other), 'background', 'theirs too'); }
  }
});

test("a window server that ends without a clear answer while it opens a role keeps that role until it is certain", { timeout: 20_000 }, async () => {
  const mine = await open(user);
  window.refuse = (what) => { if (what === 'POST /tabs') { window.unclear = true; window.crash(); return true; } };
  await assert.rejects(front.open(user));
  assert.deepEqual([front.state(user).state, owners.get(user), background.tabs.has(user)], ['closing', 'window', false]);
  window.refuse = () => false; window.unclear = false;
  await closed(user);
  assert.equal(await on(user, mine), 'background');
});
