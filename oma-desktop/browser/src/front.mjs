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

const MAX_BODY = 64 * 1024 ** 2, WATCH_MS = 2000, DRAIN_MS = 5000, MAX_TABS = 5;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
const json = (response, status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
const idle = { ok: true, engine: 'camoufox', browserConnected: false, browserRunning: false, activeTabs: 0, activeSessions: 0 };

export class Front {
  /** identity -> { state, moving?, tabs: [{ id, url, group }], last } while it isn't in the background server */
  #windows = new Map();
  /** identity -> Map(the id agents know -> the id the server uses now) */
  #ids = new Map();
  /** identity -> requests under way */
  #busy = new Map();
  #errors = new Map();
  #timer;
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
      const mine = { state: 'opening', tabs: [], last: Date.now() };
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
    let tabs = [];
    try {
      tabs = await this.#leave(this.background, identity);
      await this.window.ensure();
      mine.tabs = await this.#arrive(this.window, identity, tabs.length ? tabs : [{ url: url ?? 'about:blank', group: 'oma' }]);
      Object.assign(mine, { state: 'open', moving: undefined });
    } catch (error) {
      // Back to where it was: the window's session must be gone before the background server may have the role again.
      if (this.window.running) await this.#ask(this.window, 'DELETE', `/sessions/${encodeURIComponent(identity)}`).catch(() => this.window.stop());
      if (tabs.length) await this.#arrive(this.background, identity, tabs).catch(() => {});
      this.#windows.delete(identity);
      await this.#lastWindow();
      throw error;
    }
  }

  /** Closes the role's session, which saves its sign-ins, and returns its pages with what was typed in them. */
  async #leave(server, identity, seen = []) {
    if (!server.running) return seen;
    for (const end = Date.now() + DRAIN_MS; this.#busy.has(identity) && Date.now() < end;) await pause(50);
    const user = encodeURIComponent(identity);
    const { tabs: open } = await this.#ask(server, 'GET', `/tabs?userId=${user}`), tabs = [];
    for (const { tabId, url, listItemId } of open.slice(-MAX_TABS)) {
      const { result } = await this.#ask(server, 'POST', `/tabs/${tabId}/evaluate`, { userId: identity, expression: readFields, timeoutMs: 3000 }).catch(() => ({}));
      tabs.push({ id: this.#known(identity, tabId), url, group: listItemId, fields: result ? JSON.parse(result) : [] });
    }
    await this.#ask(server, 'DELETE', `/sessions/${user}`);
    return tabs.length ? tabs : seen;
  }

  async #arrive(server, identity, tabs) {
    await server.ensure();
    const ids = new Map(), arrived = [];
    for (const { id, url, group, fields = [] } of tabs) {
      const web = /^https?:/.test(url) ? { url } : {};
      const { tabId } = await this.#ask(server, 'POST', '/tabs', { userId: identity, sessionKey: group, ...web });
      if (id && id !== tabId) ids.set(id, tabId);
      if (fields.length) await this.#ask(server, 'POST', `/tabs/${tabId}/evaluate`, { userId: identity, expression: writeFields(fields) }).catch(() => {});
      arrived.push({ id: id ?? tabId, url, group });
    }
    if (ids.size) this.#ids.set(identity, ids); else this.#ids.delete(identity);
    return arrived;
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
    await this.#settled(identity);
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
      const tabs = await this.#leave(this.window, identity, held.tabs).catch(async (error) => {
        this.log(`The window didn't close cleanly: ${error.message}`);
        await this.window.stop(); // never leave a session behind that could still write the profile
        return held.tabs;
      });
      if (pages && tabs.length) await this.#arrive(this.background, identity, tabs).catch((error) => this.log(`A page didn't open again: ${error.message}`));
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
      const user = encodeURIComponent(identity);
      const { tabs } = this.window.running ? await this.#ask(this.window, 'GET', `/tabs?userId=${user}`).catch(() => ({ tabs: held.tabs })) : { tabs: [] };
      if (held.moving) return;
      if (!tabs.length) return await this.close(identity);
      if (tabs[0].tabId) held.tabs = tabs.slice(-MAX_TABS).map(({ tabId, url, listItemId }) => ({ id: this.#known(identity, tabId), url, group: listItemId }));
    } finally {
      held.checking = false;
    }
  }

  async stop() {
    this.server.close();
    await Promise.all([...this.#windows.keys()].map((identity) => this.close(identity, { pages: false }).catch(() => {})));
    clearInterval(this.#timer);
    this.server.closeAllConnections();
  }
}
