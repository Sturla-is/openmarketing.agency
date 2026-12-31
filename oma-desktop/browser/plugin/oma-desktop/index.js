/**
 * Runs inside Camofox's server on a desktop computer (installed by scripts/prepare.mjs).
 *
 * - Gives the browser its web settings. Camofox's own PROXY_* settings would do more than set a proxy: it then guesses
 *   a time zone, language and place, and grants every page the location permission.
 * - Lets a page be resized: see `trueInnerSize`.
 * - Ends the server when the app that started it is gone or closes its input: the same clean stop on every system.
 * - In a window, keeps the sign-ins on disk as they change: a person may quit the browser instead of closing the window,
 *   and Camofox saves only when it closes a session itself.
 */

import { readFile } from 'node:fs/promises';

/** `gate` is the local port that leads to OMA's web proxy, the only address the browser can reach. */
export const webSettings = (gate) => ({
  'network.proxy.type': 1,
  'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': gate,
  'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': gate,
  // Also for localhost: a page has no business with this computer's own ports.
  'network.proxy.no_proxies_on': '', 'network.proxy.allow_hijacking_localhost': true,
  'network.proxy.failover_direct': false,
  // This Firefox can't open a wss:// address through a proxy over HTTP/2.
  'network.http.http2.websockets': false,
  // The server version lets WebRTC name its addresses, because Docker's closed network keeps it in. Here the addresses
  // would be this computer's, so WebRTC may only use a relay through the proxy.
  'media.peerconnection.ice.proxy_only': true,
  'media.peerconnection.ice.proxy_only_if_behind_proxy': true,
  // Cmd+Q in the sign-in window would end every open window.
  'browser.quitShortcut.disabled': true,
});

/**
 * Camofox makes up the size of a page's window and tells every page that size for good. The browser says "resized" only
 * when the page has the new size, so on a Mac no such request ever got an answer. Without the made-up inner size a page
 * says its true one, which still fits the made-up outer size. The rest of the made-up computer stays.
 */
export function trueInnerSize(env) {
  const names = Object.keys(env).filter((name) => /^CAMOU_CONFIG_\d+$/.test(name)).sort((a, b) => a.split('_')[2] - b.split('_')[2]);
  if (!names.length) return env;
  const { 'window.innerWidth': _width, 'window.innerHeight': _height, ...config } = JSON.parse(names.map((name) => env[name]).join(''));
  const kept = { ...env }, text = JSON.stringify(config), size = env[names[0]].length; // shorter than before: the parts are enough
  names.forEach((name, i) => {
    delete kept[name];
    if (i * size < text.length) kept[name] = text.slice(i * size, (i + 1) * size);
  });
  return kept;
}

const SAVE_EVERY_MS = 2000, READ_MS = 1000;

/** The storage of the pages open now, over what was saved before, without opening a page to read it. */
async function storage(context, saved) {
  const origins = new Map((saved?.origins ?? []).map((item) => [item.origin, item]));
  for (const page of context.pages()) {
    const found = await Promise.race([page.evaluate(() => ({ origin: location.origin,
      localStorage: Object.entries(localStorage).map(([name, value]) => ({ name, value })) })).catch(() => null),
    new Promise((resolve) => { setTimeout(resolve, READ_MS); })]); // a page that hangs holds up no other
    // Also an empty one, when there was something before: the person has signed out there.
    if (found && (found.localStorage.length || origins.has(found.origin))) origins.set(found.origin, { ...origins.get(found.origin), ...found });
  }
  return { cookies: await context.cookies(), origins: [...origins.values()] };
}

export async function register(_app, { events, log }) {
  const gate = Number(process.env.OMA_GATE_PORT);
  if (!Number.isInteger(gate) || gate < 1) throw new Error('OMA_GATE_PORT is missing.');
  events.on('browser:launching', ({ options }) => {
    options.firefoxUserPrefs = { ...options.firefoxUserPrefs, ...webSettings(gate) };
    options.env = trueInnerSize(options.env ?? {});
  });

  process.stdin.resume();
  process.stdin.on('error', () => {});
  process.stdin.once('close', () => process.emit('SIGTERM'));

  if (process.env.CAMOFOX_INTERACTIVE !== 'desktop') return;
  const open = new Map(), beginnings = new Map();
  // Camofox puts what was saved before into these options, for the new session. An export takes the place of all of it.
  events.on('session:creating', ({ userId, contextOptions }) => { beginnings.set(userId, contextOptions); });
  events.on('session:created', async ({ userId, context }) => {
    const session = { last: '', state: undefined, busy: true };
    session.timer = setInterval(async () => {
      if (session.busy) return;
      session.busy = true;
      try {
        const state = await storage(context, session.state), now = JSON.stringify(state);
        if (now !== session.last && open.get(userId) === session) {
          Object.assign(session, { last: now, state });
          await (session.saves = events.emitAsync('session:storage:export', { userId, storageState: state }));
        }
      } catch (error) {
        log('debug', 'oma-desktop: could not save the window yet', { error: error.message });
      } finally {
        session.busy = false;
      }
    }, SAVE_EVERY_MS);
    open.set(userId, session);
    const { storageState } = beginnings.get(userId) ?? {};
    beginnings.delete(userId);
    try {
      session.state = typeof storageState === 'string' ? JSON.parse(await readFile(storageState, 'utf8')) : storageState;
      session.busy = false;
    } catch (error) { // then only Camofox saves, when it closes the session: better than half of it now
      log('warn', 'oma-desktop: the window is not saved while it is open', { error: error.message });
    }
  });
  // Camofox saves the session itself now, and that must be the last word. It waits for whoever hears of these events, and
  // it puts saves in a line. So no more look counts from here on, and a save that has begun is in that line before it.
  const last = (userId) => {
    const session = open.get(userId);
    clearInterval(session?.timer);
    open.delete(userId);
    return session?.saves?.catch(() => {});
  };
  for (const name of ['session:destroying', 'session:destroyed']) events.on(name, ({ userId }) => last(userId));
  events.on('server:shutdown', () => Promise.all([...open.keys()].map(last)));
}
