/**
 * The one address agents know (CAMOFOX_URL). Behind it are up to two Camofox servers with the same saved profiles:
 *
 *   background   headless, for every role
 *   window       with normal windows, only for the roles whose person is asked to do something
 *
 * Camofox shows windows for all roles or for none, and two servers must never write the same profile. So each role
 * ("identity", Camofox's userId) belongs to exactly one server at a time. Moving it closes its session on one, which
 * saves its sign-ins, and only then opens it on the other. Requests for it wait meanwhile. Its tabs keep their ids, so
 * an agent, the Approvals page and the CAPTCHA solver carry on without knowing.
 *
 * A person may close a window at any moment, and each page has its own. So a page of the agent is never "gone" by that:
 * it stays in the role's list of tabs, and opens again when somebody asks for it.
 *
 *   GET  /oma/window?userId=…              {"state": "closed|opening|open|done|closing", "error"?}
 *   GET  /oma/window                       {"windows": [{"identity", "state"}]}
 *   POST /oma/window {userId, open: true, url?}   opens the window, or brings it to the front
 *   POST /oma/window {userId, open: false}        the person is done: the window goes away, the page stays for the agent
 *   POST /oma/window {userId, close: true}        closes the window for good
 *
 * A POST answers at once with the state; opening and closing take some seconds.
 */

import { timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { readFields, writeFields } from './pages.mjs';

const MAX_BODY = 64 * 1024 ** 2, WATCH_MS = 2000, DRAIN_MS = 5000, RETRY_MS = 1000, FORM_TRIES = 10, FORM_WAIT_MS = 300, PAGE_TRIES = 3;
const BUSY = "The agent is still busy in its page.";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
const tabsOf = (identity) => `/tabs?userId=${encodeURIComponent(identity)}`, sessionOf = (identity) => `/sessions/${encodeURIComponent(identity)}`;
const json = (response, status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
const idle = { ok: true, engine: 'camoufox', browserConnected: false, browserRunning: false, activeTabs: 0, activeSessions: 0 };

export class Front {
  /** identity -> { state, moving?, tabs: [{ id, url, group, fields }], came: Set(id), closed: Set(id), turn, last } while it isn't
   *  in the background server. `came`: the agent's pages, not a popup of a site. `closed`: by the agent itself. */
  #windows = new Map();
  /** identity -> Map(id -> page): pages of the agent that aren't open anywhere, because the person closed their window or they
   *  didn't open again. */
  #missing = new Map();
  /** identity -> Map(the id agents know -> the id the server uses now) */
  #ids = new Map();
  /** identity -> requests under way */
  #busy = new Map();
  #errors = new Map();
  #timer; #ending = false;
  lastUse = 0;

  /** @param {{ key: string, background: object, window: object, system: object, doneMs?: number, busyMs?: number, log?: Function }} options */
  constructor({ key, background, window, system, doneMs = 600_000, busyMs = 60_000, log = () => {} }) {
    Object.assign(this, { key: Buffer.from(key), background, window, system, doneMs, busyMs, log });
    this.server = createServer((request, response) => this.#answer(request, response).catch((error) => {
      this.log(`Browser request failed: ${error.message}`);
      if (!response.headersSent) json(response, 503, { error: error.message, code: 'browser_unavailable', retryable: true });
      else response.destroy();
    }));
    // A slow page may take Camofox longer than Node's default five minutes to answer.
    this.server.requestTimeout = 0;
  }

  // Requests

  #allowed(request) {
    const given = Buffer.from(String(request.headers.authorization ?? '').replace(/^Bearer /, ''));
    return given.length === this.key.length && timingSafeEqual(given, this.key);
  }

  async #answer(request, response) {
    const url = new URL(request.url, 'http://browser');
    if (url.pathname === '/health' && request.method === 'GET') {
      // Closed as idle is healthy: the next tab opens it again.
      return json(response, 200, (this.background.running && await this.background.health()) || idle);
    }
    if (!this.#allowed(request)) return json(response, 401, { error: 'Unauthorized' });
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      if ((size += chunk.length) > MAX_BODY) return json(response, 413, { error: 'Request too large' });
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    let fields;
    try { fields = JSON.parse(body.toString()); } catch { /* not every request has a JSON body */ }
    const identity = fields?.userId ?? url.searchParams.get('userId') ?? decodeURIComponent(/^\/sessions\/([^/]+)/.exec(url.pathname)?.[1] ?? '');
    if (url.pathname === '/oma/window') return this.#window(request, response, String(identity), fields);

    this.lastUse = Date.now();
    const path = url.pathname + url.search, asked = ({ id }) => path.includes(id) || Boolean(fields) && body.includes(id);
    for (let again = false; ; again = true) {
      while (this.#windows.get(identity)?.moving) await this.#settled(identity);
      const held = this.#windows.get(identity), server = held ? this.window : this.background;
      if (held) held.last = Date.now();
      if (request.method === 'DELETE') this.#closing(identity, held, url.pathname);
      let open;
      const answered = await this.#during(identity, async () => {
        if (request.method === 'GET' && url.pathname === '/tabs' && (held || this.#missing.has(identity) || !server.running)) {
          return json(response, 200, { running: true, tabs: await this.#list(identity, held) });
        }
        if (held && !server.running) return void (open = []); // the person quit the browser, or it crashed
        await server.ensure();
        await this.#reopen(identity, held, asked);
        const ids = this.#ids.get(identity) ?? new Map();
        const swap = (text, back) => {
          for (const [known, now] of ids) text = back ? text.replaceAll(now, known) : text.replaceAll(known, now);
          return text;
        };
        // The person may have closed the window of this page a moment ago.
        const lost = async () => (open = await this.#look(identity, held)).every(({ tabId }) => !asked({ id: tabId }));
        return this.#pass(server, request, response, swap(path), ids.size && fields ? Buffer.from(swap(body.toString())) : body,
          (text) => swap(text, true), !again && held?.tabs.some((page) => asked(page) && !held.closed.has(page.id)) ? lost : undefined);
      });
      if (answered) return;
      if (!open.length) await this.close(identity);
    }
  }

  /** Counts as a request under way: no role moves meanwhile. */
  async #during(identity, work) {
    this.#busy.set(identity, (this.#busy.get(identity) ?? 0) + 1);
    try {
      return await work();
    } finally {
      const left = this.#busy.get(identity) - 1;
      if (left) this.#busy.set(identity, left); else this.#busy.delete(identity);
    }
  }

  /** Passes a request on. False, and no answer yet, when Camofox doesn't have the tab and `lost` says that this is news. */
  #pass(server, request, response, path, body, rename, lost) {
    return new Promise((resolve, reject) => {
      const { host: _host, connection: _connection, 'content-length': _length, 'transfer-encoding': _encoding, ...headers } = request.headers;
      const there = httpRequest({ host: '127.0.0.1', port: server.port, method: request.method, path,
        headers: { ...headers, ...(body.length ? { 'Content-Length': body.length } : {}) } }, (answer) => {
        const { connection: _c, 'transfer-encoding': _t, 'content-length': length, ...kept } = answer.headers;
        answer.on('error', reject);
        if (!/json/.test(answer.headers['content-type'] ?? '')) {
          response.writeHead(answer.statusCode, { ...kept, ...(length ? { 'content-length': length } : {}) });
          answer.pipe(response);
          return response.on('close', () => resolve(true));
        }
        const parts = [];
        answer.on('data', (part) => parts.push(part));
        answer.on('end', async () => {
          const text = Buffer.concat(parts).toString();
          if (lost && [404, 410].includes(answer.statusCode) && /"Tab not found"|"browser_restarted"/.test(text) && await lost().catch(() => false)) return resolve(false);
          response.writeHead(answer.statusCode, kept).end(rename(text));
          resolve(true);
        });
      });
      response.on('close', () => { if (!response.writableFinished) there.destroy(); });
      there.on('error', reject);
      there.end(body);
    });
  }

  /** Somebody asked for something lately, or a role is on its way between the servers. */
  inUse(ms) {
    return Date.now() - this.lastUse < ms || [...this.#windows.values()].some(({ moving }) => moving);
  }

  /** Stops the background server when nobody uses it. */
  async rest(ms) {
    if (!this.background.running || this.inUse(ms)) return;
    const health = await this.background.health();
    if (!health || health.activeSessions || this.inUse(ms)) return;
    // Camofox has closed every page that nobody used for so long. The missing ones are no different.
    for (const identity of this.#missing.keys()) if (!this.#windows.has(identity)) this.#missing.delete(identity);
    await this.background.stop();
  }

  async #settled(identity) {
    for (let held; (held = this.#windows.get(identity))?.moving;) await held.moving.catch(() => {});
  }

  /** Camofox itself, for our own steps. */
  async #ask(server, method, path, body) {
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, signal: AbortSignal.timeout(60_000),
      headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(answer.error ?? `The browser answered ${response.status}.`);
    return answer;
  }

  // Windows

  async #window(request, response, identity, fields) {
    if (!identity && request.method === 'GET') return json(response, 200, { windows: this.windows() });
    if (!identity) return json(response, 400, { error: 'userId is required' });
    if (request.method === 'POST') {
      const step = fields?.close === true ? this.close(identity) : fields?.open === true ? this.open(identity, fields.url)
        : fields?.open === false ? this.done(identity) : undefined;
      if (!step) return json(response, 400, { error: 'Say open: true, open: false or close: true.' });
      step.catch((error) => this.log(`The window of ${identity}: ${error.message}`));
    }
    return json(response, 200, this.state(identity));
  }

  state(identity) {
    const state = this.#windows.get(identity)?.state ?? 'closed', error = this.#errors.get(identity);
    return { state, ...(error ? { error } : {}) };
  }

  windows() {
    return [...this.#windows].map(([identity, { state }]) => ({ identity, state }));
  }

  /** Shows the role's pages in a normal window, at `url` when it has none open. Resolves when the window is there. */
  async open(identity, url) {
    for (let held; (held = this.#windows.get(identity));) {
      if (held.state === 'opening') return held.moving;
      if (held.moving) { await this.#settled(identity); continue; }
      if (await (held.showing ??= this.#again(identity, held).finally(() => { held.showing = undefined; }))) return;
    }
    const mine = { state: 'opening', tabs: [], came: new Set(), closed: new Set(), turn: 0, last: Date.now() };
    this.#windows.set(identity, mine);
    this.#errors.delete(identity);
    mine.moving = this.#show(identity, mine, url);
    try {
      await mine.moving;
    } catch (error) {
      this.#errors.set(identity, error.message);
      throw error;
    }
    this.#watch();
    await this.#front();
  }

  /** Shows a window that is there already. False when it isn't any more. When it fails, the role is whose it was before. */
  async #again(identity, held) {
    const { state } = held;
    held.state = 'open'; // said at once, because the person looks at the button
    this.#errors.delete(identity);
    try {
      const open = await this.#look(identity, held);
      if (held.moving) return false;
      if (!open.length) { await this.close(identity); return false; } // the person closed it a moment ago
      await this.#during(identity, () => this.#reopen(identity, held, () => true));
      if (held.state === 'open') await this.#front(); // not when the person has said Done meanwhile
      return true;
    } catch (error) {
      if (held.state === 'open') held.state = state;
      this.#errors.set(identity, error.message);
      throw error;
    }
  }

  async #front() {
    const pid = await this.system.browserPid(this.window.pid);
    if (pid) await this.system.bringToFront(pid);
  }

  async #show(identity, mine, url) {
    let pages = [];
    try {
      if (!await this.#drained(identity, this.busyMs)) throw new Error(BUSY); // better no window than a page cut off
      if (this.background.running) {
        pages = await this.#pages(this.background, identity);
        await this.#ask(this.background, 'DELETE', sessionOf(identity));
      }
      pages = [...this.#missing.get(identity)?.values() ?? [], ...pages];
      const tabs = await this.#arrive(this.window, identity, pages.length ? pages : [{ url: url ?? 'about:blank', group: 'oma' }]);
      Object.assign(mine, { tabs, came: new Set(tabs.map(({ id }) => id)), state: 'open', moving: undefined });
    } catch (error) {
      // Back to where it was: the window's session must be gone before the background server may have the role again.
      mine.state = 'closing';
      await this.#release(identity);
      const kept = this.background.running ? await this.#ask(this.background, 'GET', tabsOf(identity)).catch(() => ({})) : {};
      if (pages.length && !kept.tabs?.length) await this.#arrive(this.background, identity, pages).catch(() => {});
      this.#windows.delete(identity);
      await this.#lastWindow();
      throw error;
    }
  }

  /** Waits for the role's requests under way, not for long when the app ends. False when there still is one. */
  async #drained(identity, ms) {
    for (const began = Date.now(); this.#busy.has(identity) && Date.now() - began < (this.#ending ? Math.min(ms, DRAIN_MS) : ms);) await pause(50);
    return !this.#busy.has(identity);
  }

  /** What `server` has open of the role, with the ids that agents know. */
  async #tabs(server, identity) {
    if (!server.running) return [];
    const { tabs } = await this.#ask(server, 'GET', tabsOf(identity));
    return tabs.map((tab) => { const id = this.#known(identity, tab.tabId); return { ...tab, tabId: id, targetId: id }; });
  }

  /** The same for a role with a window. A page of the agent that isn't there had its window closed by the person. */
  async #look(identity, held) {
    const { turn } = held, open = await this.#tabs(this.window, identity);
    if (open.length && !held.moving && held.turn === turn) this.#away(identity, held, open.map(({ tabId }) => tabId));
    return open;
  }

  /** The pages last seen in the window that the agent has not closed: its own, or `all`, with what a site has opened. */
  #kept(held, all) {
    return held.tabs.filter(({ id }) => !held.closed.has(id) && (all || held.came.has(id)));
  }

  #away(identity, held, open) {
    for (const page of this.#kept(held)) if (!open.includes(page.id)) this.#miss(identity, page);
  }

  #miss(identity, page) {
    if (!this.#missing.has(identity)) this.#missing.set(identity, new Map());
    this.#missing.get(identity).set(page.id, page);
  }

  /** The role's list of tabs. The pages that aren't open right now are in it, and looking opens none of them. */
  async #list(identity, held) {
    const open = held ? await this.#look(identity, held) : await this.#tabs(this.background, identity);
    const away = new Map([...this.#missing.get(identity)?.values() ?? [], ...held ? this.#kept(held, !open.length) : []].map((page) => [page.id, page]));
    for (const { tabId } of open) away.delete(tabId);
    // The person has just closed the window: all pages go back.
    if (held && !open.length && !held.moving) this.close(identity).catch((error) => this.log(`The window of ${identity}: ${error.message}`));
    return [...[...away.values()].map(({ id, url, group }) => ({ targetId: id, tabId: id, url, title: '', listItemId: group })), ...open];
  }

  /** Opens the missing pages that are `asked` for, once for everybody who asks meanwhile. */
  async #reopen(identity, held, asked) {
    for (const page of [...this.#missing.get(identity)?.values() ?? []].filter(asked)) {
      await (page.opening ??= this.#arrive(held ? this.window : this.background, identity, [page], true).then(([there]) => {
        if (!held) return;
        held.came.add(there.id); held.turn++;
        held.tabs = [...held.tabs.filter(({ id }) => id !== there.id), there];
      }, () => {}).finally(() => { page.opening = undefined; })); // it says itself why it didn't open
    }
  }

  /** The role's pages with what is typed in them. When a page doesn't say, it is what `before` knew about it. */
  async #pages(server, identity, before = []) {
    const { tabs } = await this.#ask(server, 'GET', tabsOf(identity)), pages = [];
    for (const { tabId, url, listItemId } of tabs) {
      const id = this.#known(identity, tabId);
      const { result } = await this.#ask(server, 'POST', `/tabs/${tabId}/evaluate`, { userId: identity, expression: readFields, timeoutMs: 3000 }).catch(() => ({}));
      const fields = result ? JSON.parse(result) : before.find((page) => page.id === id && page.url === url)?.fields ?? [];
      pages.push({ id, url, group: listItemId, fields });
    }
    return pages;
  }

  /**
   * Opens the pages in `server`, beside what the role has there when it `stays`. One that doesn't open, because its site
   * is down for example, holds up no other. It is missing then, and gone after some tries.
   */
  async #arrive(server, identity, pages, stays = false) {
    if (!stays || !this.#ids.has(identity)) this.#ids.set(identity, new Map());
    try {
      await server.ensure();
    } catch (error) {
      for (const page of pages) if (page.id) this.#miss(identity, page);
      throw error;
    }
    const tabs = [];
    let problem;
    for (const page of pages) {
      const { id, url, group, fields } = page;
      try {
        const { tabId } = await this.#ask(server, 'POST', '/tabs', { userId: identity, sessionKey: group, ...(/^https?:/.test(url) ? { url } : {}) });
        if (id && id !== tabId) this.#ids.get(identity).set(id, tabId);
        await this.#type(server, identity, tabId, fields);
        this.#missing.get(identity)?.delete(id);
        tabs.push({ id: id ?? tabId, url, group, fields });
      } catch (error) {
        problem = error;
        this.log(`A page of ${identity} didn't open again: ${error.message}`);
        page.tries = (page.tries ?? 0) + 1;
        if (id && page.tries < PAGE_TRIES) this.#miss(identity, page); else this.#missing.get(identity)?.delete(id);
      }
    }
    if (!tabs.length) throw problem;
    return tabs;
  }

  /** Types into the page what was in its form. Many pages draw their form a moment after they have opened. */
  async #type(server, identity, tabId, fields = []) {
    for (let time = 0; fields.length && time < FORM_TRIES; time++) {
      if (time) await pause(FORM_WAIT_MS);
      const { result } = await this.#ask(server, 'POST', `/tabs/${tabId}/evaluate`, { userId: identity, expression: writeFields(fields, time > 0) }).catch(() => ({}));
      if (result) fields = JSON.parse(result);
    }
  }

  /**
   * Ends the role's session in the window server, which saves its sign-ins. It goes on until that is certain, because two
   * servers must never write one profile. The whole server may end for it only when nobody else has a window there.
   */
  async #release(identity) {
    for (; !this.window.gone; await pause(RETRY_MS)) {
      if (!this.window.running) continue; // it starts for somebody else, or still saves
      try {
        return void await this.#ask(this.window, 'DELETE', sessionOf(identity));
      } catch (error) {
        this.log(`The window of ${identity} didn't close yet: ${error.message}`);
        const others = [...this.#windows].some(([other, { state }]) => other !== identity && state !== 'closing');
        if (this.#ending || !others) await this.window.stop();
      }
    }
  }

  /** The agent closes a page, a group of them or its session: when none is left then, no person has closed the window. */
  #closing(identity, held, path) {
    const [, kind, id, group] = path.split('/').map(decodeURIComponent);
    const meant = (page) => kind === 'sessions' || (id === 'group' ? page.group === group : page.id === id);
    const missing = this.#missing.get(identity);
    for (const page of [...held?.tabs ?? [], ...missing?.values() ?? []]) if (meant(page)) { held?.closed.add(page.id); missing?.delete(page.id); }
  }

  #known(identity, now) {
    for (const [known, current] of this.#ids.get(identity) ?? []) if (current === now) return known;
    return now;
  }

  /**
   * The person is done. The page stays as they left it (a solved check doesn't survive a reload), only out of sight,
   * so the agent carries on in it. The role goes back when the agent hasn't used it for a while.
   */
  async done(identity) {
    while (this.#windows.get(identity)?.moving) await this.#settled(identity);
    const held = this.#windows.get(identity);
    if (held?.state !== 'open') return;
    Object.assign(held, { state: 'done', last: Date.now() });
    this.#errors.delete(identity);
    if ([...this.#windows.values()].some(({ state }) => state === 'open' || state === 'opening')) return;
    const pid = await this.system.browserPid(this.window.pid);
    if (pid) await this.system.hide(pid);
  }

  /** Closes the role's window and hands the role back to the background browser, with its pages unless `pages` is false. */
  async close(identity, { pages = true } = {}) {
    while (this.#windows.get(identity)?.moving) await this.#settled(identity);
    const held = this.#windows.get(identity);
    if (!held) return;
    const { state } = held;
    held.state = 'closing';
    this.#errors.delete(identity);
    held.moving = (async () => {
      let stays = false;
      try {
        // A tab that opens there after the end of the session would belong to two browsers.
        if (!await this.#drained(identity, pages ? this.busyMs : DRAIN_MS) && pages) { stays = true; throw new Error(BUSY); }
        const now = pages && this.window.running ? await this.#pages(this.window, identity, held.tabs).catch(() => []) : [];
        await this.#release(identity);
        // None there means that the person closed the window. Its pages are the agent's work too.
        const back = new Map([...this.#missing.get(identity)?.values() ?? [], ...this.#kept(held, !now.length), ...now].map((page) => [page.id, page]));
        for (const id of held.closed) back.delete(id);
        this.#missing.delete(identity);
        if (pages && back.size) await this.#arrive(this.background, identity, [...back.values()]).catch((error) => this.log(`The pages of ${identity} wait: ${error.message}`));
        else this.#ids.delete(identity);
      } finally {
        if (stays) Object.assign(held, { state, moving: undefined }); else this.#windows.delete(identity);
      }
    })();
    await held.moving;
    await this.#lastWindow();
  }

  async #lastWindow() {
    if (this.#windows.size) return;
    clearInterval(this.#timer); this.#timer = undefined;
    await this.window.stop();
  }

  // Notices that the person closed the window or quit the browser, and that the agent is finished with a page.
  #watch() {
    this.#timer ??= setInterval(() => {
      for (const [identity, held] of this.#windows) this.#check(identity, held).catch((error) => this.log(`Window check failed: ${error.message}`));
    }, WATCH_MS);
    this.#timer.unref();
  }

  async #check(identity, held) {
    if (held.moving || held.checking) return;
    held.checking = true;
    try {
      if (held.state === 'done' && !this.#busy.has(identity) && Date.now() - held.last > this.doneMs) return await this.close(identity);
      const { turn } = held, tabs = this.window.running ? await this.#pages(this.window, identity, held.tabs).catch(() => held.tabs) : [];
      if (held.moving || held.turn !== turn) return;
      if (!tabs.length) return await this.close(identity);
      this.#away(identity, held, tabs.map(({ id }) => id));
      held.tabs = tabs;
    } finally {
      held.checking = false;
    }
  }

  async stop() {
    this.#ending = true;
    this.server.close();
    await Promise.all([...this.#windows.keys()].map((identity) => this.close(identity, { pages: false }).catch(() => {})));
    clearInterval(this.#timer);
    this.server.closeAllConnections();
  }
}
