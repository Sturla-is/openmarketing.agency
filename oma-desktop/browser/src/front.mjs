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
 * it stays in the role's one list (`role-pages.mjs`), and opens again when somebody asks for it. Only `#look` compares that
 * list with a server, only `#arrive` opens its pages, and only `#move` moves a role, which always ends, whatever fails in it.
 *
 *   GET  /oma/window?userId=…              {"state": "closed|opening|open|done|closing", "error"?}
 *   GET  /oma/window                       {"windows": [{"identity", "state"}]}
 *   POST /oma/window {userId, open: true, url?}   opens the window, or brings it to the front
 *   POST /oma/window {userId, open: false}        the person is done: the window goes away, the page stays for the agent
 *   POST /oma/window {userId, close: true}        closes the window for good
 *
 * A POST answers at once with the state; opening and closing take some seconds.
 */

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { readFields, writeFields } from './pages.mjs';
import { RolePages } from './role-pages.mjs';

const MAX_BODY = 64 * 1024 ** 2, WATCH_MS = 2000, ASK_MS = 60_000, LOOK_MS = 10_000, LOOKS = 5, DRAIN_MS = 5000, RETRY_MS = 1000, FORM_TRIES = 10, FORM_WAIT_MS = 300, PAGE_TRIES = 3;
const BUSY = "The agent is still busy in its page.", STOPPED = "OMA's browser was stopped.";
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
const tabsOf = (identity) => `/tabs?userId=${encodeURIComponent(identity)}`, sessionOf = (identity) => `/sessions/${encodeURIComponent(identity)}`;
const json = (response, status, body) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
/** The list in the words of a page, which may say anything. */
const fieldsIn = (text) => { try { const found = JSON.parse(text); return Array.isArray(found) ? found : undefined; } catch { return undefined; } };
const idle = { ok: true, engine: 'camoufox', browserConnected: false, browserRunning: false, activeTabs: 0, activeSessions: 0 };

export class Front {
  /** identity -> { state, moving?, showing?, checking?, last, entered?, out? } while it isn't in the background server */
  #windows = new Map();
  /** identity -> its RolePages */
  #pages = new Map();
  /** identity -> requests under way */
  #busy = new Map();
  /** identity -> { message, until }: why its window didn't open */
  #errors = new Map();
  /** Our own requests to a server, which the end of the app cuts off. */
  #asks = new Set();
  #timer; #ending = false;
  lastUse = 0;

