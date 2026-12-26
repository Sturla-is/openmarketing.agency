// What the session sandbox asks of Docker: the checks before it is turned on, and the cleanup after a stop.
import { HELPER_IMAGE } from './app-manager/docker/images';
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
const mount = (source: string, target: string) =>
  ['type=bind', `src=${source}`, `dst=${target}`, 'readonly'].map(field => /[",]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field).join(',');

async function checkEngine(docker: SandboxDocker) {
  let version: string;
  try { version = await ask(docker, ['version', '--format', '{{.Server.Version}}']); }
  catch (error) { throw new Error(`Docker can't be reached. Start Docker and try again. (${reason(error)})`); }
  if (!(Number(version.split('.')[0]) >= minimumDocker)) {
    throw new Error(`Docker ${version} is too old for the sandbox. Update Docker to version ${minimumDocker} or newer.`);
  }
}

/** False when the image isn't on this computer. Docker must be running, or the answer means nothing. */
const hasImage = (docker: SandboxDocker, ref: string) => ask(docker, ['image', 'inspect', '--format', '{{.Id}}', ref]).then(() => true, () => false);

/** What stops sessions from getting a container right now, in plain words. */
export async function sandboxProblem(docker: SandboxDocker, image: string): Promise<string | undefined> {
  try { await checkEngine(docker); } catch (error) { return reason(error); }
  if (!(await hasImage(docker, image))) return `The session image ${image} is not on this computer. Run oma sandbox enable.`;
}

export async function requireBuiltImage(docker: SandboxDocker, image: string) {
  await checkEngine(docker);
  if (!(await hasImage(docker, image))) throw new Error(`The session image ${image} is not on this computer. Build it first: bash oma/build.sh session`);
}

/**
 * Checks that Docker can run sessions here. Nothing is changed: `sharedFolder` is only looked at from a container, which
 * also shows how much disk Docker has. On macOS both belong to a virtual machine, so the host can't tell.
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
