import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test as everywhere } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { ownerBootstrap } from '../src/main/owner';
import { isOwnFolder, ownProcesses, parseProcesses, startOf, stopLeftovers, thisComputer, type Running, type System } from '../src/platform/processes';
import { consoleCommand } from '../src/shared/console-env';
import { layout, markName, processMark } from '../src/shared/layout';

/** `ps` and signals. On Windows a job object does all of this (helper/windows.ts). */
const test = globalThis.process.platform === 'win32' ? everywhere.skip : everywhere;
import type { StartRequest } from '../src/shared/protocol';

const time = 'Wed Dec 30 15:37:50 2026', self = 500, user = 501;
let dir: string, notes: string[];
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-processes-'))); notes = []; mkdirSync(layout(dir).commands, { recursive: true }); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const process = (pid: number, command: string, more: Partial<Running> = {}): Running =>
  ({ pid, parent: 1, group: pid, user, started: time, command, ...more });
/** The app itself and what it runs under. */
const family = () => [process(400, `/bin/zsh ${processMark(dir, 'a')}`), process(self, `/Applications/OMA.app/Contents/MacOS/OMA ${processMark(dir, 'a')}`, { parent: 400 })];
const note = (name: string, value: object) => writeFileSync(join(layout(dir).commands, `${name}.json`), JSON.stringify(value));

/** `ms` after `time`, as the sandbox writes it into a note: the system's own start of the command. */
const at = (ms: number) => new Date(Date.parse(`${time} UTC`) + ms).toISOString();

/** A computer where a process ends at the first signal it doesn't ignore. */
function computer(all: Running[], { ignores = new Set<number>(), refuses = new Set<number>(), late = [] as Running[], look = (_: number, found: Running[]) => found } = {}) {
  const sent: [number, string][] = [], looks: number[] = [];
  const system: System = {
    list: async pids => {
      looks.push(pids?.length ?? 0);
      return pids ? pids.flatMap(pid => look(pid, all.filter(process => process.pid === pid))) : [...all];
    },
    send(pid, name) {
      if (refuses.has(pid)) throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
      sent.push([pid, name]);
      if (name === 'SIGKILL' || (name === 'SIGTERM' && !ignores.has(pid))) all = [...all.filter(process => process.pid !== pid), ...late.splice(0)];
    },
  };
  return { sent, looks, stop: () => stopLeftovers({ dir }, text => notes.push(text), { system, patience: 50, again: 5, self }), signalled: () => [...new Set(sent.map(([pid]) => pid))] };
}

test('only the processes of this folder get a signal when every process of the user looks like one', async () => {
  const folder = layout(dir), began = at(0), mark = processMark(dir, 'a');
  note('ours', { pid: 21, pgid: 21, startedAt: began });
  note('older-than-the-restart', { pid: 30, pgid: 30, startedAt: '2026-12-29T08:00:00.000Z' });
  note('no-time', { pid: 31, pgid: 31 });
  note('group-of-another', { pid: 32, pgid: 33, startedAt: began });
  note('everything', { pid: 1, pgid: 1, startedAt: began });
  note('nothing', { pid: 0, pgid: 0, startedAt: began });
  note('negative', { pid: -1, pgid: -1, startedAt: began });
  writeFileSync(join(folder.commands, 'broken.json'), '{"pid": 34, "pgid": 34');
  const ours = [
    process(20, `/usr/local/bin/python3 -m gateway HOME=/x ${mark} LANG=C`),
    process(21, '/usr/bin/sandbox-exec -p profile bash'), process(22, 'ffmpeg -i a.mp4', { group: 21, parent: 21 }),
    process(25, `${folder.oma}/chromium/headless/chrome-headless-shell --type=gpu-process`), process(26, `${folder.camofox}/browser/1/Camoufox.app/Contents/MacOS/camoufox -headless`),
    process(23, `${folder.consoleReleases}/v1/node server.js`), process(24, `${folder.oma}/agent-runtime/releases/v1/tools/python3 -I x`),
  ];
  const strangers = [
    ...family(), process(1, `/sbin/launchd ${mark}`), process(0, `kernel ${mark}`),
    process(30, 'Code Helper'), process(31, 'Discord'), process(32, 'Safari', { group: 33 }), process(33, 'Finder'), process(34, 'Mail'),
    process(35, `/usr/bin/env ${mark}`, { user: 0 }), // the system's own user
    process(36, `python3 ${processMark(`${dir}2`, 'a')}`), process(37, `python3 ${processMark(join(dir, '..'), 'a')}`), // another OMA
    process(38, `python3 X${mark}`), process(39, 'python3 OMA_DESKTOP_RUN='), process(40, 'python3 OMA_DESKTOP_RUN=.a'),
    process(41, `/Applications/Code.app/Contents/MacOS/Code ${folder.oma}/agent-runtime/releases/v1/file.py`), // only has a file open
    process(42, `/usr/bin/tail -f ${folder.consoleReleases}/v1/x.log`), process(43, `${dir}2/.oma/console-runtime/v1/node`),
    process(46, `${dir}2/.oma/chromium/x`), process(47, `/usr/bin/open ${folder.camofox}/browser/1/Camoufox.app`),
    process(44, `python3 OMA_DESKTOP_DIR=${dir}`), process(45, 'Electron --type=renderer', { parent: self, group: self }),
  ];
  const { stop, signalled } = computer([...strangers, ...ours]);
  assert.equal(await stop(), ours.length);
  assert.deepEqual(signalled().sort(), ours.map(({ pid }) => pid).sort());
  assert.deepEqual(notes, []);
});

