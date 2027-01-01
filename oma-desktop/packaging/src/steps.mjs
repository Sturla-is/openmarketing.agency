/** For build.mjs: a step that has nothing to do while its part of the source stays the same, and the version that it builds. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The version in the text of oma/versions.yaml. */
export function versionIn(text, revision) {
  const version = /^version: "(\d+\.\d+\.\d+)"/m.exec(text)?.[1];
  if (!version) throw new Error(`oma/versions.yaml of ${revision} has no line like: version: "1.2.3"`);
  return version;
}

/** The same version as the Microsoft Store takes it: the first of the four numbers can't be 0, and the last one is the Store's own. The app itself
 * shows its own version everywhere. */
export function storeVersion(version) {
  const [major, minor, patch] = version.split('.').map(Number);
  return `${major + 1}.${minor}.${patch}.0`;
}

/**
 * `mark` is the file with the `state` that the last run was for. `makes` are the folders that the step fills but doesn't empty: what
 * another state left there goes first, so the app is made from one revision only.
 */
export async function whenChanged({ name, mark, state, makes = [], say }, action) {
  if (existsSync(mark) && readFileSync(mark, 'utf8') === state) { say(`${name}: nothing changed`); return; }
  const begin = Date.now();
  say(`${name} ...`);
  for (const path of [mark, ...makes]) rmSync(path, { recursive: true, force: true }); // without its mark, a step that is cut off runs again
  await action();
  mkdirSync(dirname(mark), { recursive: true });
  writeFileSync(mark, state);
  say(`${name}: ${Math.round((Date.now() - begin) / 1000)} s`);
}
