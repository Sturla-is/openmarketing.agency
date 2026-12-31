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

/** `started` is the system's own text, in UTC and the same at every look, so a number that another program got since is noticed. */
export type Running = { pid: number; parent: number; group: number; user: number; started: string; command: string };
/** That text has no zone in it. Read as local time it would be hours off in a program with a zone of its own, and in the hour that comes twice. */
export const startOf = ({ started }: Pick<Running, 'started'>) => Date.parse(`${started} UTC`);
/** Which processes count: `run` keeps it to one start of the helper, its agents' commands too; without it, every one of this folder. */
export type Scope = { dir: string; run?: string };
/** Ours by its mark or its program's folder, or as part of a command that an agent started. */
type Proof = 'named' | 'command';

/** The app that this is a program of. Not for the tools that an app brings for others: with Xcode, macOS's own git is one. */
const appOf = (command: string) => /^(\/(?:(?!\.app\/| \/)[^=])*\.app)\/(?!Contents\/(?:Developer|Resources)\/)/.exec(command)?.[1];

/**
 * A second look at the proof by mark and folder. When it seems wrong, nothing gets a signal. Returns why, or undefined.
 *
 * The number of matches alone can't tell. A full OMA has about 205, from counts on a Mac: 8 parts, 10 of the browser, and 17 for each of
 * 11 sessions that renders a video. But a proof that matched everything would find fewer there: macOS shows the environment of only 85 of
 * the account's 388 processes. Those are the person's own programs, though, and OMA leaves none of another app behind. Only an agent's
 * command may run one, and commands have a proof of their own (`commandGroups`).
 */
function whyWrong(found: Map<Running, Proof>, account: Running[]): string | undefined {
  const other = [...found].map(([{ command }, proof]) => proof === 'named' ? appOf(command) : undefined)
    .find(app => app && /^(?:\/System|\/Users\/[^/]+)?\/Applications\//.test(app));
  if (other) return `${other} is one of them`;
  if (found.size > 60 && found.size > account.length * 2 / 3) return `the whole account has only ${account.length}`;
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
 * first process of the group is there, began in the very second that the note says, and isn't somebody's app. With `run`, the note must also have the mark of that run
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
    const first = byId.get(pid as number), after = first ? Date.parse(startedAt) - startOf(first) : NaN;
    // Both are the system's own time of the start; this list has it without the parts of a second. The sandbox writes that time and not
    // the moment of its note (`desktop/records.py`), so there is nothing to allow for, and a wider margin would weaken the proof.
    return first && first.group === pid && after >= 0 && after < 1_000 && !appOf(first.command) ? [first.group] : [];
  }));
}

/**
 * OMA's own processes in a list of all. Each belongs to this user and either has the exact mark of this folder in its
 * environment, runs a program from this folder's copy of the agent, the Console or a browser, or belongs to a command that an agent started.
 */
export const ownProcesses = (all: Running[], scope: Scope, self?: number) => [...prove(all, scope, self).keys()];

function prove(all: Running[], { dir, run }: Scope, self = process.pid): Map<Running, Proof> {
  const line = isOwnFolder(dir) ? lineage(all, self) : undefined;
  if (!line) return new Map();
  const at = layout(dir), user = all.find(({ pid }) => pid === self)!.user, groups = commandGroups(all, { dir, run });
  const marked = (command: string) => command.split(' ').some(word => run ? word === processMark(dir, run) : word.startsWith(processMark(dir, '')));
  // A program's path comes first in its command. Anywhere else it is only a file that some other program has open.
  const programs = run ? [] : [join(at.oma, 'agent-runtime'), at.consoleReleases, join(at.oma, 'chromium'), join(at.camofox, 'browser')].map(folder => folder + sep);
  return new Map(all.filter(process => process.pid > 1 && process.user === user && !line.has(process.pid)).flatMap((process): [Running, Proof][] =>
    marked(process.command) || programs.some(program => process.command.startsWith(program)) ? [[process, 'named']]
      : groups.has(process.group) ? [[process, 'command']] : []));
}

export type System = {
  /** Every process, or only these. Empty when the system gives no answer. */
  list(pids?: number[]): Promise<Running[]>;
  /** Throws when the system doesn't allow it. A process that is gone is no error. */
  send(pid: number, name: NodeJS.Signals): void;
};

export const thisComputer: System = {
  list: pids => new Promise(resolve => {
    const which = pids ? ['-p', pids.join(',')] : ['-ax'];
    try {
      execFile('/bin/ps', [...which, '-ww', '-E', '-o', fields], { maxBuffer: 64 * 1024 * 1024, env: { LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } },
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
  if (process.platform !== 'darwin') return 0; // Windows: a job ends every process with the helper (helper/windows.ts).
  /** What we may not send a signal to isn't ours after all. So nobody waits for it, and it gets no other one. */
  const refused = new Set<string>(), refuses = ({ pid, started }: Running) => refused.has(`${pid} ${started}`);
  async function look() {
    const all = await system.list(), user = all.find(({ pid }) => pid === self)?.user;
    const found = new Map([...prove(all, scope, self)].filter(([process]) => !refuses(process)));
    return { found, account: all.filter(process => process.user === user) };
  }
  /**
   * Looks at each process once more right before each signal: the same one as before, and not a number with a special meaning. One look is
   * for a few of them, so that no signal is more than some milliseconds behind it, however many there are.
   */
  async function signal(processes: Running[], ...names: NodeJS.Signals[]) {
    const real = processes.filter(({ pid }) => Number.isInteger(pid) && pid > 1 && pid !== self);
    for (let from = 0; from < real.length; from += 20) {
      const some = real.slice(from, from + 20);
      for (const name of names) {
        const now = await system.list(some.map(({ pid }) => pid));
        for (const process of some) {
          const { pid, started, command } = process, [one, ...more] = now.filter(process => process.pid === pid);
          if (refuses(process) || !one || more.length || one.started !== started || one.command !== command) continue;
          // One that fails must not keep the others from theirs, or OMA from its start.
          try { system.send(pid, name); } catch (error) {
            refused.add(`${pid} ${started}`);
            log(`Left process ${pid} alone, as it can't get a signal: ${(error as NodeJS.ErrnoException).code}.`);
          }
        }
      }
    }
  }
  async function stop(found: Running[]) {
    await signal(found, 'SIGCONT', 'SIGTERM'); // A paused render can't hear the second one without the first.
    const same = (a: Running) => found.some(b => a.pid === b.pid && a.started === b.started);
    for (let left = found, begin = Date.now(), ended = false; left.length && Date.now() - begin < patience + 5_000;) {
      await wait(Math.min(150, patience));
      left = [...(await look()).found.keys()].filter(same);
      if (ended || Date.now() - begin <= patience) continue;
      ended = true;
      await signal(left, 'SIGKILL');
    }
  }
  // A part that is just being started is the system's own shell for a moment, and nothing proves then that it is ours. So after
  // the first ones there is another look.
  let count = 0;
  for (let round = 0; round < 3; round++) {
    const { found, account } = await look();
    if (!found.size) break;
    const wrong = whyWrong(found, account);
    if (wrong) {
      log(`Left ${found.size} processes alone, as they can't all be OMA's own: ${wrong}.`);
      break;
    }
    await stop([...found.keys()]);
    count += [...found.keys()].filter(process => !refuses(process)).length;
    await wait(again);
  }
  return count;
}
