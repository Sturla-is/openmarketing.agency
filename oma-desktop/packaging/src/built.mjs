/** Which DMG the last build finished. A build takes this note away first, so an older DMG is never taken for the new one. */
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { sha256 } from './files.mjs';

const note = build => join(build, 'dmg.json');

export const forgetBuilt = build => rmSync(note(build), { force: true });

/** The DMG in `dist` that was made after `since`, by the end of its name. One that was there before is never taken for it. */
export function madeDmg(dist, ending, since) {
  const there = existsSync(dist) ? readdirSync(dist) : [], name = there.find(name => name.endsWith(ending) && statSync(join(dist, name)).mtimeMs >= since);
  if (!name) throw new Error(`The build made no new DMG with a name that ends with ${ending}. In ${dist}: ${there.join(', ') || 'nothing'}.`);
  return join(dist, name);
}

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
