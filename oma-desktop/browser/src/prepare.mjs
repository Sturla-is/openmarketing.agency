/**
 * What must be in an unpacked Camoufox folder before it starts, because the browser itself may not write there: a link
 * that Camofox looks for, a setting, OMA's name, and the ad blocker. Safe to run again.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// uBlock Origin, which Camoufox loads from this folder. Its own setup takes the newest one; this one is checked.
const BLOCKER = ['https://addons.mozilla.org/firefox/downloads/file/5456990/ublock_origin-1.78.2.xpi',
  '8e2ab7a53250b3543318fe5bf98c5017333296b5d24d6070add67142818d10fe'];

/** Downloads a zip file, checks it, and puts what is in it at `folder`: whole, or not at all. */
export async function unpack(url, sum, folder, minutes = 30) {
  mkdirSync(dirname(folder), { recursive: true });
  const work = mkdtempSync(`${folder}-`), file = join(work, 'file.zip'), unpacked = join(work, 'unpacked');
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(minutes * 60_000) });
    if (!response.ok) throw new Error(`${url} could not be downloaded (${response.status}).`);
    const hash = createHash('sha256');
    await pipeline(Readable.fromWeb(response.body), new Transform({ transform(part, _, next) { hash.update(part); next(null, part); } }), createWriteStream(file));
    if (hash.digest('hex') !== sum) throw new Error(`${url} is not the expected file.`);
    mkdirSync(unpacked);
    execFileSync('tar', ['-xf', file, '-C', unpacked]); // macOS and Windows both have it, and it reads zip files
    rmSync(folder, { recursive: true, force: true });
    renameSync(unpacked, folder);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// On a Mac the program that draws windows for the browser insists on a sandbox of its own, which can't start inside ours
// (platform/darwin.mjs). Each window waited 30 seconds for it. The browser reads no other settings this early.
const DRAWS_ITSELF = 'pref("layers.gpu-process.enabled", false);';

// What a person reads in the Dock and the menu bar. The browser's signature covers its programs only, not these files.
const NAME = 'OMA Browser';

function change(file, encoding, from, to) {
  if (!existsSync(file)) return;
  const old = readFileSync(file, encoding), now = old.replace(from, to);
  if (now !== old) writeFileSync(file, now, encoding);
}

export async function completeBrowser(folder) {
  const app = join(folder, 'Camoufox.app', 'Contents'), beside = join(app, 'MacOS', 'properties.json');
  if (existsSync(app) && !existsSync(beside)) symlinkSync(join('..', 'Resources', 'properties.json'), beside);
  const early = join(app, 'Resources', 'camoufox.cfg');
  if (existsSync(early) && !readFileSync(early, 'utf8').includes(DRAWS_ITSELF)) appendFileSync(early, `\n${DRAWS_ITSELF}\n`);
  change(join(app, 'Info.plist'), 'utf8', /(<key>CFBundleName<\/key>\s*<string>)[^<]*/, `$1${NAME}`);
  change(join(app, 'Resources', 'en.lproj', 'InfoPlist.strings'), 'utf16le', /(CFBundleName\s*=\s*")[^"]*/, `$1${NAME}`);
  // Where Camoufox looks (`getPath` in camoufox-js): on a Mac inside the app.
  const blocker = join(existsSync(app) ? join(app, 'Resources') : folder, 'addons', 'UBO');
  if (!existsSync(join(blocker, 'manifest.json'))) await unpack(...BLOCKER, blocker, 0.5);
}
