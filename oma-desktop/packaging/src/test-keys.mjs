/** Where a test build finds its keys: a file in the home folder, named from there, so that no name of a person gets into the app. */
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export function testKeysFile(path, home = homedir()) {
  const elsewhere = /^~(?!\/)/.test(path); // `~` alone, or the home folder of somebody else
  const inside = relative(home, isAbsolute(path) ? path : resolve(join(home, path.replace(/^~\//, ''))));
  if (elsewhere || !inside || inside === '..' || inside.startsWith(`..${sep}`)) throw new Error('--test-keys needs a file in your home folder.');
  // The app has the same rule (key-source.ts). Without this, only its error page would tell.
  const file = join(home, inside), info = lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile()) throw new Error(`--test-keys: there is no file ${file}.`);
  if (info.mode & 0o077) throw new Error(`--test-keys: others can read ${file}. Use chmod 600 on it.`);
  return inside;
}
