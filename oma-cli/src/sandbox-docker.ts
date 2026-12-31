// What the session sandbox asks of Docker: the checks before it is turned on, and the cleanup after a stop.
import { randomBytes, randomInt } from 'node:crypto';
import { chownSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HELPER_IMAGE } from './app-manager/docker/images';
import { dockerMemoryQuery } from './native-compose';
import { nativeCallerIdentity, verifyInstallDockerAccess, type NativeAgentIdentity } from './native-agent';
import type { NativeDockerPin } from './native-docker';
import { warning } from './progress';

export type SandboxDocker = { binary: string; env: NodeJS.ProcessEnv };

const minimumDocker = 28; // the first with isolated gateways; older ones accept the option on Linux and stay open
const gib = 1024 ** 3;
const sessionRoom = gib; // what sessions need to work in; the download of the image has a check of its own

async function ask(docker: SandboxDocker, args: string[], timeout = 20_000) {
  const job = Bun.spawn([docker.binary, ...args], { env: docker.env, stdio: ['ignore', 'pipe', 'pipe'], timeout, killSignal: 'SIGKILL' });
  const [output, error, code] = await Promise.all([new Response(job.stdout).text(), new Response(job.stderr).text(), job.exited]);
  if (code !== 0) throw new Error(error.trim().slice(0, 500) || `docker ${args[0]} did not answer`);
  return output.trim();
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
const mount = (source: string, target: string, write = false) =>
  ['type=bind', `src=${source}`, `dst=${target}`, ...(write ? [] : ['readonly'])].map(field => /[",]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field).join(',');

async function checkEngine(docker: SandboxDocker) {
  let version: string;
  try { version = await ask(docker, ['version', '--format', '{{.Server.Version}}']); }
  catch (error) { throw new Error(`Docker can't be reached. Start Docker and try again. (${reason(error)})`); }
  if (!(Number(version.split('.')[0]) >= minimumDocker)) {
    throw new Error(`Docker ${version} is too old for the sandbox. Update Docker to version ${minimumDocker} or newer.`);
  }
}

/** The memory Docker's containers can use together, in MB. */
export async function dockerMemoryMb(docker: SandboxDocker) {
  await checkEngine(docker);
  return Math.floor(Number(await ask(docker, dockerMemoryQuery)) / 1024 ** 2) || undefined;
}

/** False when the image isn't on this computer. Docker must be running, or the answer means nothing. */
const hasImage = (docker: SandboxDocker, ref: string) => ask(docker, ['image', 'inspect', '--format', '{{.Id}}', ref]).then(() => true, () => false);

/** What stops sessions from getting a container right now, in plain words. *network* also tries a session's network. */
export async function sandboxProblem(docker: SandboxDocker, image: string, network = false): Promise<string | undefined> {
  try {
    await checkEngine(docker);
    if (!(await hasImage(docker, image))) return `The session image ${image} is not on this computer. Run oma sandbox enable.`;
    if (network) return await openNetwork(docker, image);
  } catch (error) { return reason(error); }
}

/** As oma-agent/plugins/oma_session_sandbox/container.py: Docker's own address ranges run out after about 30 networks. */
async function createNetwork(docker: SandboxDocker, name: string) {
  for (let tries = 5; ; tries--) {
    const subnet = `10.213.${randomInt(256)}.${randomInt(32) * 8}/29`;
    try { return await ask(docker, ['network', 'create', '--driver', 'macvlan', '--internal', '--ipv6=false', '--subnet', subnet, name]); }
    catch (error) { if (!tries || !/overlap/i.test(reason(error))) throw error; }
  }
}

const keepFilter = "echo 'net.ipv4.conf.all.rp_filter = 2' | sudo tee /etc/sysctl.d/90-oma.conf && sudo sysctl -p /etc/sysctl.d/90-oma.conf";

/**
 * Why a session could reach this computer, or nothing when it can't. Sessions get a macvlan, which no packet leaves. Where
 * Docker's kernel has none they get a bridge, and that is closed only when the computer drops packets from addresses it has
 * no route to. Throws when Docker fails for another reason. *image* must be local.
 */
export async function openNetwork(docker: SandboxDocker, image: string): Promise<string | undefined> {
  const run = ['run', '--rm', '--pull', 'never', '--cap-drop', 'ALL', '--network'], name = `oma-check-${randomBytes(6).toString('hex')}`;
  try {
    await createNetwork(docker, name);
    await ask(docker, [...run, name, '--entrypoint', 'true', image], 60_000);
    return;
  } catch (error) {
    if (!/not supported/i.test(reason(error))) throw new Error(`Docker could not make a network for a session. (${reason(error)})`);
  } finally { await ask(docker, ['network', 'rm', name]).catch(() => {}); }
  const values = await ask(docker, [...run, 'host', '--entrypoint', 'cat', image, ...['all', 'default'].map(of => `/proc/sys/net/ipv4/conf/${of}/rp_filter`)], 60_000);
  if (values.split(/\s+/).some(value => Number(value) > 0)) return;
  return `The kernel Docker uses has no macvlan and its setting net.ipv4.conf.all.rp_filter is 0, so agent commands could send data to services on this computer. Run this${
    process.platform === 'darwin' ? " in Docker's virtual machine (with Colima: colima ssh)" : ''}, then try again: ${keepFilter}`;
}

// Says which folder on the way to $0 is closed to the agent account, or proves that it can write there.
const tryFolder = 'd="$0"; c=; while [ "$d" != / ]; do d=$(dirname "$d"); [ -x "$d" ] || c="$d"; done; [ -z "$c" ] || { echo "closed $c"; exit 0; }; echo ok > "$0/file"';

/** Gives a container a new folder of *oma* as the launcher does, and has the agent account write there. */
export async function checkSandboxMount(docker: SandboxDocker, image: string, oma: string, { uid, gid }: { uid: number; gid: number }) {
  const folder = mkdtempSync(join(realpathSync(oma), 'sandbox-check-'));
  try {
    const made = lstatSync(folder);
    if (made.uid !== uid || made.gid !== gid) chownSync(folder, uid, gid);
    let said: string;
    try {
      said = await ask(docker, ['run', '--rm', '--pull', 'never', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
        '--user', `${uid}:${gid}`, '--mount', mount(folder, folder, true), '--entrypoint', 'sh', image, '-c', tryFolder, folder], 60_000);
    } catch (error) { throw new Error(`The agent account can't write to OMA's folders from a container. (${reason(error)})`); }
    if (said.startsWith('closed ')) {
      throw new Error(`In the session image the agent account can't get through ${said.slice(7)}, and OMA's folders are below it. Run oma upgrade and try again, or install OMA in another folder, such as /opt/oma.`);
    }
    if (!lstatSync(join(folder, 'file'), { throwIfNoEntry: false })?.isFile() || readFileSync(join(folder, 'file'), 'utf8') !== 'ok\n') {
      throw new Error(`What a container writes to ${oma} doesn't arrive there. Add that folder to the folders Docker shares, then try again.`);
    }
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

export async function requireBuiltImage(docker: SandboxDocker, image: string) {
  await checkEngine(docker);
  if (!(await hasImage(docker, image))) throw new Error(`The session image ${image} is not on this computer. Build it first: bash oma/build.sh session`);
}

/**
 * Checks that Docker can run sessions here. Nothing stays changed: `sharedFolder` is only looked at from a container, which
 * also shows how much disk Docker has. On macOS both belong to a virtual machine, so the host can't tell. The network of
 * the last check is removed again.
 */
export async function checkSandboxDocker(docker: SandboxDocker, sharedFolder: string) {
  await checkEngine(docker);
  let output: string;
  try {
    output = await ask(docker, ['run', '--rm', '--network', 'none', '--mount', mount(sharedFolder, '/shared'), '--entrypoint', 'sh', HELPER_IMAGE,
      '-c', 'ls -A /shared | head -n 1 | grep -q . && echo shared; df -Pk / | tail -n 1'], 120_000);
  } catch (error) {
    if (/bind source path does not exist|mounts denied/i.test(reason(error))) output = '';
    else throw new Error(`Docker could not run a test container. (${reason(error)})`);
  }
  const lines = output.split('\n');
  if (lines[0] !== 'shared') throw new Error(`Docker does not share the folder ${sharedFolder} with containers. Add it to the folders Docker shares, then try again.`);
  const free = Number(lines.at(-1)!.trim().split(/\s+/)[3]) * 1024;
  if (!(free >= sessionRoom)) {
    throw new Error(`Docker has ${(free / gib).toFixed(1)} GB of free disk space. The sandbox needs at least ${sessionRoom / gib} GB. Free some space and try again.`);
  }
  const open = await openNetwork(docker, HELPER_IMAGE); // before the image is downloaded for nothing
  if (open) throw new Error(open);
}

const ofInstall = (install: string) => ['--filter', 'label=oma.sandbox=1', '--filter', `label=oma.install=${install}`];

export async function countSessions(docker: SandboxDocker, install: string) {
  return (await ask(docker, ['ps', '--quiet', ...ofInstall(install), '--filter', 'label=oma.part=session'])).split('\n').filter(Boolean).length;
}

/** Removes the containers and networks of this install's sessions; other installs keep theirs. A failure only warns. */
export async function removeSessionContainers(docker: SandboxDocker, install: string) {
  try {
    const containers = (await ask(docker, ['ps', '--all', '--quiet', ...ofInstall(install)])).split('\n').filter(Boolean);
    if (containers.length) await ask(docker, ['rm', '--force', '--volumes', ...containers], 60_000);
    const networks = (await ask(docker, ['network', 'ls', '--quiet', ...ofInstall(install)])).split('\n').filter(Boolean);
    if (networks.length) await ask(docker, ['network', 'rm', ...networks], 60_000);
  } catch (error) { warning(`Some session containers could not be removed; the next start tries again. (${reason(error)})`); }
}

/** Everything a computer needs for sessions. *getImage* downloads the session image or finds it, once Docker is known to be fit for it. */
export async function checkSandboxHost(docker: SandboxDocker & { pin: NativeDockerPin }, { oma, folder, identity, getImage }: {
  oma: string; folder: string; identity?: NativeAgentIdentity; getImage(): Promise<string>;
}) {
  await checkSandboxDocker(docker, folder);
  if (process.geteuid?.() === 0 && identity) await verifyInstallDockerAccess(identity, docker.pin);
  await checkSandboxMount(docker, await getImage(), oma, identity ?? nativeCallerIdentity());
}
