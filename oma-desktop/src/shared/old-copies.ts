/** The copies of the agent and the Console that updates left behind (`src/main/payload.ts` makes one for each version). */
import { readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

/**
 * Only once a new version runs. The agent's data can name the version that it was made with, such as a Python environment of a skill. So
 * `inUse` asks the agent, as the server version does before it removes a release, and without its answer every version of the agent stays.
 */
export async function forgetOldCopies({ agentDir, consoleDir }: { agentDir: string; consoleDir: string },
  inUse: (versions: string[]) => Promise<Record<string, string>>, log: (text: string) => void) {
  /** Never half a copy under its own name: what is cut off here goes next time, as a half copy does. */
  async function remove(path: string) {
    const half = path.endsWith('.new') ? path : `${path}.new`;
    if (half !== path) {
      await rm(half, { recursive: true, force: true });
      await rename(path, half);
    }
    await rm(half, { recursive: true, force: true });
  }
  const old: string[] = [];
  for (const now of [consoleDir, agentDir]) {
    for (const name of await readdir(dirname(now))) {
      if (!/^[0-9a-f]{16}(\.new)?$/.test(name) || name === basename(now)) continue;
      if (now === agentDir && !name.endsWith('.new')) old.push(name);
      else await remove(join(dirname(now), name));
    }
  }
  if (!old.length) return;
  const used = await inUse(old);
  for (const version of old) {
    if (Object.hasOwn(used, version)) log(`Kept the agent's version ${version}, which is still used by ${used[version]}.`);
    else await remove(join(dirname(agentDir), version));
  }
}
