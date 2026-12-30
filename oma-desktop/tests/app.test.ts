/** One copy, power, menu bar, links, ports and the file helpers. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { targetOf } from '../src/main/links';
import { watchPower } from '../src/main/power';
import { onlyCopy } from '../src/main/single';
import { readTasks, setPaused, startNow } from '../src/main/tasks';
import { menuLines } from '../src/platform/menu';
import type { MenuActions, PowerChange } from '../src/platform/types';
import { windows } from '../src/platform/windows';
import { readJson, writeJson } from '../src/shared/files';
import { layout } from '../src/shared/layout';
import { choosePorts } from '../src/shared/ports';
import { portNames } from '../src/shared/protocol';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'oma-app-test-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('a second copy ends, and the first one shows its window', () => {
  let shown = 0;
  const first = Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => true });
  const second = Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => false });
  assert.equal(onlyCopy(first, () => shown++), true);
  assert.equal(onlyCopy(second, () => assert.fail('the second copy opened a window')), false);
  second.emit('second-instance');
  first.emit('second-instance');
  assert.equal(shown, 1);
});

test('power.json follows the battery, sleep, wake and the internet', async () => {
  const file = join(dir, 'power.json'), read = () => JSON.parse(readFileSync(file, 'utf8'));
  let battery = false, online = true, tell: (change: PowerChange) => void = () => {}, removed = false;
  const power = watchPower({ file, everyMs: 5, online: () => online, now: () => new Date('2026-12-30T10:00:00Z'),
    source: { onBattery: () => battery, onChange: use => { tell = use; return () => { removed = true; }; } } });
  assert.deepEqual(read(), { onBattery: false, asleep: false, resumedAt: null, online: true });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  battery = true; tell('battery');
  assert.equal(read().onBattery, true);
  tell('sleep');
  assert.equal(read().asleep, true);
  battery = false; tell('wake');
  assert.deepEqual(read(), { onBattery: false, asleep: false, resumedAt: '2026-12-30T10:00:00.000Z', online: true });
  online = false;
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(read().online, false);
  power.stop();
  assert.equal(removed, true);
});

test('the menu shows the heavy work and holds it', () => {
  const at = layout(dir), did: string[] = [];
  assert.deepEqual(readTasks(at), { tasks: [], paused: false });
  writeJson(at.file('activity'), { items: [
    { id: 'a', title: 'Video for Monday', state: 'running', reason: null, progress: 41.6 }, { id: 'b', title: 'Clip', state: 'waiting', reason: 'battery', progress: null },
    { id: 'c', title: 'x', state: 'unknown' }, null, { title: 'no id', state: 'running' }] });
  const { tasks, paused } = readTasks(at);
  const actions: MenuActions = { open: () => did.push('open'), pause: on => did.push(`pause ${on}`), startNow: id => did.push(`now ${id}`), startAtLogin: on => did.push(`login ${on}`), quit: () => did.push('quit') };
  const lines = menuLines({ status: 'OMA is running', tasks, paused, startAtLogin: true }, actions);
  assert.deepEqual(lines.map(({ label, type }) => label ?? type), ['OMA is running', 'Video for Monday: 42%', 'Clip: waits until the Mac is plugged in', 'Pause', 'Start now on battery',
    'separator', 'Open OMA', 'Start OMA when I log in', 'separator', 'Quit OMA']);
  for (const { click } of lines) click?.();
  assert.deepEqual(did, ['pause true', 'now b', 'open', 'login false', 'quit']);
  assert.equal(menuLines({ status: 's', tasks: [], paused: false, startAtLogin: false }, actions).some(({ label }) => label === 'Pause'), false);

  writeJson(at.file('control'), { paused: false, startNow: ['from-the-console'] });
  startNow(at, 'b'); startNow(at, 'b'); setPaused(at, true);
  assert.deepEqual(readJson(at.file('control'), {}), { paused: true, startNow: ['from-the-console', 'b'] });
});

test('only the local Console opens inside', () => {
  const inside = 'http://127.0.0.1:4000';
  for (const [url, target] of [[`${inside}/home`, 'inside'], ['about:blank', 'blank'], ['https://example.com/', 'browser'], ['mailto:a@example.com', 'browser'], ['http://127.0.0.1:4001/', 'browser'],
    ['http://127.0.0.1:4000@example.com/', 'browser'], ['file:///etc/passwd', 'nowhere'], ['javascript:alert(1)', 'nowhere'], ['vscode://x', 'nowhere'], ['not a link', 'nowhere']] as const) {
    assert.equal(targetOf(url, inside), target, url);
  }
  assert.equal(targetOf('null', undefined), 'nowhere');
});

test('ports stay the same while they are free', async () => {
  const file = join(dir, 'ports.json'), first = await choosePorts(file);
  assert.equal(new Set(portNames.map(name => first[name])).size, portNames.length);
  assert.deepEqual(await choosePorts(file), first);
  const next = await choosePorts(file, async port => port !== first.console);
  assert.notEqual(next.console, first.console);
  assert.equal(next.gateway, first.gateway);
  await assert.rejects(choosePorts(file, async () => false), /No free local port/);
});

test('a broken file is a missing one, and a write leaves nothing else', () => {
  const file = join(dir, 'a.json');
  writeFileSync(file, '{"half":');
  assert.deepEqual(readJson(file, { known: true }), { known: true });
  writeJson(file, { whole: true });
  assert.deepEqual(readJson(file, {}), { whole: true });
  assert.equal(existsSync(`${file}.new`), false);
});

test('Windows says that it is not built yet', () => {
  const later = windows();
  assert.throws(() => later.files.dataDir(), /Windows is not built yet/);
  assert.match(JSON.stringify(later.sandbox.find({})), /not built yet/);
});
