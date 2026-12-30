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

const MAX_BODY = 64 * 1024 ** 2, WATCH_MS = 2000, DRAIN_MS = 5000, RETRY_MS = 1000, FORM_TRIES = 10, FORM_WAIT_MS = 300;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
const tabsOf = (identity) => `/tabs?userId=${encodeURIComponent(identity)}`, sessionOf = (identity) => `/sessions/${encodeURIComponent(identity)}`;
const json = (response, status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
const idle = { ok: true, engine: 'camoufox', browserConnected: false, browserRunning: false, activeTabs: 0, activeSessions: 0 };

export class Front {
  /** identity -> { state, moving?, tabs: [{ id, url, group, fields }], missing: [the same], closed: Set(id), last }
   *  while it isn't in the background server */
  #windows = new Map();
  /** identity -> Map(the id agents know -> the id the server uses now) */
  #ids = new Map();
  /** identity -> requests under way */
  #busy = new Map();
  #errors = new Map();
  #timer; #ending = false;
  lastUse = 0;

  /** @param {{ key: string, background: object, window: object, system: object, doneMs?: number, log?: Function }} options */
  constructor({ key, background, window, system, doneMs = 600_000, log = () => {} }) {
    Object.assign(this, { key: Buffer.from(key), background, window, system, doneMs, log });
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
    let body = Buffer.concat(chunks), fields;
    try { fields = JSON.parse(body.toString()); } catch { /* not every request has a JSON body */ }
    const identity = fields?.userId ?? url.searchParams.get('userId') ?? decodeURIComponent(/^\/sessions\/([^/]+)/.exec(url.pathname)?.[1] ?? '');
    if (url.pathname === '/oma/window') return this.#window(request, response, String(identity), fields);

    this.lastUse = Date.now();
    await this.#settled(identity);
    const held = this.#windows.get(identity), server = held ? this.window : this.background;
    if (held) held.last = Date.now();
    if (held && request.method === 'DELETE') this.#closing(held, url.pathname);
    // Looking for tabs doesn't need a browser that isn't there.
    if (!server.running && request.method === 'GET' && url.pathname === '/tabs') return json(response, 200, { running: true, tabs: [] });
    this.#busy.set(identity, (this.#busy.get(identity) ?? 0) + 1);
    try {
      await server.ensure();
      const swap = (text, back) => {
        for (const [known, now] of this.#ids.get(identity) ?? []) text = back ? text.replaceAll(now, known) : text.replaceAll(known, now);
        return text;
      };
      if (this.#ids.has(identity) && fields) body = Buffer.from(swap(body.toString()));
      await this.#pass(server, request, response, swap(url.pathname + url.search), body, (text) => swap(text, true));
    } finally {
      const left = this.#busy.get(identity) - 1;
      if (left) this.#busy.set(identity, left); else this.#busy.delete(identity);
    }
  }

  #pass(server, request, response, path, body, rename) {
    return new Promise((resolve, reject) => {
      const { host: _host, connection: _connection, 'content-length': _length, 'transfer-encoding': _encoding, ...headers } = request.headers;
      const there = httpRequest({ host: '127.0.0.1', port: server.port, method: request.method, path,
        headers: { ...headers, ...(body.length ? { 'Content-Length': body.length } : {}) } }, (answer) => {
        const { connection: _c, 'transfer-encoding': _t, 'content-length': length, ...kept } = answer.headers;
        answer.on('error', reject);
        if (!/json/.test(answer.headers['content-type'] ?? '')) {
          response.writeHead(answer.statusCode, { ...kept, ...(length ? { 'content-length': length } : {}) });
          answer.pipe(response);
          return response.on('close', resolve);
        }
        const parts = [];
        answer.on('data', (part) => parts.push(part));
        answer.on('end', () => {
          response.writeHead(answer.statusCode, kept).end(rename(Buffer.concat(parts).toString()));
          resolve();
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
    if (health && !health.activeSessions && !this.inUse(ms)) await this.background.stop();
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
    return { state, ...(state === 'closed' && error ? { error } : {}) };
  }

  windows() {
    return [...this.#windows].map(([identity, { state }]) => ({ identity, state }));
  }

  /** Shows the role's pages in a normal window, at `url` when it has none open. Resolves when the window is there. */
  async open(identity, url) {
    const held = this.#windows.get(identity);
    if (held?.state === 'opening') return held.moving;
    if (held?.state === 'closing') await this.#settled(identity);
    if (!this.#windows.has(identity)) {
      const mine = { state: 'opening', tabs: [], missing: [], closed: new Set(), last: Date.now() };
      this.#windows.set(identity, mine); this.#errors.delete(identity);
      mine.moving = this.#show(identity, mine, url);
      try {
        await mine.moving;
      } catch (error) {
        this.#errors.set(identity, error.message);
        throw error;
      }
    } else {
      this.#windows.get(identity).state = 'open';
    }
    await this.#front();
    this.#watch();
  }

  async #front() {
    const pid = await this.system.browserPid(this.window.pid);
    if (pid) await this.system.bringToFront(pid);
  }

  async #show(identity, mine, url) {
    let pages = [];
    try {
      if (this.background.running) {
        await this.#drained(identity);
        pages = await this.#pages(this.background, identity);
        await this.#ask(this.background, 'DELETE', sessionOf(identity));
      }
      Object.assign(mine, await this.#arrive(this.window, identity, pages.length ? pages : [{ url: url ?? 'about:blank', group: 'oma' }]),
        { state: 'open', moving: undefined });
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

  /** Waits for the role's requests under way. */
  async #drained(identity) {
    for (const end = Date.now() + DRAIN_MS; this.#busy.has(identity) && Date.now() < end;) await pause(50);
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

  /** Opens the pages in `server`. One that doesn't open, because its site is down for example, is `missing` and holds up no other. */
  async #arrive(server, identity, pages) {
    await server.ensure();
    const ids = new Map(), tabs = [], missing = [];
    let problem;
    for (const page of pages) {
      try {
        const { tabId } = await this.#ask(server, 'POST', '/tabs', { userId: identity, sessionKey: page.group, ...(/^https?:/.test(page.url) ? { url: page.url } : {}) });
        if (page.id && page.id !== tabId) ids.set(page.id, tabId);
        await this.#type(server, identity, tabId, page.fields);
        tabs.push({ ...page, id: page.id ?? tabId });
      } catch (error) {
        problem = error; missing.push(page);
        this.log(`A page of ${identity} didn't open again: ${error.message}`);
      }
    }
    if (!tabs.length) throw problem;
    if (ids.size) this.#ids.set(identity, ids); else this.#ids.delete(identity);
    return { tabs, missing };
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
  #closing(held, path) {
    const [, kind, id, group] = path.split('/').map(decodeURIComponent);
    const meant = (page) => kind === 'sessions' || (id === 'group' ? page.group === group : page.id === id);
    for (const page of [...held.tabs, ...held.missing]) if (meant(page)) held.closed.add(page.id);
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
    if (this.#windows.get(identity)?.moving) await this.#settled(identity);
    const held = this.#windows.get(identity);
    if (held?.state !== 'open') return;
    Object.assign(held, { state: 'done', last: Date.now() });
    if ([...this.#windows.values()].some(({ state }) => state === 'open' || state === 'opening')) return;
    const pid = await this.system.browserPid(this.window.pid);
    if (pid) await this.system.hide(pid);
  }

  /** Closes the role's window and hands the role back to the background browser, with its pages unless `pages` is false. */
  async close(identity, { pages = true } = {}) {
    await this.#settled(identity);
    const held = this.#windows.get(identity);
    if (!held) return;
    held.state = 'closing';
    held.moving = (async () => {
      await this.#drained(identity);
      // None there means that the person closed the window. Its pages are the agent's work too.
      const now = pages && this.window.running ? await this.#pages(this.window, identity, held.tabs).catch(() => []) : [];
      await this.#release(identity);
      const left = ({ id }) => !held.closed.has(id), back = [...held.missing.filter(left), ...(now.length ? now : held.tabs.filter(left))];
      if (pages && back.length) await this.#arrive(this.background, identity, back).catch(() => {}); // it says why itself
      else this.#ids.delete(identity);
    })().finally(() => this.#windows.delete(identity));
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
      const tabs = this.window.running ? await this.#pages(this.window, identity, held.tabs).catch(() => held.tabs) : [];
      if (held.moving) return;
      if (!tabs.length) return await this.close(identity);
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
