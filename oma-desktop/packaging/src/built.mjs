/** Which DMG the last build finished. A build takes this note away first, so an older DMG is never taken for the new one. */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { sha256 } from './files.mjs';

const note = build => join(build, 'dmg.json');

export const forgetBuilt = build => rmSync(note(build), { force: true });

export async function noteBuilt(build, file, revision) {
  const built = { name: basename(file), size: statSync(file).size, sha256: await sha256(file), revision };
  writeFileSync(note(build), JSON.stringify(built, null, 2));
  return built;
}

export async function builtDmg(build) {
  const { name, sha256: expected } = existsSync(note(build)) ? JSON.parse(readFileSync(note(build), 'utf8')) : {}, file = name && join(build, 'dist', name);
  if (!file || !existsSync(file)) throw new Error('There is no finished DMG. Start npm run build first, or name a DMG.');
  if (await sha256(file) !== expected) throw new Error(`${file} isn't the one that the last build made.`);
  return file;
}
