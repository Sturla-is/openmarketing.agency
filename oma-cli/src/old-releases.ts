import { chmodSync, lstatSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { removeTree } from './native-backup';
import { progress } from './progress';
import { bundledConsoleRef, imageRepository, sessionImageTag } from './release';

const removing = '.removing-';

/** Remove what a killed download or unpacking left behind, up to several GB each time. Caller holds the installation lock. */
export function removeInterruptedDownloads(oma: string) {
  const runtime = join(oma, 'agent-runtime');
  for (const name of readdirSync(runtime)) {
    if (name.startsWith('.release-') && lstatSync(join(runtime, name)).isDirectory()) removeTree(join(runtime, name));
  }
}

/**
 * Remove the releases that upgrades left behind (about 2 GiB each), with their Console images. The ones to `keep` stay,
 * and so does a release that the Agent's data still uses: `inUse` names those. Caller holds the installation lock.
 */
export async function removeOldReleases(oma: string, keep: readonly string[], {
  inUse, removeImage,
}: { inUse(versions: string[]): Promise<Record<string, string>>; removeImage(ref: string): unknown }) {
  const releases = join(oma, 'agent-runtime', 'releases');
  const folders = readdirSync(releases).filter(name => lstatSync(join(releases, name)).isDirectory());
  // An interrupted removal leaves the first kind, and an interrupted unpacking the second.
  for (const name of folders.filter(name => name.startsWith(removing) || name.startsWith('.release-'))) removeTree(join(releases, name));
  const old = folders.filter(name => /^\d+\.\d+\.\d+$/.test(name) && !keep.includes(name));
  if (!old.length) return [];
  const used = await inUse(old);
  for (const [version, reason] of Object.entries(used)) progress(`Kept OMA ${version}, which is still used by ${reason}`);
  const unused = old.filter(version => !Object.hasOwn(used, version));
  for (const version of unused) {
    progress(`Removing OMA ${version}, which is no longer used`);
    for (const ref of [bundledConsoleRef(version), `${imageRepository}/oma-console:v${version}`]) {
      try { removeImage(ref); } catch { /* Not on this host, or in use. */ }
    }
    // Never leave half a release under its own name. Some filesystems don't rename a read-only folder.
    const folder = join(releases, version), leftover = join(releases, `${removing}${version}`);
    chmodSync(folder, 0o755);
    renameSync(folder, leftover);
    removeTree(leftover);
  }
  return unused;
}

/**
 * Let go of the session images of releases that are gone; run it after removeOldReleases. Only this installation's own
 * tags go: Docker deletes an image with its last tag, so one that another installation uses stays.
 */
export function removeOldSessionImages(oma: string, keep: readonly string[], docker: (args: string[]) => string) {
  return removeSessionImages(oma, docker, [...keep, ...readdirSync(join(oma, 'agent-runtime', 'releases'))]);
}

/** Let go of every session image of this installation but those of the releases to *keep*. */
export function removeSessionImages(oma: string, docker: (args: string[]) => string, keep: readonly string[] = []) {
  const kept = new Set(keep);
  const prefix = sessionImageTag(oma, '0.0.0').slice(0, -'0.0.0'.length);
  const old = docker(['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}', '--filter', `reference=${prefix}*`])
    .split('\n').filter(tag => tag.startsWith(prefix) && !kept.has(tag.slice(prefix.length)));
  return old.filter(tag => {
    try { docker(['image', 'rm', tag]); return true; } catch { return false; /* A session still runs in it; the next upgrade tries again. */ }
  });
}
