/** Downloads with a checksum, unpacking and running a program. Used by the build and by the app's first start. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/**
 * Fetches `pin` ({url, sha256, size}) to `file` and checks it. A part that is already there is continued, so a lost
 * connection costs nothing. A file with another checksum is removed and never used.
 */
export async function download(pin, file, { onProgress = () => {}, signal, fetcher = fetch } = {}) {
  if (existsSync(file) && await sha256(file) === pin.sha256) return file;
  mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.${pin.sha256.slice(0, 12)}.part`; // the start of another version is never continued
  let have = existsSync(part) ? statSync(part).size : 0;
  if (have >= pin.size) {
    if (have === pin.size && await sha256(part) === pin.sha256) { renameSync(part, file); return file; } // cut off just after the last byte
    rmSync(part, { force: true });
    have = 0;
  }
  const reply = await fetcher(pin.url, { headers: have ? { range: `bytes=${have}-` } : {}, redirect: 'follow', signal });
  if (!reply.ok || !reply.body) throw new Error(`${basename(file)}: the server answered ${reply.status}.`);
  if (reply.status !== 206) have = 0; // it sends the whole file
  let done = have;
  await pipeline(Readable.fromWeb(reply.body), new Transform({
    transform(chunk, _, next) { done += chunk.length; onProgress(done, pin.size); next(null, chunk); },
  }), createWriteStream(part, { flags: have ? 'a' : 'w' }));
  const got = await sha256(part);
  if (got !== pin.sha256) {
    rmSync(part, { force: true });
    throw new Error(`${basename(file)} is not the expected file (checksum ${got}). It was removed.`);
  }
  renameSync(part, file);
  return file;
}

/**
 * Runs a program with the arguments as given (no shell). Resolves with its output, without what it wrote to stderr; an error
 * has the end of both, in the order in which they came.
 */
export function run(program, args, { onOutput = () => {}, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, ...options });
    let output = '', all = '';
    child.stdout.setEncoding('utf8').on('data', text => { output += text; });
    for (const stream of [child.stdout, child.stderr.setEncoding('utf8')]) stream.on('data', text => { all = (all + text).slice(-2000); onOutput(text); });
    child.on('error', reject);
    child.on('close', (code, signal) => code === 0 ? resolve(output) : reject(Object.assign(new Error(`${basename(program)} ${args[0] ?? ''} ended with ${code ?? signal}:\n${all}`), { code: code ?? signal })));
  });
}

/** Unpacks a .tar.gz or .zip into a new folder. The system's own `tar` reads both, on macOS and on Windows. */
export async function unpack(archive, folder, only = []) {
  mkdirSync(folder, { recursive: true });
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar';
  await run(tar, ['-xf', archive, '-C', folder, ...only]);
}
