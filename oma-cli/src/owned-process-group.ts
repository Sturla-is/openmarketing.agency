import type { ChildProcess } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { onWindows } from './file-access';
import { Bell, Job } from './windows';

/** Windows has no process groups. There each part has a job, which also holds everything that the part starts. */
const jobs = new WeakMap<ChildProcess, { job: Job; stop: Bell }>();

/**
 * Starts a part in a group of its own. Windows has no signal that a program can hear, so there a part gets two other ones. Its input
 * ends, which the parts on Node notice. And it gets the name of an event, for the agent's parts, one of which has its key as its input.
 */
export function startInGroup(start: (env: Record<string, string>) => ChildProcess): ChildProcess {
  if (!onWindows) return start({});
  const stop = new Bell();
  let child: ChildProcess;
  try { child = start({ OMA_STOP_EVENT: stop.name }); } catch (error) { stop.close(); throw error; }
  if (!child.pid) { stop.close(); return child; } // Its `error` event says why.
  const job = Job.make();
  try { job.add(child.pid); } catch (error) {
    job.close();
    stop.close();
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); throw error; }
    return child; // It has ended already, and that is for its `exit` to say.
  }
  jobs.set(child, { job, stop });
  return child;
}

/** Only SIGKILL ends the whole job at once. Every other signal asks the part to stop. */
function signalJob(child: ChildProcess, signal: NodeJS.Signals | 0) {
  const own = jobs.get(child);
  if (!own?.job.running()) return false;
  if (signal === 'SIGKILL') own.job.end();
  else if (signal) { own.stop.ring(); child.stdin?.end(); }
  return true;
}

export function signalOwnedGroup(child: ChildProcess, signal: NodeJS.Signals | 0) {
  if (!child.pid) return false;
  if (onWindows) return signalJob(child, signal);
  try { return process.kill(-child.pid, signal); }
  catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ESRCH') return false;
    if (code === 'EPERM' && signal === 0 && process.platform === 'darwin') {
      return child.exitCode === null && child.signalCode === null;
    }
    throw error;
  }
}

function linuxGroupRunning(group: number) {
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const [state, , pgid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ', 3);
      if (Number(pgid) === group && state !== 'Z' && state !== 'X') return true;
    } catch (error) {
      if (!['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')) return true;
    }
  }
  return false;
}

/** What a part leaves behind on Windows has no way to hear that it should stop, so it gets this long to end with the part. */
const leftoversMs = 2_000;

/** kill(0) also sees zombies; an exited descendant cannot do any more work. */
export async function waitForOwnedGroup(child: ChildProcess) {
  let ended: number | undefined;
  while (signalOwnedGroup(child, 0)) {
    if (onWindows && (child.exitCode !== null || child.signalCode !== null)) {
      if (performance.now() - (ended ??= performance.now()) > leftoversMs) signalOwnedGroup(child, 'SIGKILL');
    }
    if (process.platform === 'linux' && child.pid && (child.exitCode !== null || child.signalCode !== null)) {
      if (!linuxGroupRunning(child.pid)) return;
    }
    await Bun.sleep(100);
  }
  const own = jobs.get(child);
  own?.job.close();
  own?.stop.close();
  jobs.delete(child);
}
