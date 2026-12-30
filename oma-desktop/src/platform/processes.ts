/**
 * Stopping what OMA started and left behind, also when it no longer hangs under OMA. Used by the app and its helper.
 *
 * The rule: a signal goes only to a process that is proven to be ours at that moment. Whatever is unclear keeps running:
 * a missing file, an error, an empty or strange answer from the system all mean "not ours".
 */
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, normalize, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { readJson } from '../shared/files';
import { layout, markName, processMark } from '../shared/layout';

/** `started` is the system's own text, the same at every look, so a number that another program got since is noticed. */
export type Running = { pid: number; parent: number; group: number; user: number; started: string; command: string };
/** Which processes count: `run` keeps it to one start of the helper, its agents' commands too; without it, every one of this folder. */
export type Scope = { dir: string; run?: string };

/** The app that a program belongs to, when it is in an Applications folder. */
const appOf = (command = '') => /^(?:\/System|\/Users\/[^/]+)?\/Applications\/.*?\.app(?=\/)/.exec(command)?.[0];

/**
 * A second look at the proof itself. When it seems wrong, nothing gets a signal. Returns why, or undefined.
 *
 * The number of matches alone can't tell. A full OMA has about 205, from counts on a Mac: 8 parts, 10 of the browser, and 17 for each of
 * 11 sessions that renders a video. But a proof that matched everything would find fewer there: macOS shows the environment of only 85 of
 * the account's 388 processes. Those are the person's own programs, though, and OMA leaves none of another app behind.
 */
function whyWrong(found: Running[], account: Running[], self: number): string | undefined {
  const own = appOf(account.find(({ pid }) => pid === self)?.command);
  const other = found.map(({ command }) => appOf(command)).find(app => app && app !== own && !/\/OMA[^/]*$/.test(app));
  if (other) return `${other} is one of them`;
  if (found.length > 60 && found.length > account.length * 2 / 3) return `the whole account has only ${account.length}`;
}

/** A folder that can't be a real OMA folder proves nothing. */
export const isOwnFolder = (dir: string) => isAbsolute(dir) && normalize(dir) === dir && !dir.endsWith(sep)
  && dir.split(sep).filter(Boolean).length >= 3 && dir !== homedir();

const fields = 'pid=,ppid=,pgid=,uid=,lstart=,command=';
/** The lines of `ps -ww -E -o <fields>`: each command with its environment behind it. */
export function parseProcesses(text: string): Running[] {
  return text.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]{8}\s+\d{4})\s+(.*)$/.exec(line);
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), user: Number(match[4]),
      started: match[5].replace(/\s+/g, ' '), command: match[6] }] : [];
  });
}

/** The process and everything it runs under. Undefined when the list can't be whole, because the way up doesn't end at the system. */
function lineage(all: Running[], self: number): Set<number> | undefined {
  const byId = new Map(all.map(process => [process.pid, process])), line = new Set<number>();
  for (let pid = self; pid > 1; pid = byId.get(pid)!.parent) {
    if (line.has(pid) || !byId.has(pid)) return undefined;
    line.add(pid);
  }
  return line;
}

/**
 * Process groups of agents' commands, from the sandbox's own notes: their environment is cleaned, so it has no mark. A note can be
 * older than the last restart of the computer, and its number may belong to another program now. So it counts only when the
 * first process of the group is there and began when the note says. With `run`, the note must also have the mark of that run
 * (`"run"`, what OMA_DESKTOP_RUN has). One without it waits for the app's next start, which looks at every run.
 */
function commandGroups(all: Running[], { dir, run }: Scope): Set<number> {
  const folder = layout(dir).commands;
  let names: string[];
  try { names = readdirSync(folder); } catch { return new Set(); }
  const byId = new Map(all.map(process => [process.pid, process]));
  return new Set(names.filter(name => name.endsWith('.json')).flatMap(name => {
    const { pid, pgid, startedAt, run: mark } = readJson<{ pid?: unknown; pgid?: unknown; startedAt?: unknown; run?: unknown }>(join(folder, name), {});
    if (run && `${markName}=${mark}` !== processMark(dir, run)) return [];
    if (!Number.isInteger(pid) || pid !== pgid || typeof startedAt !== 'string') return [];
    const first = byId.get(pid as number), late = first ? Date.parse(startedAt) - Date.parse(first.started) : NaN;
    // The system's time has whole seconds.
    return first && first.group === pid && late > -1_500 && late < 2_500 ? [first.group] : [];
  }));
}

