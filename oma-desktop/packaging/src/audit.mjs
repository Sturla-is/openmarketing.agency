/**
 * Lists every Mac program in a folder with its processors, lowest macOS and signature, and stops when one can't run
 * on the Macs the app is for.
 *
 *   node src/audit.mjs <folder>
 */
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { run } from './files.mjs';
import { newer, programs } from './macho.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const product = JSON.parse(readFileSync(join(here, 'product.json'), 'utf8'));

/** Python packages whose makers publish nothing for an older macOS. Only voice input uses them, which the app doesn't have. */
export const NEWER = { av: 'reads sound files for voice input', onnxruntime: 'runs speech models for voice input', pyopen_wakeword: 'listens for a wake word' };
const packageOf = file => /site-packages\/([^/]+)\//.exec(file)?.[1];

/** The lowest macOS of the part that Apple silicon runs, or null when it doesn't say. Another part counts only when there is none. */
export const minimumOf = parts => (parts.find(part => part.arch === 'arm64') ?? parts[0]).minimum;

/** Apple silicon runs no program without a signature that verifies, so each one is checked. */
export async function audit(folder) {
  const found = programs(folder).map(({ file, parts, executable }) => {
    return { file: relative(folder, file), executable, arches: parts.map(part => part.arch).join(' '), minimum: minimumOf(parts), arm: parts.some(part => part.arch === 'arm64'), signature: 'none' };
  });
  const waiting = found.filter(item => item.arm);
  await Promise.all(Array.from({ length: Math.min(6, cpus().length) }, async () => {
    for (let item; (item = waiting.pop());) {
      await run('/usr/bin/codesign', ['--verify', '--strict', '--ignore-resources', '--architecture', 'arm64', join(folder, item.file)]).then(() => { item.signature = 'verifies'; }, () => { item.signature = 'broken'; });
    }
  }));
  const problems = found.flatMap(item => {
    if (!item.arm) return packageOf(item.file) in NEWER || packageOf(item.file) === 'pvporcupine' ? [] : [`${item.file}: not for Apple silicon (${item.arches})`];
    if (item.signature !== 'verifies') return [`${item.file}: its signature is ${item.signature}`];
    if ((!item.minimum || newer(item.minimum, product.minimumMacOS)) && !(packageOf(item.file) in NEWER)) return [`${item.file}: needs macOS ${item.minimum ?? 'unknown'}`];
    return [];
  });
  return { found, problems };
}

const count = (found, key) => Object.entries(Object.groupBy(found, item => `${item[key]}`)).map(([name, items]) => `${name}: ${items.length}`).sort().join(', ');
export const summary = found => `${found.length} programs and libraries\nProcessors: ${count(found, 'arches')}\nLowest macOS: ${count(found, 'minimum')}\nSignature: ${count(found, 'signature')}`;
/** One line for each program, for a spreadsheet. */
export const table = found => `${['file\tprocessors\tlowest macOS\tsignature', ...found.map(i => `${i.file}\t${i.arches}\t${i.minimum}\t${i.signature}`).sort()].join('\n')}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { found, problems } = await audit(resolve(process.argv[2]));
  process.stdout.write(`${summary(found)}\n${problems.length ? `These can't be in the app:\n${problems.join('\n')}\n` : ''}`);
  process.exitCode = problems.length ? 1 : 0;
}