  /** @param {{ key: string, background: object, window: object, system: object, doneMs?: number, busyMs?: number, releaseMs?: number, failedMs?: number, log?: Function }} options */
  constructor({ key, background, window, system, doneMs = 600_000, busyMs = 60_000, releaseMs = 20_000, failedMs = 60_000, log = () => {} }) {
    Object.assign(this, { key: Buffer.from(key), background, window, system, doneMs, busyMs, releaseMs, failedMs, log });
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
    const opens = request.method === 'POST' && ['/tabs', '/tabs/open'].includes(url.pathname);
    for (let again = false; ; again = true) {
      while (this.#windows.get(identity)?.moving) await this.#settled(identity);
      if (this.#ending) throw new Error(STOPPED);
      const held = this.#windows.get(identity), server = held ? this.window : this.background, pages = this.#of(identity);
      if (held) held.last = Date.now();
      let open;
      const answered = await this.#during(identity, async () => {
        if (request.method === 'GET' && url.pathname === '/tabs' && (held || pages.away.length || !server.running)) {
          return json(response, 200, { running: true, tabs: await this.#list(identity, held) });
        }
        if (held && !server.running) return void (open = []); // the person quit the browser, or it crashed
        const meant = request.method === 'DELETE' && this.#meant(url.pathname);
        if (meant) {
          await Promise.allSettled(pages.all.filter(meant).map(({ opening }) => opening));
          const away = url.pathname.startsWith('/tabs/') ? pages.all.filter(meant) : [];
          if (away.length && away.every(({ now }) => !now)) { // no server has them, so there is nothing to ask
            pages.drop(away);
            return json(response, 200, { ok: true });
          }
        }
        await server.ensure();
        if (!meant) await this.#arrive(identity, server, asked).catch((error) => { if (pages.all.some(asked)) throw error; });
        const closes = meant && pages.all.filter(meant), known = held && pages.all.some(asked);
        const sent = fields ? Buffer.from(pages.rename(body.toString())) : body, to = pages.rename(path);
        if (closes) pages.closing(closes);
        const said = await this.#pass(server, request, response, to, sent);
        if (!said) return true;
        // The person may have closed the window of this page a moment ago. Then it opens again, once.
        if (known && !closes && !again && [404, 410].includes(said.status) && /"Tab not found"|"browser_restarted"/.test(said.text)) {
          open = await this.#look(identity, server).catch(() => undefined);
          if (open && !open.some(({ tabId }) => asked({ id: tabId }))) return false;
        }
        // The person may also have closed a page a moment before the agent does.
        const gone = closes?.length && [404, 410].includes(said.status);
        if (closes) { if (gone || said.status < 400) pages.drop(closes); else pages.closing(closes, false); }
        if (gone) return json(response, 200, { ok: true });
        // In the background its server knows best: the list hears of the page when the role moves.
        if (said.status < 400 && opens && held) this.#new(pages, said.text, fields ?? {});
        response.writeHead(said.status, said.headers).end(pages.rename(said.text, true));
        return true;
      });
      if (answered) return;
      if (!open.length) await this.close(identity);
    }
  }

  #new(pages, text, { url, sessionKey, listItemId }) {
    let id;
    try { id = JSON.parse(text).tabId; } catch { /* no tab, then */ }
    if (typeof id === 'string') pages.add({ id, now: id, url, group: sessionKey || listItemId || 'default' });
  }

  #of(identity) {
    if (!this.#pages.has(identity)) this.#pages.set(identity, new RolePages());
    return this.#pages.get(identity);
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

  /** Passes a request on. Answers with Camofox's words when they are JSON. Anything else has gone to the agent then. */
  #pass(server, request, response, path, body) {
    return new Promise((resolve, reject) => {
      if (response.destroyed) return resolve(); // the agent didn't wait until its role had moved
      if (!server.port) throw new Error(STOPPED);
      const { host: _host, connection: _connection, 'content-length': _length, 'transfer-encoding': _encoding, ...headers } = request.headers;
      const there = httpRequest({ host: '127.0.0.1', port: server.port, method: request.method, path,
        headers: { ...headers, ...(body.length ? { 'Content-Length': body.length } : {}) } }, (answer) => {
        const { connection: _c, 'transfer-encoding': _t, 'content-length': length, ...kept } = answer.headers;
        answer.on('error', reject);
        if (!/json/.test(answer.headers['content-type'] ?? '')) {
          if (response.destroyed) return void answer.resume().on('end', resolve);
          response.writeHead(answer.statusCode, { ...kept, ...(length ? { 'content-length': length } : {}) });
          answer.pipe(response);
          return response.on('close', () => resolve());
        }
        const parts = [];
        answer.on('data', (part) => parts.push(part));
        answer.on('end', () => resolve({ status: answer.statusCode, headers: kept, text: Buffer.concat(parts).toString() }));
      });
      // Camofox goes on when the agent has given up. Where it may open a session, the role is busy until that is there.
      const opens = request.method === 'POST' && /^\/(tabs(\/open|\/[^/]+\/navigate)?|sessions\/.+)$/.test(path.split('?')[0]);
      response.on('close', () => { if (!response.writableFinished && !opens) there.destroy(); });
      there.on('error', reject);
      there.end(body);
    });
  }

  /** Somebody asked for something lately, or a role is on its way between the servers. */
  inUse(ms) {
    return Date.now() - this.lastUse < ms || this.#busy.size > 0 || [...this.#windows.values()].some(({ moving }) => moving);
  }

  /** Stops the background server when nobody uses it. */
  async rest(ms) {
    if (!this.background.running || this.inUse(ms)) return;
    const health = await this.background.health();
    if (!health || health.activeSessions || this.inUse(ms)) return;
    // Camofox has closed every page that nobody used for so long. Those that are open nowhere are no different.
    for (const identity of this.#pages.keys()) if (!this.#windows.has(identity)) this.#pages.delete(identity);
    await this.background.stop();
  }

  async #settled(identity) {
    for (let held; (held = this.#windows.get(identity))?.moving;) await held.moving.catch(() => {});
  }

  /** Camofox itself, for our own steps. No answer after `ms` is an error. */
  async #ask(server, method, path, body, ms = ASK_MS) {
    if (this.#ending || !server.port) throw new Error(STOPPED);
    const cut = new AbortController(), late = setTimeout(() => cut.abort(new Error('The browser did not answer.')), ms);
    this.#asks.add(cut);
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}${path}`, { method, signal: cut.signal,
        headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(answer.error ?? `The browser answered ${response.status}.`);
      return answer;
    } finally {
      clearTimeout(late);
      this.#asks.delete(cut);
    }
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

  /** With why the window didn't open, for `failedMs`: that belongs to this try, not to a card that comes later. Several ask, so it doesn't end with the first. */
  state(identity) {
    const state = this.#windows.get(identity)?.state ?? 'closed', error = this.#errors.get(identity);
    return { state, ...(error && Date.now() < error.until ? { error: error.message } : {}) };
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
    if (this.#ending) throw new Error(STOPPED);
    const mine = { state: 'opening', last: Date.now() };
    this.#windows.set(identity, mine);
    this.#errors.delete(identity);
    try {
      await this.#move(identity, mine, () => this.#show(identity, mine, url));
    } catch (error) {
      this.#errors.set(identity, { message: error.message, until: Date.now() + this.failedMs });
      await this.#lastWindow();
      throw error;
    }
    this.#watch();
    await this.#front();
  }

  /**
   * Moves a role. Others wait for `moving`, so it always ends: each step in it has a limit. The role is the background's
   * afterwards when `work` says that it is `out` of the window server. Else it stays the window's, also while it is `closing`
   * because nobody can tell yet whether that server's browser is gone. Then the next request for it, or `#check`, tries again.
   */
  #move(identity, held, work) {
    held.moving = work().finally(() => {
      held.moving = undefined;
      if (held.out) this.#windows.delete(identity);
    });
    return held.moving;
  }

  /** The role still has this window, and isn't on its way. */
  #still(identity, held) {
    return this.#windows.get(identity) === held && !held.moving;
  }

  /** Shows a window that is there already. False when it isn't any more. When it fails, the role is whose it was before. */
  async #again(identity, held) {
    const { state } = held;
    held.state = 'open'; // said at once, because the person looks at the button
    this.#errors.delete(identity);
    try {
      const open = await this.#look(identity, this.window);
      if (!this.#still(identity, held)) return false;
      if (!open.length) { await this.close(identity); return false; } // the person closed it a moment ago
      await this.#during(identity, () => this.#arrive(identity, this.window)).catch(() => {}); // the others are there
      if (held.state === 'open') await this.#front(); // not when the person has said Done meanwhile
      return true;
    } catch (error) {
      if (held.state === 'open') held.state = state;
      throw error; // no word on the card: the window is still there
    }
  }

  /** Somebody has a window on the screen, or waits for one. */
  #anyOpen() {
    return [...this.#windows.values()].some(({ state }) => state === 'open' || state === 'opening');
  }

  async #front() {
    const pid = await this.system.browserPid(this.window.pid);
    if (pid && this.#anyOpen()) await this.system.bringToFront(pid);
  }

  async #show(identity, held, url) {
    const pages = this.#of(identity);
    let made;
    try {
      if (!await this.#drained(identity, this.busyMs)) throw new Error(BUSY); // better no window than a page cut off
      await this.background.over();
      await this.#look(identity, this.background, { mover: true });
      await this.#read(identity, this.background);
      await this.#leave(identity, this.background);
      pages.left();
      if (!pages.all.length) made = pages.add({ id: randomUUID(), url, group: 'oma' });
      await this.#arrive(identity, this.window);
      held.state = 'open';
    } catch (error) {
      // Back to where it was: the window's session must be gone before the background server may have the role again.
      held.state = 'closing';
      if (made) pages.drop([made]);
      if (held.entered) await this.#leave(identity, this.window);
      held.out = true;
      await this.#back(identity);
      throw error;
    }
  }

  /** The role's pages in the background, after a window that didn't open. It may still have them, when it didn't let go of them. */
  async #back(identity) {
    try {
      const open = await this.#look(identity, this.background, { mover: true, keeps: () => true });
      if (!open.length) await this.#arrive(identity, this.background);
    } catch (error) {
      this.log(`The pages of ${identity} wait: ${error.message}`);
    }
  }