test('a command of the app for the Console, left by a crash, is found by the next start and not by the end of a helper', async () => {
  // A command that hangs, in the place of the Console's own.
  const scripts = join(dir, '.owner-bootstrap', 'scripts'), said = join(dir, 'said.json'), life = new AbortController();
  mkdirSync(scripts, { recursive: true });
  writeFileSync(join(scripts, 'owner-bootstrap.js'), `require('node:fs').writeFileSync(${JSON.stringify(said)}, JSON.stringify([process.pid, process.env.${markName}])); setTimeout(() => {}, 60_000);`);
  const run = ownerBootstrap({ dir, consoleDir: dir, node: globalThis.process.execPath, ports: {} as StartRequest['ports'], desktop: { PATH: '/usr/bin:/bin' } }, life.signal);
  const ended = assert.rejects(run('configure-agents', {}), /could not do configure-agents/);
  try {
    for (const end = Date.now() + 10_000; !existsSync(said) || !readFileSync(said, 'utf8').endsWith(']'); await wait(20)) assert.ok(Date.now() < end, 'it did not start');
    const [pid, mark] = JSON.parse(readFileSync(said, 'utf8')) as [number, string | null];
    const { stop, signalled } = computer([...family(), process(20, `/payload/bin/node .owner-bootstrap/scripts/owner-bootstrap.js configure-agents ${markName}=${mark}`)]);
    assert.equal(await stop(), 1);
    assert.deepEqual(signalled(), [20]);
    const real = await thisComputer.list(); // Empty in the test cage.
    if (real.length) assert.deepEqual([ownProcesses(real, { dir }), ownProcesses(real, { dir, run: 'a' })].map(found => found.map(one => one.pid)), [[pid], []]);
  } finally { life.abort(); }
  await ended;
});

const many = (count: number, program: string, mark = ` ${processMark(dir, 'a')}`, first = 1000) =>
  Array.from({ length: count }, (_, i) => process(first + i, `${program}${mark}`));
/** What macOS itself runs in the account, as counted on a Mac. It doesn't show the environment of these. */
const macOS = () => many(227, '/System/Library/CoreServices/x', '', 5000);

test('nothing gets a signal when another app matches too, however few there are, and the log says so', async () => {
  for (const other of ['/Applications/Code.app/Contents/MacOS/Code', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=gpu-process',
    '/System/Applications/Mail.app/Contents/MacOS/Mail', '/Users/x/Applications/A Game.app/Contents/MacOS/game', '/Applications/Utilities/OMA/Other.app/Contents/MacOS/x']) {
    for (const count of [0, 54, 84]) {
      const { sent, stop } = computer([...family(), ...macOS(), ...many(count, '/usr/local/bin/node server.js'), process(4000, `${other} ${processMark(dir, 'a')}`)]);
      assert.equal(await stop(), 0);
      assert.deepEqual(sent, []);
      assert.match(notes.pop()!, new RegExp(`Left ${count + 1} processes alone.*${other.split('/Contents')[0]}`));
    }
  }
});

