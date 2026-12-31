/** One Camofox server as a background process: started when needed, watched, started again after a crash. */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream, renameSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { listen } from './gate.mjs';
import { clear, endLeft, familyOf, listed, PATIENCE_MS, stillRunning } from './processes.mjs';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());
const START_MS = 45_000, STOP_MS = 25_000, WATCH_MS = 15_000, NOTE_MS = 1000, LIST_MS = 3000;
/** The longest that one server takes to stop: a last look at its processes, its own time to save, and the three rounds of `endLeft`. */
export const LONGEST_STOP_MS = LIST_MS + STOP_MS + 3 * PATIENCE_MS;
// More than this many crashes in a minute: wait for the next request, and at least this long.
const CRASHES = 3, CRASH_WINDOW_MS = 60_000, REST_MS = 30_000;
const GIB = 1024 ** 3;
const STOPPED = "OMA's browser was stopped.", UNCERTAIN = "OMA's old browser hasn't surely ended yet. Try again in a moment.";

/** The browser's memory limit, at which Camofox starts it again and every tab closes. Small Macs give it less. */
export const memoryMb = (bytes = totalmem()) => bytes >= 15 * GIB ? 3072 : 2048;

async function freePort() {
  const probe = createServer(), port = await listen(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

export class CamofoxServer {
  #child; #up = false; #ending; #stopping = false; #retired = false; #crashes = []; #watch; #misses = 0;
  /** The start under way: `ready` resolves when it answers, and `cut` ends it. */
  #starting;
  /** What the server has started: the browser and its parts, which could outlive it. */
  #family = [];
  /** Those of a server that has ended, until it is certain that nothing of it runs any more. */
  #left; #clearing;
  #log;
  port; error; onCrash = () => {};

  /** @param {{ window: boolean, folder: string, logs?: string, serverFolder: string, browserFolder: string, node: string, key: string, gate: number, system: object, reads?: string[], idle?: object, environment?: object, log?: Function, prepare?: Function, spawn?: Function, stopMs?: number, patience?: number }} options */
  constructor(options) {
    this.options = options;
  }

  get name() { return this.options.window ? 'window' : 'background'; }
  get running() { return Boolean(this.#child && this.port && !this.#starting && !this.#stopping); }
  /** Nothing of it is there: not one that starts, not one that still saves and ends, and surely nothing that it left. */
  get gone() { return !this.#child && !this.#starting && !this.#ending && !this.#left; }
  get pid() { return this.#child?.pid; }
  /**
   * For whoever takes over from a server that has ended or is told to end, by a stop, a crash or a start that failed; also
   * for the next start of this one. Resolves when nothing of it runs any more, so that nothing can write a profile. Fails
   * when that isn't certain in time, for example because the system doesn't tell what runs. Then nobody may go on. Who
   * asks after that has the system asked anew.
   */
  over() { return this.#ending ?? this.#clear(); }

  /** Starts the server unless it runs, when nothing of the one before runs any more. Resolves when it answers. A `stop` after this ends it. */
  ensure() {
    if (this.running) return Promise.resolve();
    if (this.#retired) return Promise.reject(new Error(STOPPED));
    const before = this.#starting;
    if (before && !before.cut.signal.aborted) return before.ready;
    const mine = this.#starting = { cut: new AbortController() };
    mine.ready = Promise.resolve(before?.ready.catch(() => {})).then(() => this.#start(mine.cut.signal))
      .then(() => { this.error = undefined; }, (error) => { if (error.message !== STOPPED) this.error = error.message; throw error; })
      .finally(() => { if (this.#starting === mine) this.#starting = undefined; });
    return mine.ready;
  }

  async #start(signal, tries = 2) {
    const stopped = new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error(STOPPED)), { once: true }); });
    stopped.catch(() => {});
    const goesOn = () => { if (signal.aborted) throw new Error(STOPPED); };
    /** Waits for one step, but not when somebody stops the server meanwhile. */
    const step = async (work) => { await Promise.race([stopped, work]); goesOn(); };
    goesOn();
    await step(this.over());
    const recent = this.#crashes.filter((at) => Date.now() - at < CRASH_WINDOW_MS);
    if (recent.length > CRASHES && Date.now() - recent.at(-1) < REST_MS) throw new Error("OMA's browser stopped several times. It tries again in a moment.");
    const { folder, serverFolder, browserFolder, node, key, gate, system, window, reads = [], idle = {}, environment = {}, logs = folder, prepare, spawn: start = spawn } = this.options;
    const home = join(folder, 'home'), temporary = join(folder, `tmp-${this.name}`), profiles = join(folder, 'profiles');
    for (const path of [home, temporary, profiles, logs]) await step(mkdir(path, { recursive: true, mode: 0o700 }));
    await step(prepare?.());
    const port = await freePort(), web = `http://127.0.0.1:${gate}`;
    goesOn(); // from here to `#child` nobody can come between, and then a stop ends that
    this.#stopping = false;
    const launch = system.closed({ command: node, args: ['--max-old-space-size=1024', join(serverFolder, 'server.js')], window,
      listen: port, gate, writes: [home, temporary, profiles], reads: [serverFolder, ...modulesAround(serverFolder), browserFolder, ...reads] });
    // Its own process group, so that whoever stops ours with one signal for the group leaves the order to us.
    const child = start(launch.command, launch.args, { cwd: serverFolder, windowsHide: true, detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'], env: {
      // Nothing of the app's own environment: it can hold keys.
      PATH: process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, USERPROFILE: home,
      TMPDIR: temporary, TEMP: temporary, TMP: temporary, LANG: process.env.LANG ?? 'en_US.UTF-8', NODE_ENV: 'production',
      CAMOFOX_BIND_HOST: '127.0.0.1', CAMOFOX_PORT: String(port), CAMOFOX_API_KEY: key, CAMOFOX_ACCESS_KEY: key,
      CAMOFOX_PROFILE_DIR: profiles, CAMOFOX_INTERACTIVE: window ? 'desktop' : 'off', CAMOFOX_CRASH_REPORT_ENABLED: 'false',
      CAMOUFOX_INSTALL_DIR: browserFolder, CAMOUFOX_EXECUTABLE_PATH: system.executable(browserFolder), OMA_GATE_PORT: String(gate),
      // For the server beside the browser, when it asks the web for something itself.
      HTTP_PROXY: web, HTTPS_PROXY: web, NO_PROXY: 'localhost,127.0.0.1', NODE_USE_ENV_PROXY: '1',
      // A tab that waits for a person sits idle: keep it 30 minutes, the session an hour, as on a server.
      TAB_INACTIVITY_MS: String(idle.tabMs ?? 1_800_000), SESSION_TIMEOUT_MS: String(idle.sessionMs ?? 3_600_000),
      BROWSER_IDLE_TIMEOUT_MS: String(idle.browserMs ?? 300_000), BROWSER_RSS_RESTART_THRESHOLD_MB: String(memoryMb()),
      ...launch.environment, ...environment } });
    if (!child.pid) throw (await once(child, 'error'))[0];
    this.#child = child; this.port = port; this.#family = []; this.#up = false;
    this.#log = join(logs, `camofox-${this.name}`);
    const file = createWriteStream(`${this.#log}.log`, { flags: 'w', mode: 0o600 }), says = [child.stdout, child.stderr];
    for (const from of says) from.on('error', () => {}).pipe(file, { end: false });
    // A full disk, for example. Somebody must go on reading, or the server waits for that.
    file.on('error', (error) => { this.options.log?.(`No log of the ${this.name} browser: ${error.message}`); for (const from of says) from.resume(); });
    child.stdin.on('error', () => {});
    child.once('error', (error) => { this.error = error.message; });
    child.once('close', () => file.end());
    // A failed start has no `exit`, and `close` waits for whoever still holds the output.
    const ended = new Promise((resolve) => {
      for (const event of ['exit', 'close']) child.once(event, (code, signal) => { this.#ended(child, code ?? signal); resolve(); });
    });
    let noted = Date.now();
    for (const end = Date.now() + START_MS; Date.now() < end; await step(pause(150))) {
      if (this.#child !== child) {
        // Another program can take the port before the server does. Then it ends at once, and the next port is free.
        if (tries > 1) return this.#start(signal, tries - 1);
        throw new Error("OMA's browser could not start.");
      }
      if (Date.now() - noted > NOTE_MS) { noted = Date.now(); void this.#note(); } // it may end with its browser half started
      // Until its first browser is up, Camofox answers some requests with "retry shortly".
      const health = await Promise.race([this.health(), ended]); // another program at this port may never answer
      goesOn();
      if (health?.ok && health.browserRunning && this.#child === child) { this.#up = true; return step(this.#look(child)); }
    }
    await this.stop();
    throw new Error("OMA's browser did not start in time.");
  }

  /** Camofox's own report, or undefined when it doesn't answer. It says `ok` too while its browser is closed as idle. */
  async health() {
    try {
      return await (await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(5000) })).json();
    } catch {
      return undefined;
    }
  }

  // A server that hangs is worse than one that stopped: nobody starts it again.
  async #look(child) {
    clearInterval(this.#watch); this.#misses = 0;
    await this.#note();
    if (this.#child !== child) return; // it has ended meanwhile
    this.#watch = setInterval(async () => {
      await this.#note();
      this.#misses = await this.health() ? 0 : this.#misses + 1;
      if (this.#misses >= 3 && this.#child === child && !this.#stopping) child.kill('SIGKILL');
    }, WATCH_MS);
    this.#watch.unref();
  }

  /** Remembers which processes the server has now, and those of before that still run. */
  async #note() {
    const child = this.#child, list = await listed(this.options.system.processes, LIST_MS), now = familyOf(child, list);
    if (!clear(list) || child !== this.#child) return; // an unclear list says nothing about those of before
    this.#family = [...now, ...stillRunning(this.#family, list).filter((old) => !now.some(({ pid }) => pid === old.pid))];
  }

  #ended(child, how) {
    if (this.#child !== child) return;
    clearInterval(this.#watch);
    this.#child = this.port = undefined;
    // The browser goes when its server is gone. One that hangs would keep running, with the person's sign-ins open.
    this.#left = this.#family;
    this.#endsWith(this.#clear());
    if (this.#stopping || !this.#up) return; // told to end, or it never ran: another program had its port, for example
    this.#crashes = [...this.#crashes.slice(-CRASHES), Date.now()];
    this.options.log?.(`The ${this.name} browser stopped by itself (${how}).`);
    // The next start empties the log, and this one may say why. Only that of the last crash is kept.
    try { renameSync(`${this.#log}.log`, `${this.#log}.old.log`); } catch { /* there was none */ }
    this.onCrash();
  }

  /** Ends what the last server has left. One at a time. When it isn't certain that all is gone, `#left` stays for the next try. */
  #clear() {
    if (!this.#left) return Promise.resolve();
    const { system, browserFolder, patience, log } = this.options;
    return this.#clearing ??= endLeft(this.#left, { processes: system.processes, program: system.executable(browserFolder), patience, log })
      .then((over) => { if (!over) throw new Error(UNCERTAIN); this.#left = undefined; }).finally(() => { this.#clearing = undefined; });
  }

  /** For the end of the app: nothing starts any more, also what somebody still waits for. What runs goes on until `stop`. */
  retire() {
    this.#retired = true;
    if (this.#starting) this.stop();
  }

  /** Lets Camofox save every sign-in and end. Closing its input asks for that on every system. A start under way ends too. */
  stop() {
    this.#starting?.cut.abort();
    return this.#ending ?? this.#endsWith(this.#stop());
  }

  /** Keeps the one promise for `over`. A stop under way waits for what its server leaves behind by itself. */
  #endsWith(work) {
    const mine = this.#ending ??= work.finally(() => { this.#ending = undefined; });
    for (const one of [work, mine]) one.catch(() => {}); // nobody may be there to hear it, and `over` asks anew
    return mine;
  }

  async #stop() {
    const child = this.#child;
    if (!child) return this.#clear();
    this.#stopping = true;
    await this.#note();
    if (this.#child !== child) return this.#clear();
    const ended = new Promise((resolve) => { for (const event of ['exit', 'close']) child.once(event, resolve); });
    child.stdin.end();
    if (process.platform !== 'win32') child.kill('SIGTERM');
    if (!await Promise.race([ended.then(() => true), pause(this.options.stopMs ?? STOP_MS)])) {
      child.kill('SIGKILL');
      await ended;
    }
    await this.#clear();
  }
}

// npm puts the packages it needs beside it, in the same folder of modules. In the app it is a folder of its own.
const modulesAround = (folder) => [dirname(folder), dirname(dirname(folder))].filter((path) => basename(path) === 'node_modules');
