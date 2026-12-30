/**
 * OMA's own browser on this computer, for the desktop app:
 *
 *   const browser = createBrowser({ folder, serverFolder, browserFolder, accessFile, key, port });
 *   const { port } = await browser.start();       // CAMOFOX_URL=http://127.0.0.1:<port>, CAMOFOX_API_KEY=<key>
 *   await browser.openWindow(identity, { url });  // a normal window for one role; the person signs in there
 *   await browser.closeWindow(identity);          // saved, and back in the background
 *   browser.status();                             // { state, port, windows, error }
 *   await browser.stop();                         // saves every sign-in
 *
 * `start` only opens the address. The browser itself starts at the first request and stops when nobody uses it.
 */

import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createGate, listen } from './gate.mjs';
import { Front } from './front.mjs';
import { platform } from './platform/index.mjs';
import { completeBrowser } from './prepare.mjs';
import { CamofoxServer } from './server.mjs';

const IDLE_CHECK_MS = 15_000;
/** The app gives all of OMA 40 seconds to stop. The longest stop of one server (`LONGEST_STOP_MS`) fits in here. */
export const CLOSE_MS = 38_000;

/**
 * @param {object} options
 * @param {string} options.folder         its data: profiles (the sign-ins) and temporary files
 * @param {string} [options.logs]         where its logs go; the same folder by default
 * @param {string} options.serverFolder   the installed @askjo/camofox-browser, after scripts/prepare.mjs
 * @param {string} options.browserFolder  the unpacked Camoufox
 * @param {string} options.accessFile     the broker's camofox/access.json, the way to OMA's web proxy
 * @param {string} options.key            what agents send as CAMOFOX_API_KEY
 * @param {number} [options.port]         the address agents use; a free one by default
 * @param {string} [options.node]         Node 22.21 or later; OMA_DESKTOP_NODE or this process's by default
 * @param {Record<string, string>} [options.environment]  more for the browser's server
 * @param {{ tabMs?: number, sessionMs?: number, browserMs?: number, serverMs?: number, doneMs?: number }} [options.idle]
 * @param {(line: string) => void} [options.log]
 * @param {object} [options.system]       what differs between systems (`platform/index.mjs`)
 * @param {number} [options.closeMs]      the longest that `stop` takes
 */
export function createBrowser({ port = 0, node = process.env.OMA_DESKTOP_NODE ?? process.execPath, idle = {}, log = () => {}, system = platform(), closeMs = CLOSE_MS, ...options }) {
  /** What `open` has made, once it is there: `opened` is the promise of it, one for everybody, and `closing` that of the last stop. */
  let running, opened, closing = Promise.resolve();

  function start() {
    if (!opened) {
      const mine = opened = closing.catch(() => {}).then(open);
      mine.then((made) => { if (opened === mine) running = made; }, () => { if (opened === mine) opened = undefined; });
    }
    return opened.then(({ port: address }) => ({ port: address }));
  }

  /** Also ends a start under way, or waits for the stop before. */
  function stop() {
    if (opened) closing = opened.then(close, () => {});
    opened = running = undefined;
    return closing;
  }

  async function open() {
    // The profile's rules need the real paths: /tmp is a link on a Mac.
    const real = (path) => realpathSync(path), program = real(node), beside = dirname(program), browserFolder = real(options.browserFolder);
    mkdirSync(options.folder, { recursive: true, mode: 0o700 });
    let complete;
    const gate = createGate(options.accessFile), made = { ...options, folder: real(options.folder), serverFolder: real(options.serverFolder), browserFolder,
      node: program, reads: [beside, join(dirname(beside), 'lib')], idle, log, system, gate: await listen(gate),
      // Without the ad blocker the browser still works, and the next start tries again.
      prepare: () => complete ??= completeBrowser(browserFolder).catch((error) => { complete = undefined; log(`No ad blocker this time: ${error.message}`); }) };
    const background = new CamofoxServer({ ...made, window: false }), window = new CamofoxServer({ ...made, window: true });
    const front = new Front({ key: options.key, background, window, system, doneMs: idle.doneMs, log });
    const serverMs = idle.serverMs ?? 600_000;
    // Somebody was using it, so it comes back at once. Otherwise the next request starts it.
    background.onCrash = () => { if (running && front.inUse(serverMs)) background.ensure().catch((error) => log(error.message)); };
    const timer = setInterval(() => front.rest(serverMs).catch((error) => log(error.message)), Math.min(IDLE_CHECK_MS, serverMs));
    timer.unref();
    try {
      return { gate, front, background, window, timer, port: await listen(front.server, port) };
    } catch (error) { // the port is taken
      clearInterval(timer); gate.close();
      throw error;
    }
  }

  async function close({ gate, front, background, window, timer }) {
    clearInterval(timer);
    for (const server of [background, window]) server.retire(); // first, so that no request starts one behind our back
    // All at the same time, so that one that hangs takes no time from the other's sign-ins. A role is only ever in one of
    // them, and from `front.stop()` on none opens anywhere, also not one on its way.
    const ends = [front, background, window].map((one) => one.stop().catch((error) => log(`A browser didn't stop cleanly: ${error.message}`)));
    let limit;
    const late = new Promise((resolve) => { limit = setTimeout(resolve, closeMs, true); });
    if (await Promise.race([late, Promise.all(ends).then(() => false)])) log("The browsers didn't all stop in time.");
    clearTimeout(limit);
    gate.close();
  }

  function status() {
    if (!running) return { state: 'stopped', windows: [] };
    const { front, background, window, port: address } = running, error = background.error ?? window.error;
    return { state: !background.gone || !window.gone ? 'running' : error ? 'failed' : 'idle', port: address,
      windows: front.windows(), ...(error ? { error } : {}) };
  }

  const started = () => running?.front ?? (() => { throw new Error("OMA's browser isn't started."); })();
  return { start, stop, status,
    /** @param {string} identity a role's browser identity, `oma-<campaign>__<role>` */
    openWindow: async (identity, { url } = {}) => started().open(identity, url),
    closeWindow: async (identity) => started().close(identity) };
}
