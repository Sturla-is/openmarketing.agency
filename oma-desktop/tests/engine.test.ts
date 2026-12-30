import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { Engine, NeedsPerson, waits } from '../src/main/engine';
import type { StartRequest } from '../src/shared/protocol';

const request = { dir: '/a/b/oma' } as StartRequest;
const turn = () => new Promise(resolve => setImmediate(resolve));

class Helper extends EventEmitter {
  stdin = new PassThrough(); stdout = new PassThrough(); stderr = new PassThrough();
  heard: unknown[] = []; killed = false;
  constructor(readonly polite = true) {
    super();
    this.stdin.on('data', (text: Buffer) => { for (const line of text.toString().trim().split('\n')) {
      const message = JSON.parse(line) as { do?: string };
      this.heard.push(message);
      if (message.do === 'stop' && this.polite) this.end();
    } });
  }
  say(event: object) { this.stdout.write(`${JSON.stringify(event)}\n`); }
  end(code = 0) { this.emit('exit', code); }
  kill() { this.killed = true; this.end(); return true; }
}

function engine({ polite = true, prepare = async () => request, ready = async () => {}, time = { now: 0 } } = {}) {
  const helpers: Helper[] = [], seen: string[] = [], waited: number[] = [];
  const parts = new Engine({
    prepare, log: text => seen.push(`log ${text}`), sweep: async () => { seen.push('sweep'); }, stopMs: 30, now: () => time.now,
    spawn: () => { helpers.push(new Helper(polite)); return helpers.at(-1) as unknown as ChildProcessWithoutNullStreams; },
    wait: async ms => { waited.push(ms); await turn(); },
  }, { starting: again => seen.push(again ? 'again' : 'first'), ready: async () => { await ready(); seen.push('ready'); }, gaveUp: reason => seen.push(`gave up: ${reason}`) });
  const settle = async () => { for (let i = 0; i < 12; i++) await turn(); };
  return { parts, helpers, seen, waited, settle, time };
}

test('it gives the helper its settings, and a stop leaves nothing', async () => {
  const { parts, helpers, seen, settle } = engine();
  parts.start();
  parts.start();
  await settle();
  helpers[0].say({ event: 'stage', stage: 'agents' });
  helpers[0].stdout.write('a library prints a line\n');
  helpers[0].say({ event: 'ready' });
  await settle();
  await parts.stop();
  assert.equal(helpers.length, 1);
  assert.deepEqual(helpers[0].heard, [request, { do: 'stop' }]);
  assert.deepEqual(seen, ['first', 'ready', 'sweep']);
});

test('after a crash it starts again, each time a little later, and then gives up until it is asked again', async () => {
  const { parts, helpers, seen, waited, settle } = engine();
  parts.start();
  for (let i = 0; i <= waits.length; i++) {
    await settle();
    if (i === 0) { helpers[0].say({ event: 'ready' }); await settle(); }
    helpers[i].say({ event: 'failed', reason: `crash ${i}` });
    await settle();
    helpers[i].end(1);
  }
  await settle();
  assert.deepEqual(waited, waits);
  assert.equal(seen.filter(line => line === 'again').length, waits.length);
  assert.equal(seen.at(-1), `gave up: crash ${waits.length}`);
  assert.equal(seen.filter(line => line === 'sweep').length, waits.length + 1);
  parts.start();
  await settle();
  assert.equal(helpers.length, waits.length + 2);
  await parts.stop();
});

test('a crash after ten good minutes is a first one again', async () => {
  const { parts, helpers, waited, settle, time } = engine();
  parts.start();
  for (let i = 0; i < 6; i++) {
    await settle();
    helpers[i].say({ event: 'ready' });
    await settle();
    time.now += 700_000;
    helpers[i].end(1);
  }
  await settle();
  assert.deepEqual(waited, Array(6).fill(waits[0]));
  await parts.stop();
});

test('a helper that does not stop is ended', async () => {
  const { parts, helpers, settle } = engine({ polite: false });
  parts.start();
  await settle();
  await parts.stop();
  assert.equal(helpers[0].killed, true);
});

test('OMA counts as started only when the window is signed in', async () => {
  const { parts, helpers, seen, settle } = engine({ ready: async () => { throw new Error('no keys'); } });
  parts.start();
  for (let i = 0; i <= waits.length; i++) { await settle(); helpers[i].say({ event: 'ready' }); }
  await settle();
  assert.equal(seen.at(-1), 'gave up: no keys');
  assert.ok(!seen.includes('ready') && !seen.includes('again'));
});

test('a stop while the files are being prepared starts no helper', async () => {
  let go = () => {};
  const { parts, helpers, settle } = engine({ prepare: () => new Promise(resolve => { go = () => resolve(request); }) });
  parts.start();
  await settle();
  const stopped = parts.stop();
  go();
  await stopped;
  assert.equal(helpers.length, 0);
});

test('what only a person can solve is said at once', async () => {
  const { parts, helpers, seen, waited, settle } = engine({ prepare: async () => { throw new NeedsPerson('no keys'); } });
  parts.start();
  await settle();
  assert.deepEqual([helpers.length, waited.length, seen.at(-1)], [0, 0, 'gave up: no keys']);
});
