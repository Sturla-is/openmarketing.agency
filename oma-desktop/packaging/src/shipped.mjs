/** Is what the app ships really what its revision has? For files that would be missed only in the middle of an agent's work. */
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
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

/** Which of the `paths` from the top of the repository `revision` doesn't have. `folder` is any folder in it. */
export async function missingFrom(folder, revision, paths) {
  const there = (await run('git', ['ls-tree', '-z', '--name-only', '--full-tree', revision, '--', ...paths], { cwd: folder })).split('\0');
  return paths.filter(path => !there.includes(path));
}

/** The files in `folder` that are not the ones of `revision`, also when they aren't committed: the build's own scripts and lists come from there. */
export async function otherFiles(folder, revision) {
  const git = async (...args) => (await run('git', args, { cwd: folder })).split('\0').filter(Boolean);
  return [...await git('diff', '-z', '--name-only', '--relative', revision, '--', '.'), ...await git('ls-files', '-z', '--others', '--exclude-standard')];
}

/** The files of `listing` (git ls-tree -r -z) under `from` that `folder` doesn't have, or not with the same bytes, or that can't run any more. */
export function differences(listing, from, folder) {
  return listing.split('\0').flatMap(line => {
    const [, mode, hash, path] = /^(\d+) blob (\w+)\t(.+)$/s.exec(line) ?? [];
    if (!path?.startsWith(`${from}/`)) return [];
    const file = join(folder, path.slice(from.length + 1)), state = lstatSync(file, { throwIfNoEntry: false }), link = state?.isSymbolicLink();
    if (!state) return [`${path} is missing`];
    if (mode === '100755' && !(state.mode & 0o111)) return [`${path} can't run: it isn't executable`];
    const bytes = link ? Buffer.from(readlinkSync(file)) : readFileSync(file); // git keeps where a link goes
    return link === (mode === '120000') && createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === hash ? [] : [`${path} is another one`];
  });
}

/** Compares the sandbox part and the session files with the revision that the payload names, and the sandbox with its pin. */
export async function checkShipped(payload) {
  const info = json(join(payload, 'payload.json')), listing = await run('/usr/bin/git', ['-C', here, 'ls-tree', '-r', '-z', '--full-tree', info.revision, ...Object.keys(FOLDERS)]);
  const wrong = Object.entries(FOLDERS).flatMap(([from, to]) => listing.includes(`\t${from}/`) ? differences(listing, from, join(payload, to)) : [`${from} has no files in ${info.revision}`]);
  const pin = json(join(here, 'sandbox-runtime', 'package-lock.json')).packages['node_modules/@anthropic-ai/sandbox-runtime'].version;
  const { version } = json(join(payload, info.sandboxRuntime, 'package.json'));
  const [, wanted] = /^RUNTIME_VERSION = "(.+)"$/m.exec(readFileSync(join(payload, FOLDERS['oma-agent/plugins/oma_session_sandbox/desktop'], 'seatbelt.py'), 'utf8')) ?? [];
  if (version !== pin || version !== wanted) wrong.push(`the sandbox is ${version}, the pin is ${pin}, and the agent wants ${wanted}`);
  if (wrong.length) throw new Error(wrong.join('\n'));
  return `${listing.split('\0').filter(Boolean).length} files, sandbox-runtime ${version}`;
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