test('a tool that comes with another app holds nothing up: with Xcode, macOS\'s own git is one', async () => {
  note('git', { pid: 21, pgid: 21, startedAt: at(0) });
  note('editor', { pid: 24, pgid: 24, startedAt: at(0) });
  const xcode = '/Applications/Xcode.app/Contents/Developer';
  const ours = [process(20, `python3 -m gateway ${processMark(dir, 'a')}`), process(21, `${xcode}/usr/bin/git clone x`), process(22, `${xcode}/usr/libexec/git-core/git index-pack`, { group: 21, parent: 21 }),
    process(23, `${xcode}/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang a.c ${processMark(dir, 'a')}`), // the plugin installer, not an agent
    process(24, '/bin/bash -c code'), process(25, '/Applications/Visual Studio Code.app/Contents/MacOS/Electron cli.js', { group: 24, parent: 24 })];
  const { stop, signalled } = computer([...family(), ...macOS(), ...ours]);
  assert.equal(await stop(), ours.length);
  assert.deepEqual(signalled(), ours.map(({ pid }) => pid));
  assert.deepEqual(notes, []);
});

test('a note whose number belongs to another program now ends nothing, and holds nothing up', async () => {
  const gateway = process(20, `python3 -m gateway ${processMark(dir, 'a')}`);
  // Started a second before or after the command, or a day later: another program with the same number.
  for (const ms of [-86_400_000, -1_000, -1, 1_000, 2_400, 86_400_000]) {
    note('ended', { pid: 30, pgid: 30, startedAt: at(ms) });
    const { stop, signalled } = computer([...family(), ...macOS(), gateway, process(30, 'python3 backup.py'), process(31, 'rsync', { group: 30, parent: 30 })]);
    assert.equal(await stop(), 1, `${ms} ms`);
    assert.deepEqual(signalled(), [20]);
  }
  // Even in the very same second, an app is never what an agent's command began with.
  note('ended', { pid: 30, pgid: 30, startedAt: at(500) });
  for (const app of ['/Applications/Google Chrome.app', '/System/Library/CoreServices/Finder.app', '/Users/x/Downloads/A Game.app', '/Applications/OMA.app']) {
    const { stop, signalled } = computer([...family(), ...macOS(), gateway, process(30, `${app}/Contents/MacOS/main`), process(31, `${app}/Contents/Frameworks/Helper.app/Contents/MacOS/Helper --type=renderer`, { group: 30, parent: 30 })]);
    assert.equal(await stop(), 1, app);
    assert.deepEqual(signalled(), [20]);
  }
  assert.deepEqual(await computer([...family(), process(30, 'ffmpeg -i /Users/x/A.app/Contents/x.mp4')]).stop(), 1, 'the right program, in its second');
  assert.deepEqual(notes, []);
});

/** The app with a time zone of its own, as after `launchctl setenv TZ`. */
async function inZone(zone: string, action: () => Promise<void>) {
  const { TZ } = globalThis.process.env;
  globalThis.process.env.TZ = zone;
  try { await action(); } finally { if (TZ === undefined) delete globalThis.process.env.TZ; else globalThis.process.env.TZ = TZ; }
}

test('an agent\'s command is found in any time zone, also in the hour that comes twice', async () => {
  // In New York it is 1:30 twice on this day: at 5:30 UTC, and an hour later again.
  const [once, again] = ['Sun Nov 1 05:30:00 2026', 'Sun Nov 1 06:30:00 2026'], ours = `python3 ${processMark(dir, 'a')}`;
  for (const zone of ['UTC', 'America/New_York', 'Asia/Kathmandu', 'Pacific/Auckland']) await inZone(zone, async () => {
    for (const [started, startedAt] of [[time, at(250)], [once, '2026-11-01T05:30:00.250Z'], [again, '2026-11-01T06:30:00.250Z']]) {
      note('render', { pid: 30, pgid: 30, startedAt });
      const { stop, signalled } = computer([...family(), process(20, ours), process(30, 'ffmpeg -i a.mp4', { started }), process(31, 'x264', { started, group: 30, parent: 30 })]);
      assert.equal(await stop(), 3, `${zone}, ${started}`);
      assert.deepEqual(signalled(), [20, 30, 31]);
    }
    // The other half past one is another program that has the number now.
    note('render', { pid: 30, pgid: 30, startedAt: '2026-11-01T05:30:00.250Z' });
    const { stop, signalled } = computer([...family(), process(20, ours), process(30, 'python3 backup.py', { started: again })]);
    assert.equal(await stop(), 1, zone);
    assert.deepEqual(signalled(), [20]);
  });
});