  /** Waits for the role's requests under way, not for long when the app ends. False when there still is one. */
  async #drained(identity, ms) {
    for (const began = Date.now(); this.#busy.has(identity) && Date.now() - began < (this.#ending ? Math.min(ms, DRAIN_MS) : ms);) await pause(50);
    return !this.#busy.has(identity);
  }

  /**
   * Compares the role's list with what `server` has open, and answers with that. What is gone there: in the background Camofox
   * has closed it, as on a server. In the window the person has, and then the agent's pages stay in the list. So do all of
   * them when none is left. A page that a site had opened is gone when others are still there: it closed itself.
   */
  async #look(identity, server, { mover = false, keeps } = {}) {
    const held = this.#windows.get(identity), pages = this.#of(identity), ours = server === this.background;
    for (let time = 1; ; time++) {
      const { turn } = pages, { tabs } = server.running ? await this.#ask(server, 'GET', tabsOf(identity), undefined, LOOK_MS) : { tabs: [] };
      // While a role is on its way, only the one who moves it says where its pages are. And one whose pages never stay
      // the same is looked at again later.
      if (this.#windows.get(identity) !== held || held?.moving && !mover || pages.turn !== turn && time >= LOOKS) return pages.named(tabs);
      if (pages.turn === turn) return pages.seen(tabs, { ours, keeps: keeps ?? ((page) => !ours && (page.ours || !tabs.length)) });
    }
  }

