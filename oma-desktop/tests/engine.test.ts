import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { Engine, NeedsPerson, onlyWithPerson, waits } from '../src/main/engine';
import { fullDiskCode } from '../src/shared/disk';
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
  end(code = 0) { this.emit('exit', code); this.emit('close', code); }
  kill() { this.killed = true; this.end(); return true; }
}

function engine({ polite = true, prepare = async () => request, ready = async (_: AbortSignal) => {}, sweep = async () => {}, time = { now: 0 } } = {}) {
  const helpers: Helper[] = [], seen: string[] = [], waited: number[] = [], errors: unknown[] = [];
  const parts = new Engine({
    prepare, log: text => seen.push(`log ${text}`), sweep: async () => { seen.push('sweep'); await sweep(); }, stopMs: 30, lastWordsMs: 30, now: () => time.now,
    spawn: () => { helpers.push(new Helper(polite)); return helpers.at(-1) as unknown as ChildProcessWithoutNullStreams; },
    wait: async ms => { waited.push(ms); await turn(); },
  }, { starting: again => seen.push(again ? 'again' : 'first'), ready: (_, life) => ready(life), running: () => seen.push('ready'), gaveUp: (reason, error) => { seen.push(`gave up: ${reason}`); errors.push(error); } });
  const settle = async () => { for (let i = 0; i < 12; i++) await turn(); };
  return { parts, helpers, seen, waited, errors, settle, time };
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
  assert.deepEqual(seen, ['first', 'sweep', 'ready', 'sweep']);
});

test('the log gets whole lines of the helper, also when they come in pieces', async () => {
  const { parts, helpers, seen, settle } = engine();
  parts.start();
  await settle();
  const { stderr } = helpers[0], pieces = ['OMA stopped: the bro', 'wser is gone\nthe agents', ' stopped\nlast wor'];
  for (const piece of pieces) { stderr.write(piece); await turn(); }
  stderr.end('ds');
  await settle();
  await parts.stop();
  assert.deepEqual(seen.filter(line => line.startsWith('log ')), ['log OMA stopped: the browser is gone', 'log the agents stopped', 'log last words']);
});

test('what a crash of the app left is stopped before the next start looks for free ports', async () => {
  let left = true, kept: boolean | undefined;
  const { parts, settle } = engine({ sweep: async () => { await turn(); left = false; }, prepare: async () => { kept = !left; return request; } });
  parts.start();
  await settle();
  assert.equal(kept, true);
  await parts.stop();
});

test('a stop while that is being stopped prepares nothing', async () => {
  let go = () => {}, prepared = false;
  const gone = new Promise<void>(resolve => { go = resolve; });
  const { parts, helpers, settle } = engine({ sweep: () => gone, prepare: async () => { prepared = true; return request; } });
  parts.start();
  await settle();
  const stopped = parts.stop();
  go();
  await stopped;
  assert.deepEqual([prepared, helpers.length], [false, 0]);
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
  assert.equal(seen.filter(line => line === 'sweep').length, 2 * (waits.length + 1), 'before and after each helper');
  parts.start();
  await settle();
  assert.equal(helpers.length, waits.length + 2);
  await parts.stop();
});

test('a full disk is known at the end, wherever it stopped OMA', async () => {
  const full = () => Object.assign(new Error('write'), { code: 'ENOSPC' });
  const inApp = engine({ prepare: () => onlyWithPerson(async () => { throw full(); }) });
  inApp.parts.start();
  await inApp.settle();
  assert.ok(inApp.errors[0] instanceof NeedsPerson);
  const inHelper = engine(), atSignIn = engine({ ready: async () => { throw full(); } });
  for (const [{ parts, helpers, settle }, event] of [[inHelper, { event: 'failed', reason: 'write', code: 'ENOSPC' }], [atSignIn, { event: 'ready' }]] as const) {
    parts.start();
    for (let i = 0; i <= waits.length; i++) {
      await settle();
      helpers[i].say(event);
      await settle();
      helpers[i].end(1);
    }
    await settle();
  }
  assert.deepEqual([inApp, inHelper, atSignIn].map(({ errors }) => errors.map(fullDiskCode)), [['ENOSPC'], ['ENOSPC'], ['ENOSPC']]);
});

test('why the helper ended counts, also when its last line comes after its end', async () => {
  const { parts, helpers, seen, settle } = engine();
  parts.start();
  await settle();
  helpers[0].emit('exit', 1);
  await settle();
  helpers[0].say({ event: 'failed', reason: 'the port of Zoë is taken' });
  await settle();
  helpers[0].emit('close', 1);
  await settle();
  assert.ok(seen.includes('log OMA stopped by itself: the port of Zoë is taken'), seen.join('\n'));
  await parts.stop();
});

test('a program that holds the output of an ended helper open does not hold up the next start', async () => {
  const { parts, helpers, settle } = engine();
  parts.start();
  await settle();
  helpers[0].emit('exit', 1); // and no `close`
  await new Promise(resolve => setTimeout(resolve, 60));
  await settle();
  assert.equal(helpers.length, 2);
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

test('the sign-in of a helper that ended does nothing to the next one', async () => {
  for (const outcome of ['works', 'fails'] as const) {
    const finish: (() => void)[] = [], lives: AbortSignal[] = [];
    const { parts, helpers, seen, settle } = engine({ ready: life => new Promise((resolve, reject) => {
      lives.push(life);
      finish.push(outcome === 'works' ? resolve : () => reject(new Error('too late')));
    }) });
    parts.start();
    await settle();
    helpers[0].say({ event: 'ready' });
    await settle();
    helpers[0].end(1);
    await settle();
    assert.deepEqual([helpers.length, lives[0].aborted], [2, true]);
    finish[0]();
    await settle();
    assert.ok(!seen.includes('ready'), outcome);
    assert.deepEqual([helpers[0].heard, helpers[1].heard], [[request], [request]]);
    helpers[1].end(1);
    await settle();
    assert.equal(seen.filter(line => line === 'again').length, 0, 'it never ran, so this is still the first start');
    await parts.stop();
  }
});

test('a stop while the window is being signed in shows nothing any more', async () => {
  let finish = () => {};
  const { parts, helpers, seen, settle } = engine({ ready: () => new Promise(resolve => { finish = resolve; }) });
  parts.start();
  await settle();
  helpers[0].say({ event: 'ready' });
  await settle();
  const stopped = parts.stop();
  finish();
  await stopped;
  assert.ok(!seen.includes('ready'));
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