test('nothing gets a signal when most of the account matches, and the log says so', async () => {
  for (const [count, others] of [[61, 0], [266, 0], [370, 100]]) {
    // Processes of other users, such as the system's, say nothing about this account.
    const { sent, stop } = computer([...family(), ...many(count, 'node'), ...many(others, 'x', '', 5000), ...many(400, 'x', '', 6000).map(one => ({ ...one, user: 0 }))]);
    assert.equal(await stop(), 0);
    assert.deepEqual(sent, []);
    assert.match(notes.pop()!, new RegExp(`Left ${count} processes alone`));
  }
});

test('a full OMA is stopped after a crash, also one that ran from another place', async () => {
  for (const app of ['/Applications/OMA.app', '/Applications/OMA 2.app', '/Volumes/OMA/OMA.app']) {
    const full = [...many(8, `${app}/Contents/Resources/payload/bin/node`), ...many(10, `${dir}/.oma/camofox/browser/1/Camoufox.app/Contents/MacOS/camoufox`, undefined, 2000),
      ...many(11 * 17, `${app}/Contents/Resources/payload/bin/ffmpeg`, undefined, 3000)]; // see `whyWrong`
    const { stop, signalled, looks } = computer([...family(), ...macOS(), ...full]);
    assert.equal(await stop(), 205);
    // Two for a few processes at a time, right before their two signals, and not two for each of them.
    assert.deepEqual(looks.filter(Boolean), Array.from({ length: 22 }, (_, i) => i < 20 ? 20 : 5));
    assert.deepEqual(signalled(), full.map(({ pid }) => pid));
    assert.deepEqual(notes, []);
  }
  assert.equal(await computer([...family(), ...many(12, 'node')]).stop(), 12, 'a handful needs no comparison');
});

