/** Is what the app ships really what its revision has? For files that would be missed only in the middle of an agent's work. */
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { run } from './files.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
/** Folder in the source: folder in the payload. */
const FOLDERS = { 'oma-agent/plugins/oma_session_sandbox/desktop': 'agent/oma-agent/plugins/oma_session_sandbox/desktop',
  'oma/images/session/bin': 'session/bin', 'oma/images/session/lib': 'session/lib' };
/** Programs that agents' commands need and that the agent itself doesn't bring. Without FFprobe no video renders. */
const TOOLS = ['chrome-headless-shell', 'git', 'ffprobe'];

/** The files of `listing` (git ls-tree -r) under `from` that `folder` doesn't have, or not with the same bytes. */
export function differences(listing, from, folder) {
  return listing.split('\n').flatMap(line => {
    const [, hash, path] = /^\d+ blob (\w+)\t(.+)$/.exec(line) ?? [];
    if (!path?.startsWith(`${from}/`)) return [];
    const file = join(folder, path.slice(from.length + 1));
    if (!existsSync(file)) return [`${path} is missing`];
    const bytes = readFileSync(file);
    return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === hash ? [] : [`${path} is another one`];
  });
}

/** Compares the sandbox part and the session files with the revision that the payload names, and the sandbox with its pin. */
export async function checkShipped(payload) {
  const info = json(join(payload, 'payload.json')), listing = await run('/usr/bin/git', ['-C', here, 'ls-tree', '-r', '--full-tree', info.revision, ...Object.keys(FOLDERS)]);
  const wrong = Object.entries(FOLDERS).flatMap(([from, to]) => listing.includes(`\t${from}/`) ? differences(listing, from, join(payload, to)) : [`${from} has no files in ${info.revision}`]);
  const pin = json(join(here, 'sandbox-runtime', 'package-lock.json')).packages['node_modules/@anthropic-ai/sandbox-runtime'].version;
  const { version } = json(join(payload, info.sandboxRuntime, 'package.json'));
  const [, wanted] = /^RUNTIME_VERSION = "(.+)"$/m.exec(readFileSync(join(payload, FOLDERS['oma-agent/plugins/oma_session_sandbox/desktop'], 'seatbelt.py'), 'utf8')) ?? [];
  if (version !== pin || version !== wanted) wrong.push(`the sandbox is ${version}, the pin is ${pin}, and the agent wants ${wanted}`);
  if (wrong.length) throw new Error(wrong.join('\n'));
  return `${listing.trim().split('\n').length} files, sandbox-runtime ${version}`;
}

/** Where OMA_DESKTOP_TOOLS (`folders`) has each program that agents' commands need. */
export function findTools(folders) {
  return Object.fromEntries(TOOLS.map(name => {
    const file = folders.split(delimiter).flatMap(folder => [join(folder, name), join(folder, 'bin', name)]).find(path => existsSync(path));
    if (!file) throw new Error(`OMA_DESKTOP_TOOLS has no ${name}: ${folders}`);
    accessSync(file, constants.X_OK);
    return [name, file];
  }));
}