/**
 * OMA's own processes in a list of all. Each belongs to this user and either has the exact mark of this folder in its
 * environment, runs a program from this folder's copy of the agent, the Console or a browser, or belongs to a command that an agent started.
 */
export function ownProcesses(all: Running[], { dir, run }: Scope, self = process.pid): Running[] {
  const line = isOwnFolder(dir) ? lineage(all, self) : undefined;
  if (!line) return [];
  const at = layout(dir), user = all.find(({ pid }) => pid === self)!.user, groups = commandGroups(all, { dir, run });
  const marked = (command: string) => command.split(' ').some(word => run ? word === processMark(dir, run) : word.startsWith(processMark(dir, '')));
  // A program's path comes first in its command. Anywhere else it is only a file that some other program has open.
  const programs = run ? [] : [join(at.oma, 'agent-runtime'), at.consoleReleases, join(at.oma, 'chromium'), join(at.camofox, 'browser')].map(folder => folder + sep);
  return all.filter(process => process.pid > 1 && process.user === user && !line.has(process.pid)
    && (marked(process.command) || programs.some(program => process.command.startsWith(program)) || groups.has(process.group)));
}

export type System = {
  /** Every process, or only this one. Empty when the system gives no answer. */
  list(pid?: number): Promise<Running[]>;
  send(pid: number, name: NodeJS.Signals): void;
};

export const thisComputer: System = {
  list: pid => new Promise(resolve => {
    const which = pid === undefined ? ['-ax'] : ['-p', String(pid)];
    try {
      execFile('/bin/ps', [...which, '-ww', '-E', '-o', fields], { maxBuffer: 64 * 1024 * 1024, env: { LANG: 'C', LC_ALL: 'C' } },
        (error, text) => resolve(error ? [] : parseProcesses(text)));
    } catch { resolve([]); } // the system may refuse to start it at all
  }),
  send(pid, name) {
    try { process.kill(pid, name); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  },
};

/** Asks what is left to stop, and ends it when it doesn't in time. Returns how many there were. */
export async function stopLeftovers(scope: Scope, log: (text: string) => void,
  { system = thisComputer, patience = 8_000, again = 700, self = process.pid } = {}): Promise<number> {
  if (process.platform !== 'darwin') return 0; // Windows: a job object ends every process with the app (WINDOWS.md).
  async function look() {
    const all = await system.list(), user = all.find(({ pid }) => pid === self)?.user;
    return { found: ownProcesses(all, scope, self), account: all.filter(process => process.user === user) };
  }
  /** Looks at the process once more right before the signal: the same one as before, and not a number with a special meaning. */
  async function signal({ pid, started, command }: Running, name: NodeJS.Signals) {
    if (!Number.isInteger(pid) || pid <= 1 || pid === self) return;
    const [now, ...more] = await system.list(pid);
    if (!now || more.length || now.pid !== pid || now.started !== started || now.command !== command) return;
    system.send(pid, name);
  }
  async function stop(found: Running[]) {
    for (const process of found) {
      await signal(process, 'SIGCONT'); // A paused render can't hear the next signal.
      await signal(process, 'SIGTERM');
    }
    const same = (a: Running) => found.some(b => a.pid === b.pid && a.started === b.started);
    for (let left = found, begin = Date.now(), ended = false; left.length && Date.now() - begin < patience + 5_000;) {
      await wait(Math.min(150, patience));
      left = (await look()).found.filter(same);
      if (ended || Date.now() - begin <= patience) continue;
      ended = true;
      for (const process of left) await signal(process, 'SIGKILL');
    }
  }
  // A part that is just being started is the system's own shell for a moment, and nothing proves then that it is ours. So after
  // the first ones there is another look.
  let count = 0;
  for (let round = 0; round < 3; round++) {
    const { found, account } = await look();
    if (!found.length) break;
    const wrong = whyWrong(found, account, self);
    if (wrong) {
      log(`Left ${found.length} processes alone, as they can't all be OMA's own: ${wrong}.`);
      break;
    }
    count += found.length;
    await stop(found);
    await wait(again);
  }
  return count;
}
