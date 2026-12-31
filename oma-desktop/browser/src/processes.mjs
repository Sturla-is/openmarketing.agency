/**
 * Ending a browser that outlives its server. This is the only place that signals a process by its number.
 *
 * A signal goes only to a process that is proven to be ours at that moment: while our server ran, we noted the processes
 * it had started, each with its number and its start time, and right before the signal the same number still has the
 * same start time. Whatever is unclear keeps running: an empty list, a strange line, a list without the way from us up
 * to the system. Never by name, never by path: people have browsers of their own, even the same one.
 *
 * "It is gone" needs a proof too, and an unclear list is none. So there are two questions, and an unclear list says no to
 * both: may this process get a signal (`stillRunning`), and is nothing left (`nothingLeft`).
 */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server and its browser have a few dozen processes. More than this means that the proof is wrong. */
export const MOST = 100;
/** How long `endLeft` waits in each of its three rounds. */
export const PATIENCE_MS = 3000;

/** The lines of `ps -axo pid=,ppid=,lstart=,comm=`. Nothing at all when one of them isn't as expected. */
export function parse(text) {
  const list = [], seen = new Set();
  for (const line of String(text).split('\n').filter((item) => item.trim())) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})(?:\s+([^]*?))?\s*$/.exec(line);
    if (!match || seen.has(match[1])) return [];
    seen.add(match[1]);
    list.push({ pid: Number(match[1]), parent: Number(match[2]), started: match[3].replace(/\s+/g, ' '), program: match[4] ?? '' });
  }
  return list;
}

/** `self` and everything it runs under, or undefined when the list doesn't show the whole way up. */
function lineage(list, self) {
  const parents = new Map(list.map(({ pid, parent }) => [pid, parent])), line = new Set();
  for (let pid = self; pid > 1; pid = parents.get(pid)) {
    if (line.has(pid) || !parents.has(pid)) return undefined;
    line.add(pid);
  }
  return line.size ? line : undefined;
}

/** What our own running `child` has started, and what that has started, without the child itself: we have its handle. */
export function familyOf(child, list, self = process.pid) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null || !lineage(list, self)) return [];
  if (list.find(({ pid }) => pid === child.pid)?.parent !== self) return [];
  const family = [];
  for (let parents = new Set([child.pid]); parents.size;) {
    const next = list.filter(({ pid, parent }) => parents.has(parent) && pid !== child.pid && !family.some((item) => item.pid === pid));
    family.push(...next);
    parents = new Set(next.map(({ pid }) => pid));
  }
  return family;
}

/** The noted processes that still run: the same number with the same start time, and nothing we run under. */
export function stillRunning(noted, list, self = process.pid) {
  const line = lineage(list, self);
  if (!line || noted.length > MOST) return [];
  return noted.filter(({ pid, started }) => Number.isInteger(pid) && pid > 1 && !line.has(pid) && typeof started === 'string' && started
    && list.some((now) => now.pid === pid && now.started === started));
}

/** Whether the list shows us and what we run under. Only such a list can prove that something isn't there. */
export const clear = (list, self = process.pid) => Boolean(lineage(list, self));

/**
 * A clear list in which none of the noted processes runs, and no browser of ours (`program`) that has lost its server: the
 * notes can be old, or missing when the list was unclear then. Such a browser only counts here. It never gets a signal.
 */
export function nothingLeft(noted, list, { program, self } = {}) {
  return clear(list, self) && !list.some((now) => program && now.program === program && now.parent === 1
    || noted.some(({ pid, started }) => now.pid === pid && now.started === started));
}

/** The system's list, or an empty one when it fails or isn't there after `ms`. */
export async function listed(processes, ms) {
  if (ms <= 0) return [];
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, []); });
  try { return await Promise.race([processes(), late]); } catch { return []; } finally { clearTimeout(timer); }
}

const toSystem = (pid, name) => process.kill(pid, name);

/** Signals the noted processes that still run, each after one more look. Returns how many got it. */
export async function signal(noted, name, { processes, send = toSystem, self = process.pid, log = () => {} }) {
  let count = 0;
  for (const one of noted) {
    if (!stillRunning([one], await processes(), self).length) continue;
    try { send(one.pid, name); count++; } catch (error) { if (error.code !== 'ESRCH') log(`Process ${one.pid} was left alone: ${error.code}`); }
  }
  return count;
}

/**
 * Waits for the noted processes to end by themselves, then asks them to, then ends them. True as soon as it is certain that
 * nothing is left. False when it isn't after three times `patience`, because something still runs or no list was clear.
 * Then nobody may go on as if it were gone: who needs that asks again.
 */
export async function endLeft(noted, { patience = PATIENCE_MS, program, processes, log = () => {}, ...how }) {
  const many = noted.length > MOST;
  if (many) log(`${noted.length} processes were left alone: so many can't be the browser's.`);
  for (const name of [undefined, 'SIGTERM', 'SIGKILL']) {
    const end = Date.now() + patience, list = () => listed(processes, end - Date.now());
    if (name && !many && await signal(noted, name, { ...how, processes: list, log })) log(`A part of the browser was still there (${name}).`);
    for (; Date.now() < end; await pause(Math.min(200, patience))) if (nothingLeft(noted, await list(), { program, self: how.self })) return true;
  }
  log("It isn't certain that the browser has ended.");
  return false;
}
