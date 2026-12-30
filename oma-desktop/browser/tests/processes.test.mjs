/**
 * Only processes that are proven to be ours get a signal. On 2026-12-30 another part of OMA Desktop ended a person's
 * editor and chats, because a check matched too much. So here every process of the person looks like a match, and none
 * of them may get a signal. `send` only takes notes.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { endLeft, familyOf, MOST, parse, signal, stillRunning } from '../src/processes.mjs';

const self = 500, began = 'Wed Dec 30 15:37:50 2026', later = 'Wed Dec 30 15:41:02 2026';
const child = { pid: 600, exitCode: null, signalCode: null };
const one = (pid, parent, started = began) => ({ pid, parent, started });
/** The system, the terminal we run under, and us. */
const up = [one(1, 0), one(400, 1), one(450, 400), one(self, 450)];
const ours = [one(601, 600), one(602, 601), one(603, 601)];
const strangers = Array.from({ length: 260 }, (_, at) => one(1000 + at, at % 3 ? 1 : 400));
const run = async (noted, lists, act = endLeft) => {
  const sent = [], notes = [];
  let look = 0;
  const processes = async () => typeof lists === 'function' ? lists(sent) : lists[Math.min(look++, lists.length - 1)];
  await act(noted, act === signal ? 'SIGKILL' : { processes, send: (pid, name) => sent.push([pid, name]), self, patience: 30, log: (line) => notes.push(line) },
    { processes, send: (pid, name) => sent.push([pid, name]), self });
  return { sent, notes };
};

test('the family is what our own running child started, and nothing else', () => {
  const list = [...up, one(600, self), ...ours, ...strangers, one(700, self)];
  assert.deepEqual(familyOf(child, list, self).map(({ pid }) => pid), [601, 602, 603]);
  assert.deepEqual(familyOf({ ...child, exitCode: 0 }, list, self), [], 'an ended child: its number may be somebody else\'s');
  assert.deepEqual(familyOf({ ...child, signalCode: 'SIGKILL' }, list, self), []);
  assert.deepEqual(familyOf({ exitCode: null, signalCode: null }, list, self), [], 'a child that never started');
  assert.deepEqual(familyOf(child, [...up, one(600, 1), ...ours], self), [], 'that number isn\'t our child');
  assert.deepEqual(familyOf(undefined, list, self), []);
});

test('strangers get no signal when every one of them has a number we noted', async () => {
  // Our processes ended, and the system gave each of their numbers to a program of the person.
  const noted = strangers.slice(0, 90).map(({ pid }) => one(pid, 600, later));
  assert.deepEqual((await run(noted, [[...up, ...strangers]])).sent, []);
  assert.deepEqual((await run(noted, [[...up, ...strangers]], signal)).sent, []);
});

test('nothing gets a signal when far too much was noted, and the log says so', async () => {
  const { sent, notes } = await run(strangers, [[...up, ...strangers]]);
  assert.ok(strangers.length > MOST);
  assert.deepEqual(sent, []);
  assert.match(notes[0], /260 processes were left alone/);
});

test('the system, we ourselves and what we run under never get a signal, whatever was noted', async () => {
  const wrong = [one(0, 0), one(1, 0), one(-1, 0), one(-600, 0), one(NaN, 0), one(1.5, 0), one('601', 600), one(undefined, 0), ...up,
    { pid: 601, parent: 600 }, one(601, 600, '')];
  const { sent } = await run(wrong, [[...up, ...ours, one(0, 0), one(-1, 0), one(-600, 0), one(1.5, 0), { pid: 601, parent: 600, started: undefined }]]);
  assert.deepEqual(sent, []);
});

test('an empty, cut or strange list means that nothing is ours', async () => {
  const line = (item) => `${item.pid} ${item.parent} ${item.started}`, whole = [...up, one(600, self), ...ours].map(line);
  assert.equal(familyOf(child, parse(whole.join('\n')), self).length, 3, 'control: the whole list works');
  for (const text of ['', '\n\n', 'ps: Operation not permitted', undefined, [...whole, 'ps: broken'].join('\n'), [...whole, whole.at(-1)].join('\n'),
    [...whole.slice(0, -1), whole.at(-1).slice(0, 9)].join('\n'), whole.filter((_, at) => at !== 1).join('\n'), whole.slice(0, 1).join('\n')]) {
    const list = parse(text);
    assert.deepEqual(familyOf(child, list, self), [], String(text));
    assert.deepEqual(stillRunning(ours, list, self), [], String(text));
    assert.deepEqual((await run(ours, [list])).sent, []);
  }
});

test('ours get time to end, then a request, then the end; strangers beside them get nothing', async () => {
  assert.deepEqual((await run(ours, [[...up, ...strangers]])).sent, [], 'they ended by themselves');
  const stubborn = await run(ours, () => [...up, ...strangers, ...ours.map((item) => ({ ...item, parent: 1 }))]);
  assert.deepEqual(stubborn.sent, [...ours.map(({ pid }) => [pid, 'SIGTERM']), ...ours.map(({ pid }) => [pid, 'SIGKILL'])]);
  // The number 602 goes to another program between the two signals.
  const reused = await run(ours, (sent) => [...up, ...strangers, ours[0], sent.length ? one(602, 1, later) : ours[1]]);
  assert.deepEqual(reused.sent.filter(([pid]) => pid === 602), []);
});