test('among all real programs of this computer it finds the one that has the mark, also when it gives itself a new name', { skip: globalThis.process.platform !== 'darwin' }, async t => {
  // Nothing here sends a signal: `send` only takes notes, and the test ends its own child through its handle.
  const child = spawn(globalThis.process.execPath, [...consoleCommand('').slice(1, 3), '-e', 'process.title = "next-server"; console.log(process.title); setTimeout(() => {}, 20000)'], { env: { [markName]: processMark(dir, 'a').slice(markName.length + 1) }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const began = Date.now();
  assert.equal(String((await once(child.stdout, 'data'))[0]), 'node\n');
  if (!(await thisComputer.list()).length) return t.skip('no process list in the test cage');
  await inZone('America/New_York', async () => {
    const [{ started }] = await thisComputer.list([child.pid!]);
    assert.ok(Math.abs(startOf({ started }) - began) < 3_000, `${started} is not ${new Date(began).toISOString()}`);
  });
  const sent: number[] = [];
  const list = async (pids?: number[]) => (await thisComputer.list(pids)).filter(one => pids || !sent.includes(one.pid));
  assert.equal(await stopLeftovers({ dir }, text => notes.push(text), { patience: 50, again: 5, system: { list, send: pid => sent.push(pid) } }), 1);
  assert.deepEqual([...new Set(sent)], [child.pid]);
  assert.equal(await stopLeftovers({ dir: `${dir}2` }, text => notes.push(text), { patience: 50, again: 5, system: { ...thisComputer, send: pid => sent.push(-pid) } }), 0);
  assert.ok(sent.every(pid => pid > 0));
});

test('a number that another program got since the list, or that is gone, gets no signal', async () => {
  const mine = [20, 21, 22, 23, 24, 25].map(pid => process(pid, `python3 ${processMark(dir, 'a')}`)), later = { started: 'Wed Dec 30 15:37:51 2026' };
  let looks = 0;
  const { sent, stop } = computer([...family(), ...mine], { look: (pid, found) => pid === 20 ? found.map(one => ({ ...one, ...later }))
    : pid === 21 ? [] : pid === 22 ? found.map(one => ({ ...one, command: 'Code' })) : pid === 23 ? [...found, ...found]
      : pid === 24 && ++looks > 1 ? found.map(one => ({ ...one, ...later })) : found }); // 24 ends between its two signals
  await stop();
  assert.deepEqual(sent, [[24, 'SIGCONT'], [25, 'SIGCONT'], [25, 'SIGTERM']], 'the others get none because 25 does');
});

test('one that may not get a signal keeps no other from its signals, and nobody waits for it', async () => {
  const [first, ...others] = [20, 21, 22].map(pid => process(pid, `python3 ${processMark(dir, 'a')}`)), began = performance.now();
  const { sent, stop } = computer([...family(), first, ...others], { refuses: new Set([first.pid]) });
  assert.equal(await stop(), 2);
  assert.deepEqual(sent, [[21, 'SIGCONT'], [22, 'SIGCONT'], [21, 'SIGTERM'], [22, 'SIGTERM']]);
  assert.deepEqual(notes, ['Left process 20 alone, as it can\'t get a signal: EPERM.']);
  assert.ok(performance.now() - began < 2_000);
});

test('no answer, half an answer or a strange answer of the system means that nothing is ours', async () => {
  const mine = process(20, `python3 ${processMark(dir, 'a')}`), [shell, app] = family();
  for (const list of [[], [mine], [app, mine], [shell, mine], [{ ...shell, parent: self }, app, mine]]) {
    const { sent, stop } = computer(list);
    assert.equal(await stop(), 0);
    assert.deepEqual(sent, []);
  }
  assert.deepEqual(parseProcesses('\n ps: illegal option\n 1 2 3\n20 1 20 501 python3 x\n'), []);
});

test('a folder that can not be an OMA folder matches nothing', () => {
  for (const wrong of ['', '/', '.', '/tmp', '/Users/me', 'oma/a/b', '/a/b/../c/d', '/a/b/c/', homedir()]) {
    assert.equal(isOwnFolder(wrong), false, wrong);
    assert.deepEqual(ownProcesses([...family(), process(20, `python3 ${processMark(wrong, 'a')}`), process(21, `${wrong}/.oma/agent-runtime/x`)], { dir: wrong }, self), []);
  }
  assert.equal(isOwnFolder('/Users/me/Library/Application Support/OMA'), true);
});

test('one run of the helper never touches the next one, also not the commands of its agents', () => {
  const began = at(0), markOf = (run: string) => processMark(dir, run).split('=')[1];
  note('of-one', { pid: 30, pgid: 30, startedAt: began, run: markOf('one') });
  note('of-two', { pid: 31, pgid: 31, startedAt: began, run: markOf('two') });
  note('of-nobody', { pid: 32, pgid: 32, startedAt: began });
  const all = [...family(), process(20, `python3 ${processMark(dir, 'one')}`), process(21, `python3 ${processMark(dir, 'two')}`), process(22, `${layout(dir).consoleReleases}/v1/node`),
    process(30, 'ffmpeg one'), process(31, 'ffmpeg two'), process(32, 'ffmpeg')];
  assert.deepEqual(ownProcesses(all, { dir, run: 'one' }, self).map(({ pid }) => pid), [20, 30]);
  assert.deepEqual(ownProcesses(all, { dir }, self).map(({ pid }) => pid), [20, 21, 22, 30, 31, 32]);
});

test('a part that was just being started is found at the second look', async () => {
  const { stop, signalled } = computer([...family(), process(20, `python3 ${processMark(dir, 'a')}`)], { late: [process(21, `python3 ${processMark(dir, 'a')}`)] });
  assert.equal(await stop(), 2);
  assert.deepEqual(signalled(), [20, 21]);
});

test('a process that does not listen is ended after a while', async () => {
  const { sent, stop } = computer([...family(), process(20, `ffmpeg ${processMark(dir, 'a')}`)], { ignores: new Set([20]) });
  assert.equal(await stop(), 1);
  assert.deepEqual(sent.map(([, name]) => name), ['SIGCONT', 'SIGTERM', 'SIGKILL']);
});
