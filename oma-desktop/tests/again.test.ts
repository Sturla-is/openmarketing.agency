import assert from 'node:assert/strict';
import { test } from 'node:test';
import { again } from '../src/shared/again';

const failing = (times: number) => { let tries = 0; return { action: async () => { if (++tries <= times) throw new Error(`try ${tries}`); return tries; }, tries: () => tries }; };

test('something that is busy for a moment is tried again, but not for ever', async () => {
  const stopped = new AbortController().signal, soon = failing(2), never = failing(Infinity), once = failing(1);
  assert.equal(await again(soon.action, { ms: 1_000, pause: 5, stopped }), 3);
  await assert.rejects(again(never.action, { ms: 60, pause: 20, stopped }), /try [2-4]$/);
  await assert.rejects(again(once.action, { ms: 0, stopped }), /try 1/);
  assert.equal(once.tries(), 1);
});

test('it does not wait for something that waiting does not change', { timeout: 5_000 }, async () => {
  const stopped = new AbortController().signal, offline = failing(Infinity), later = failing(Infinity);
  await assert.rejects(again(offline.action, { ms: 60_000, stopped, useful: async () => false }), /try 1/);
  assert.equal(offline.tries(), 1);
  // The network can go in the middle too.
  await assert.rejects(again(later.action, { ms: 60_000, pause: 5, stopped, useful: async () => later.tries() < 3 }), /try 3/);
});

test('it ends at once when OMA stops', { timeout: 5_000 }, async () => {
  const stop = new AbortController(), busy = failing(Infinity);
  const work = again(busy.action, { ms: 60_000, pause: 30_000, stopped: stop.signal });
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal(busy.tries(), 1);
});
