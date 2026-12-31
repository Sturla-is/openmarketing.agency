/** The two scripts that carry typed text from one page to its copy, on a small stand-in for a page. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFields, writeFields } from '../src/pages.mjs';

class Field {
  #value = ''; #checked = false;
  constructor(id, name, type = 'text') { Object.assign(this, { id, name, type, heard: [], defaultValue: '', defaultChecked: false, isConnected: true }); }
  get value() { return this.#value; } set value(value) { this.#value = value; }
  get checked() { return this.#checked; } set checked(value) { this.#checked = value; }
  dispatchEvent({ type }) { this.heard.push(type); }
}
/** A page with these fields. `changed` is what the browser says after a change of the page, `person` what it says when somebody does something. */
function page(...fields) {
  const seen = new Set(), heard = new Map(), later = [];
  const context = { Event: class { constructor(type) { this.type = type; } }, setTimeout: (what) => later.push(what),
    document: { querySelectorAll: () => fields, addEventListener: (type, what) => heard.set(what, [...heard.get(what) ?? [], type]), removeEventListener: (_type, what) => heard.delete(what) },
    MutationObserver: class { constructor(what) { this.what = what; } observe() { seen.add(this); } disconnect() { seen.delete(this); } } };
  return { fields, run: (script) => JSON.parse(runInNewContext(script, context)), later,
    changed: () => { for (const { what } of [...seen]) what(); },
    person: (type, isTrusted = true) => { for (const [what, types] of [...heard]) if (types.includes(type)) what({ type, isTrusted }); },
    /** The page builds a field again. */
    rebuild(at, field) { fields[at].isConnected = false; fields[at] = field; this.changed(); } };
}
const run = (script, fields) => page(...fields).run(script);

test('text and ticks arrive in the right fields, and files and hidden values stay behind', () => {
  const form = () => [new Field('', 'title'), new Field('about', ''), new Field('', 'agree', 'checkbox'), new Field('', 'token', 'hidden'), new Field('', 'logo', 'file'), new Field('', 'empty')];
  const old = form(), fresh = form();
  Object.assign(old[0], { value: 'Bluebird "Coffee"' }); old[1].value = 'line one\nline two'; old[2].checked = true; old[3].value = 'secret'; old[4].value = 'a.png';
  const saved = run(readFields, old);
  assert.deepEqual(saved.map(({ at }) => at), [0, 1, 2]);
  assert.deepEqual(run(writeFields(saved), fresh), []);
  assert.deepEqual([fresh[0].value, fresh[1].value, fresh[2].checked, fresh[3].value], ['Bluebird "Coffee"', 'line one\nline two', true, '']);
  assert.deepEqual(fresh[0].heard, ['input', 'change']);
});

test('a field that moved is found by its name, and one that is not there yet is asked for again', () => {
  const old = [new Field('', 'title'), new Field('', '')];
  old[0].value = 'a'; old[1].value = 'b';
  const saved = run(readFields, old), fresh = [new Field('', 'cookies', 'checkbox'), new Field('', 'title')];
  assert.deepEqual(run(writeFields(saved), fresh), [saved[1]]);
  assert.equal(fresh[1].value, 'a');
  assert.deepEqual(run(writeFields(saved), [new Field('', 'title'), new Field('', 'title')]), [saved[1]], 'its place decides between two alike');
});

test('text never goes to a namesake: a page that replaced its field, without its id, is opened again', () => {
  // Wikipedia: the search field in sight, one in the page, and one in a bar out of sight that has no id.
  const fresh = () => [new Field('searchInput', 'search'), new Field('ooui-1', 'search'), new Field('', 'search')];
  const old = fresh();
  old[0] = new Field('', 'search'); old[0].value = 'a title';
  const saved = run(readFields, old), now = fresh();
  assert.deepEqual(run(writeFields(saved), now), []);
  assert.deepEqual(now.map(({ value }) => value), ['a title', '', '']);
  // While the page has only one of them, nobody can say which it is.
  const [first] = fresh(), early = [new Field('bar', 'search')];
  assert.equal(run(writeFields(saved), early).length, 1);
  assert.equal(early[0].value, '');
  // The other way round: saved with its id, and the new page has already replaced it.
  first.value = 'a title';
  const replaced = [new Field('', 'search'), new Field('ooui-1', 'search'), new Field('', 'search')];
  assert.deepEqual(run(writeFields(run(readFields, [first, ...fresh().slice(1)])), replaced), []);
  assert.deepEqual(replaced.map(({ value }) => value), ['a title', '', '']);
});

test('a page that builds its form again a moment later gets the text again', () => {
  const saved = run(readFields, [Object.assign(new Field('', 'title'), { value: 'a title' })]);
  const there = page(new Field('', 'title'));
  there.run(writeFields(saved));
  there.rebuild(0, new Field('', 'title'));
  assert.equal(there.fields[0].value, 'a title');
  // It kept the text itself, or somebody has typed there: that stays.
  there.rebuild(0, Object.assign(new Field('', 'title'), { value: 'a longer title' }));
  assert.equal(there.fields[0].value, 'a longer title');
  // The newest text, also when an agent has written it, which no key press tells.
  there.rebuild(0, new Field('', 'title'));
  assert.equal(there.fields[0].value, 'a longer title');
  // One that builds it again at each text is not in a race with us.
  for (let time = 0; time < 10; time++) there.rebuild(0, new Field('', 'title'));
  assert.equal(there.fields[0].value, '');
});

test('what a person does in the page ends that, and so does time', () => {
  const saved = run(readFields, [Object.assign(new Field('', 'title'), { value: 'a title' })]);
  for (const end of [(there) => there.person('keydown'), (there) => there.person('beforeinput'), (there) => there.person('pointerdown'), (there) => there.later.forEach((what) => what())]) {
    const there = page(new Field('', 'title'));
    there.run(writeFields(saved));
    there.person('input'); there.person('change'); // our own, which the browser takes for real ones
    there.person('keydown', false); // the page's own
    there.rebuild(0, new Field('', 'title'));
    assert.equal(there.fields[0].value, 'a title');
    end(there);
    there.rebuild(0, new Field('', 'title')); // emptied or sent by the person
    assert.equal(there.fields[0].value, '');
  }
});

test('a later try writes only where nobody has typed', () => {
  const form = () => [new Field('', 'title'), new Field('', 'agree', 'checkbox'), new Field('', 'about')], old = form();
  Object.assign(old[0], { value: 'a title' }); old[1].checked = true; old[2].value = 'about us';
  const saved = run(readFields, old), now = form();
  now[0].value = 'typed by a person'; now[2].value = now[2].defaultValue = 'About you';
  assert.deepEqual(run(writeFields(saved, true), now), []);
  assert.deepEqual([now[0].value, now[1].checked, now[2].value], ['typed by a person', true, 'about us']);
});
