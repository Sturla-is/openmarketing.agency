/**
 * What the build put beside the app (`payload.json` lists it), and OMA's own copy of the two parts that write beside their
 * programs while they run: the agent and the Console. Nothing may write inside a signed app. On a Mac's disk a copy shares the
 * original's space, so it takes seconds.
 */
import { createHash } from 'node:crypto';
import { constants, existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJson } from '../shared/files';
import type { Layout } from '../shared/layout';

/** Paths in the payload. A development payload (scripts/stage.mjs) has only the first three. */
type Listed = { agent: string; console: string; node: string; path?: string; sandboxRuntime?: string; ca?: string;
  /** What a session of an agent finds beside its tools, and folders with more programs for it. */
  sessionFiles?: string; tools?: string[];
  /** The agents' browser: its starter and its server. */
  browser?: string; camofox?: string };
export type Payload = { root: string; helper: string } & Listed;

/** `start/first-start.mjs` of the packaging part: it downloads the browsers and says which settings OMA's processes need. */
type Prepare = (options: { payload: string; data: string; onProgress(progress: { step: string; done: number }): void; signal: AbortSignal }) =>
  Promise<{ env: Record<string, string> }>;

export function openPayload(root: string): Payload {
  const listed = readJson<Partial<Listed>>(join(root, 'payload.json'), {});
  if (!listed.agent || !listed.console || !listed.node) throw new Error(`There is no payload in ${root}.`);
  const at = (path?: string) => path && join(root, path);
  return { root, agent: join(root, listed.agent), console: join(root, listed.console), node: join(root, listed.node),
    path: at(listed.path), sandboxRuntime: at(listed.sandboxRuntime), ca: at(listed.ca), sessionFiles: at(listed.sessionFiles),
    tools: listed.tools?.map(folder => join(root, folder)), browser: at(listed.browser), camofox: at(listed.camofox),
    helper: join(root, 'helper', process.platform === 'win32' ? 'oma-helper.exe' : 'oma-helper') };
}

export function versionOf({ agent, console }: Payload) {
  const hash = createHash('sha256');
  for (const path of [join(agent, 'manifest.json'), join(agent, 'oma-source-revision'), join(console, '.next', 'BUILD_ID')]) {
    hash.update(readFileSync(path)).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

async function copyOnce(from: string, to: string) {
  if (existsSync(to)) return;
  const half = `${to}.new`; // A copy that a crash cut off is made again.
  await rm(half, { recursive: true, force: true });
  await cp(from, half, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  await rename(half, to);
}

export async function installCopies(payload: Payload, at: Layout) {
  const version = versionOf(payload), agentDir = join(at.agentReleases, version), consoleDir = join(at.consoleReleases, version);
  for (const folder of [at.agentReleases, at.consoleReleases]) await mkdir(folder, { recursive: true, mode: 0o700 });
  await Promise.all([copyOnce(payload.agent, agentDir), copyOnce(payload.console, consoleDir)]);
  return { agentDir, consoleDir };
}

/** After an update runs: the copies of other versions, and what a cut-off copy left. */
export async function forgetOldCopies(copies: { agentDir: string; consoleDir: string }) {
  for (const now of Object.values({ agent: copies.agentDir, console: copies.consoleDir })) {
    for (const name of await readdir(dirname(now))) {
      if (/^[0-9a-f]{16}(\.new)?$/.test(name) && name !== basename(now)) await rm(join(dirname(now), name), { recursive: true, force: true });
    }
  }
}

/** The settings the payload's programs need. Without the packaging part's step, only the tools and the system's programs. */
export async function payloadSettings(payload: Payload, dir: string, signal: AbortSignal, onProgress: (done: number) => void): Promise<Record<string, string>> {
  const step = join(payload.root, 'start', 'first-start.mjs');
  const settings: Record<string, string> = {
    PATH: [payload.path ?? join(payload.node, '..'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
    ...(payload.ca && { OMA_DESKTOP_CA_FILE: payload.ca }),
    ...(payload.sessionFiles && { OMA_DESKTOP_SESSION_FILES: payload.sessionFiles }),
    ...(payload.tools && { OMA_DESKTOP_TOOLS: payload.tools.join(delimiter) }),
    ...(payload.camofox && { OMA_DESKTOP_CAMOFOX: payload.camofox }),
  };
  if (!existsSync(step)) return settings;
  const { prepare } = await import(pathToFileURL(step).href) as { prepare: Prepare };
  return { ...settings, ...(await prepare({ payload: payload.root, data: dir, signal, onProgress: ({ done }) => onProgress(done) })).env };
}
