/** The two scripts that carry typed text from one page to its copy, on a small stand-in for a page. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { readFields, writeFields } from '../src/pages.mjs';

class Field {
  #value = ''; #checked = false;
  constructor(id, name, type = 'text') { Object.assign(this, { id, name, type, heard: [] }); }
  get value() { return this.#value; } set value(value) { this.#value = value; }
  get checked() { return this.#checked; } set checked(value) { this.#checked = value; }
  dispatchEvent({ type }) { this.heard.push(type); }
}
const run = (script, fields) => JSON.parse(runInNewContext(script, { document: { querySelectorAll: () => fields }, Event: class { constructor(type) { this.type = type; } } }));

test('text and ticks arrive in the right fields, and files and hidden values stay behind', () => {
  const page = () => [new Field('', 'title'), new Field('about', ''), new Field('', 'agree', 'checkbox'), new Field('', 'token', 'hidden'), new Field('', 'logo', 'file'), new Field('', 'empty')];
  const old = page(), fresh = page();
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
