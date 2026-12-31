/**
 * For the checks: what OMA's services were really started with, and whether the agents' browser works. It only looks, and only
 * at what descends from a program we started.
 */
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

const NEEDED = ['OMA_DESKTOP', 'OMA_DESKTOP_STATE_DIR'];
/** The guard against double posts depends on both settings (CONTRACT: posts part), so a service without them is an error. */
export const SERVICES = { gateway: /\bgateway\b.*\brun\b/, broker: /oma_broker/ };

const ps = args => execFileSync('/bin/ps', ['-ww', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').filter(line => line.trim());

function descendants(root) {
  const children = new Map();
  for (const line of ps(['-axo', 'pid=,ppid='])) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const found = [], next = [root];
  while (next.length) for (const pid of children.get(next.pop()) ?? []) { found.push(pid); next.push(pid); }
  return found;
}

/** The faults in what the services of `root` got; an empty list when all is well. `stateDir` is the folder they must name. */
export function faults(processes, stateDir) {
  const wanted = { OMA_DESKTOP: '1', OMA_DESKTOP_STATE_DIR: stateDir };
  return Object.entries(SERVICES).flatMap(([name, is]) => {
    const mine = processes.filter(({ command }) => is.test(command));
    if (!mine.length) return [`the ${name} doesn't run`];
    // ` NAME=value ` with the next name or the end after it: a folder may have spaces in its name.
    return mine.flatMap(({ environment }) => NEEDED.filter(key => !` ${environment} `.includes(` ${key}=${wanted[key]} `)).map(key => `the ${name} has no ${key}=${wanted[key]}`));
  });
}

export function servicesOf(root) {
  const pids = descendants(root);
  if (!pids.length) return [];
  const list = (...more) => new Map(ps([...more, '-o', 'pid=,command=', '-p', pids.join(',')]).map(line => /^\s*(\d+) (.*)$/.exec(line)).filter(Boolean).map(([, pid, text]) => [pid, text]));
  const commands = list(), all = list('-E');
  return [...commands].map(([pid, command]) => ({ pid: Number(pid), command, environment: (all.get(pid) ?? '').slice(command.length) }));
}

/** A check that fails, however it ends, says where its files are: they can be gigabytes. */
export const sayWhatIsLeft = folder => process.once('exit', code => { if (code && existsSync(folder)) process.stdout.write(`Left for a look: ${folder}\n`); });

/** Does it, and throws when it wanted to download something, also when it went on without. */
export async function withoutDownloads(action) {
  const real = globalThis.fetch, asked = [];
  globalThis.fetch = async address => { asked.push(address); throw new Error('There are no downloads now.'); };
  try { await action(); } finally { globalThis.fetch = real; }
  if (asked.length) throw new Error(`It wanted to download ${asked.join(', ')}`);
}

/**
 * Waits until no program names `folder` any more, in its command or its settings: OMA has stopped, so nothing of it may run on.
 * It only looks. Returns what ran on for a while, and throws when something stays.
 */
export async function untilGone(folder, seconds = 30) {
  const start = Date.now(), look = () => ps(['-E', '-axo', 'pid=,command=']).filter(line => line.includes(folder)), first = look();
  for (let left = first; left.length; left = look()) {
    if (Date.now() - start > seconds * 1000) throw new Error(`Still running ${seconds} s after OMA stopped:\n${left.map(line => line.trim().slice(0, 300)).join('\n')}`);
    await wait(250);
  }
  return first.length ? `${first.length} of its programs ran on for ${((Date.now() - start) / 1000).toFixed(1)} s` : 'nothing of it ran on';
}

/** Opens a page in the agents' browser as an agent does, and returns its title. */
export async function openPage(port, key, url = 'https://example.com/') {
  const ask = async (path, body) => (await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', signal: AbortSignal.timeout(90_000),
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'oma-check__browser', ...body }) })).json();
  const tab = await ask('/tabs', { sessionKey: 'check', url });
  if (!tab.tabId) throw new Error(`The browser opened nothing: ${JSON.stringify(tab)}`);
  const title = await ask(`/tabs/${tab.tabId}/evaluate`, { expression: 'document.title' });
  if (!title.result) throw new Error(`The page has no title: ${JSON.stringify(title)}`);
  return title.result;
}

/** Ends our own child by closing its input, and through its handle when it is still there after `ms`. */
export async function endChild(child, ms = 45_000) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return; // never started, ended, or ended by a signal
  const ended = once(child, 'exit'), late = setTimeout(() => child.kill('SIGKILL'), ms);
  child.stdin.on('error', () => {}).end(); // it may end at this very moment
  await ended;
  clearTimeout(late);
}
