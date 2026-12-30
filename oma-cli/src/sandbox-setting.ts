// Host-owned switch: with it on, every command an agent runs gets a container of its session. The supervisor reads it when
// it starts, so a change applies at the next restart. Unlike the Maintenance switch, a setting that can't be read is an
// error and never "off": agents must not go back to running commands on the host because a file is damaged.
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writeJson } from './app-manager/core/fs';

const name = 'session-sandbox.json';
/** The least a session can work with: its shared memory counts too, and may take 1 GB. */
export const leastMemoryMb = 1536;
const schema = z.strictObject({ enabled: z.boolean().optional(), memory_mb: z.number().int().min(leastMemoryMb).optional() });
export type SandboxSetting = z.infer<typeof schema>;

function assertFolder(oma: string) {
  const info = lstatSync(oma, { throwIfNoEntry: false });
  if (!info?.isDirectory() || info.uid !== process.geteuid?.() || info.mode & 0o022) {
    throw new Error('The sandbox setting requires an operator-owned .oma directory.');
  }
}

/** Whether the owner ever changed a sandbox setting. */
export const hasSandboxSetting = (oma: string) => Boolean(lstatSync(join(oma, name), { throwIfNoEntry: false }));

/**
 * Without `enabled` the owner never chose: the sandbox is then on in every release that has one (`sandboxOn` in native-stack.ts).
 * Without `memory_mb` the launcher picks each container's memory limit.
 */
export function readSandboxSetting(oma: string): SandboxSetting {
  assertFolder(oma);
  let fd: number;
  try { fd = openSync(join(oma, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error('Cannot open the sandbox setting (.oma/session-sandbox.json).');
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.size > 1024) {
      throw new Error('Unsafe sandbox setting (.oma/session-sandbox.json).');
    }
    try { return schema.parse(JSON.parse(readFileSync(fd, 'utf8'))); }
    catch { throw new Error('Invalid sandbox setting (.oma/session-sandbox.json). Run oma sandbox enable or oma sandbox disable to write it again.'); }
  } finally { closeSync(fd); }
}

async function save(oma: string, setting: SandboxSetting) {
  if (Object.values(setting).every(value => value === undefined)) rmSync(join(oma, name), { force: true });
  else await writeJson(join(oma, name), setting, 0o600);
}

/** Also replaces a damaged setting. Without *enabled* the choice is forgotten, so the default counts again. */
export async function setSandboxEnabled(oma: string, enabled: boolean | undefined) {
  assertFolder(oma);
  let memory_mb: number | undefined;
  try { ({ memory_mb } = readSandboxSetting(oma)); } catch { /* Damaged: this choice replaces it. */ }
  await save(oma, { enabled, memory_mb });
  return { enabled };
}

/** Without *memory_mb* the default counts again. A damaged setting stays an error: it may have said "off". */
export async function setSandboxMemory(oma: string, memory_mb: number | undefined) {
  await save(oma, { ...readSandboxSetting(oma), memory_mb });
}
