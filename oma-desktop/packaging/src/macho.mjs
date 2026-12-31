/** Reads what a Mac program file needs, without Apple's developer tools: its processors, lowest macOS and signature. */
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const THIN = 0xfeedfacf, FAT = 0xcafebabe, FAT64 = 0xcafebabf;
const PROCESSOR = { 0x0100000c: 'arm64', 0x01000007: 'x86_64' };
const version = n => `${n >>> 16}.${(n >>> 8) & 255}${n & 255 ? `.${n & 255}` : ''}`;

function slice(fd, at) {
  const head = Buffer.alloc(32);
  if (readSync(fd, head, 0, 32, at) < 32 || head.readUInt32LE(0) !== THIN) return null;
  const commands = Buffer.alloc(head.readUInt32LE(20));
  readSync(fd, commands, 0, commands.length, at + 32);
  const found = { arch: PROCESSOR[head.readUInt32LE(4)] ?? 'other', minimum: null, signed: false };
  for (let i = 0, p = 0; i < head.readUInt32LE(16) && p + 8 <= commands.length; i++) {
    const kind = commands.readUInt32LE(p), size = commands.readUInt32LE(p + 4);
    if (kind === 0x32 && commands.readUInt32LE(p + 8) === 1) found.minimum = version(commands.readUInt32LE(p + 12)); // LC_BUILD_VERSION for macOS: a library can have one for Mac Catalyst too
    if (kind === 0x24) found.minimum = version(commands.readUInt32LE(p + 8)); // LC_VERSION_MIN_MACOSX
    if (kind === 0x1d) found.signed = true; // LC_CODE_SIGNATURE
    if (size < 8) break;
    p += size;
  }
  return found;
}

/** One entry for each processor in the file, or null when it is not a Mac program. */
export function machO(file) {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(8);
    if (readSync(fd, head, 0, 8, 0) < 8) return null;
    if (head.readUInt32LE(0) === THIN) return [slice(fd, 0)].filter(Boolean);
    const magic = head.readUInt32BE(0), count = head.readUInt32BE(4);
    if (magic !== FAT && magic !== FAT64 || count > 8) return null; // a Java class has the same first bytes, and a higher number
    const wide = magic === FAT64, step = wide ? 32 : 20, table = Buffer.alloc(count * step);
    readSync(fd, table, 0, table.length, 8);
    const parts = Array.from({ length: count }, (_, i) =>
      slice(fd, wide ? Number(table.readBigUInt64BE(i * step + 8)) : table.readUInt32BE(i * step + 8))).filter(Boolean);
    return parts.length ? parts : null;
  } finally { closeSync(fd); }
}

export function* files(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

/** Every Mac program below a folder: {file, parts, executable}. Links are left out, their targets are listed. */
export function programs(folder) {
  const all = [];
  for (const file of files(folder)) {
    const parts = machO(file);
    if (parts) all.push({ file, parts, executable: Boolean(lstatSync(file).mode & 0o111) });
  }
  return all;
}

export const newer = (a, b) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number)), at = [0, 1, 2].find(i => (x[i] ?? 0) !== (y[i] ?? 0));
  return at !== undefined && (x[at] ?? 0) > (y[at] ?? 0);
};
