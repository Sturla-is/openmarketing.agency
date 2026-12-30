/** Where a test build finds its keys: a file in the home folder, named from there, so that no name of a person gets into the app. */
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export function testKeysFile(path, home = homedir()) {
  const elsewhere = /^~(?!\/)/.test(path); // `~` alone, or the home folder of somebody else
  const inside = relative(home, isAbsolute(path) ? path : resolve(join(home, path.replace(/^~\//, ''))));
  if (elsewhere || !inside || inside === '..' || inside.startsWith(`..${sep}`)) throw new Error('--test-keys needs a file in your home folder.');
  return inside;
}