  /** The role's list of tabs. The pages that aren't open right now are in it, and looking opens none of them. */
  async #list(identity, held) {
    const open = await this.#look(identity, held ? this.window : this.background);
    // The person has just closed the window: all pages go back.
    if (held && !open.length && this.#still(identity, held)) this.close(identity).catch((error) => this.log(`The window of ${identity}: ${error.message}`));
    return [...this.#of(identity).all.filter(({ id }) => !open.some(({ tabId }) => tabId === id))
      .map(({ id, url, group }) => ({ targetId: id, tabId: id, url, title: '', listItemId: group })), ...open];
  }

  /** Remembers what is typed in the role's pages. One that doesn't answer, or says something odd, keeps what it said before. */
  async #read(identity, server) {
    for (const page of this.#of(identity).all) {
      const { now } = page;
      if (!now) continue;
      const { result } = await this.#ask(server, 'POST', `/tabs/${now}/evaluate`, { userId: identity, expression: readFields, timeoutMs: 3000 }, LOOK_MS).catch(() => ({}));
      if (page.now === now) page.fields = fieldsIn(result) ?? page.fields;
    }
  }

  /**
   * Opens the role's pages that are open nowhere in `server`: all, or those `asked` for. Each opens once, for everybody who
   * asks meanwhile. One that doesn't open, because its site is down for example, holds up no other. It fails when none opens.
   */
  async #arrive(identity, server, asked = () => true) {
    const pages = this.#of(identity), wanted = pages.all.filter((page) => (!page.now || page.opening) && asked(page));
    if (!wanted.length) return;
    if (this.#ending) throw new Error(STOPPED);
    await server.ensure();
    let some = false, problem;
    for (const page of wanted) {
      if (!pages.all.includes(page)) continue; // the agent has closed it meanwhile
      try {
        if (page.opening || !page.now) await (page.opening ??= this.#open(identity, server, page).finally(() => { page.opening = undefined; }));
        some = true;
      } catch (error) {
        problem = error;
      }
    }
    if (problem && !some) throw problem;
  }

  async #open(identity, server, page) {
    const pages = this.#of(identity), { url, group, fields } = page, held = this.#windows.get(identity);
    if (held && server === this.window) held.entered = true; // from now on the role may have a session there
    let tabId;
    try {
      ({ tabId } = await this.#ask(server, 'POST', '/tabs', { userId: identity, sessionKey: group, ...(/^https?:/.test(url) ? { url } : {}) }));
      if (!tabId) throw new Error('The browser opened no page.');
    } catch (error) {
      this.log(`A page of ${identity} didn't open again: ${error.message}`);
      // The page isn't to blame when the browser itself has ended.
      if (server.running && !this.#ending && ++page.tries >= PAGE_TRIES) pages.drop([page]);
      throw error;
    }
    pages.opened(page, tabId);
    await this.#type(server, identity, tabId, fields);
  }

  /** Types into the page what was in its form. Many pages draw their form a moment after they have opened. */
  async #type(server, identity, tabId, fields) {
    for (let time = 0; fields.length && time < FORM_TRIES && !this.#ending; time++) {
      if (time) await pause(FORM_WAIT_MS);
      const { result } = await this.#ask(server, 'POST', `/tabs/${tabId}/evaluate`, { userId: identity, expression: writeFields(fields, time > 0) }, LOOK_MS).catch(() => ({}));
      fields = fieldsIn(result) ?? fields;
    }
  }

  /**
   * Ends the role's session in `server`, which saves its sign-ins. This is the one way out of a server, in both directions,
   * because two servers must never write one profile. It is over when the server says so, or when the server doesn't run:
   * one that starts right now has no session of this role yet, and of one that ended nothing may run any more (`over`).
   * When that isn't certain it fails, and the role may not open anywhere else.
   *
   * A session that doesn't close stays in the background, because everybody's agents work there. A window server ends for
   * it: at once when nobody else has a window, else after `releaseMs`. That saves everybody's sign-ins, and all pages go back.
   */
  async #leave(identity, server) {
    for (const end = Date.now() + this.releaseMs; server.running;) {
      if (this.#ending && server === this.window) { await server.stop(); break; } // the app ends, and so does every window
      try {
        return void await this.#ask(server, 'DELETE', sessionOf(identity), undefined, server === this.window ? this.releaseMs : ASK_MS);
      } catch (error) {
        if (!server.running) break; // it has ended meanwhile
        if (server === this.background) throw error;
        this.log(`The window of ${identity} didn't close yet: ${error.message}`);
        const others = [...this.#windows].some(([other, { state }]) => other !== identity && state !== 'closing');
        if (!others || Date.now() >= end) await server.stop(); else await pause(RETRY_MS);
      }
    }
    await server.over();
  }

  /** Which pages the agent closes with this path: one, a group of them, or its whole session. */
  #meant(path) {
    const [, kind, id, group] = path.split('/').map(decodeURIComponent);
    return (page) => kind === 'sessions' ? group === undefined : kind === 'tabs' && (id === 'group' ? page.group === group : page.id === id);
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
    const pid = await this.system.browserPid(this.window.pid);
    if (pid && !this.#anyOpen()) await this.system.hide(pid);
  }

  /** Closes the role's window and hands the role back to the background browser, with its pages unless `pages` is false. */
  async close(identity, { pages = true } = {}) {
    while (this.#windows.get(identity)?.moving) await this.#settled(identity);
    const held = this.#windows.get(identity);
    if (!held) return;
    const { state } = held;
    held.state = 'closing';
    this.#errors.delete(identity);
    await this.#move(identity, held, async () => {
      if (!await this.#drained(identity, pages ? this.busyMs : DRAIN_MS) && pages) {
        held.state = state; // a tab that opens there after the end of the session would belong to two browsers
        throw new Error(BUSY);
      }
      // When it doesn't answer, the pages are what they were at the last look.
      if (pages) await this.#look(identity, this.window, { mover: true }).then(() => this.#read(identity, this.window)).catch(() => {});
      await this.#leave(identity, this.window);
      held.out = true;
      this.#of(identity).left();
      if (pages) await this.#arrive(identity, this.background).catch((error) => this.log(`The pages of ${identity} wait: ${error.message}`));
    });
    await this.#lastWindow();
  }

  async #lastWindow() {
    if (this.#windows.size) return this.#watch();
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
      const open = await this.#look(identity, this.window).catch(() => undefined); // no answer says nothing about the pages
      if (!open || !this.#still(identity, held)) return;
      if (!open.length) return await this.close(identity);
      await this.#read(identity, this.window);
    } finally {
      held.checking = false;
    }
  }

  /** The app ends. Nobody waits for a page any more, and each role's sign-ins are saved. */
  async stop() {
    this.#ending = true;
    for (const cut of this.#asks) cut.abort(new Error(STOPPED));
    this.server.close();
    await Promise.all([...this.#windows.keys()].map((identity) => this.close(identity, { pages: false }).catch(() => {})));
    clearInterval(this.#timer);
    this.server.closeAllConnections();
  }
}
