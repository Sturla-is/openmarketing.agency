// `oma sandbox`: the owner's switch for running every agent command in a container of its session, and what a container may use.
import { stackStatus } from './stack';
import { requireHostingInstallation } from './hosting-command';
import { inInstallationDirectory } from './installation-directory';
import { sandboxTarget, type SandboxStatus } from './native-stack';
import { progress, warning } from './progress';
import { runLong } from './docker';
import { pullSessionImage } from './release';
import { checkSandboxHost, dockerMemoryMb, requireBuiltImage } from './sandbox-docker';
import { leastMemoryMb, setSandboxEnabled, setSandboxMemory } from './sandbox-setting';
import { webhookNote } from './sandbox-webhooks';

export const sandboxHelp = `Usage: oma sandbox status|enable|disable [--output text|json]
       oma sandbox memory SIZE|default [--output text|json]

With the sandbox on, every command, script and program an agent runs gets a container of its own chat or task. It can use
its work folders and the public web, but not your keys, OMA's data, Docker or other agents' containers.
Default: on.

  enable    Check Docker, its network, disk space and the session image, download the image if needed, try it with one of
            OMA's folders, then turn the sandbox on
  disable   Turn it off; agent commands run directly on this computer again
  memory    Set how much memory each container may use, such as 6g or 3072m. It is a limit, not a reservation.
            default: 4 GB, but at most three quarters of what Docker has
  status    Show what is set, what runs now and any problem

A change applies when OMA starts the next time: oma restart agent.`;

const memoryText = (mb: number) => mb % 1024 ? `${mb} MB` : `${mb / 1024} GB`;

/** `6g`, `1.5GB` or `3072m` in MB. A plain number is refused, because it doesn't say which of them it is. */
export function parseMemory(size: string) {
  const [, number, unit] = /^(\d{1,7}(?:\.\d{1,3})?)([mg])b?$/i.exec(size) ?? [];
  if (!number || !unit) throw new Error(`Give the memory as a size such as 6g or 3072m, or as default. (${size})`);
  const mb = Math.round(Number(number) * (unit.toLowerCase() === 'g' ? 1024 : 1));
  if (mb < leastMemoryMb) throw new Error(`A session container needs at least ${memoryText(leastMemoryMb)} of memory.`);
  return mb;
}

/** The sentences an owner reads, also in `oma status` and `oma doctor`. */
export function sandboxText({ enabled, active, memory_mb, memory_waiting, sessions, problem }: SandboxStatus, running: boolean) {
  const lines = [enabled === active || !running
    ? enabled ? `Session sandbox: on. Agent commands run in containers${running ? '' : ' once OMA starts'}.${sessions === undefined ? '' : ` Running now: ${sessions}.`}`
      : 'Session sandbox: off. Agent commands run directly on this computer.'
    : enabled ? 'Session sandbox: turned on, but not used yet. Agent commands still run directly on this computer. Run oma restart agent.'
      : 'Session sandbox: turned off, but still used. Run oma restart agent.'];
  if (memory_mb || memory_waiting) lines.push(`Session memory: ${memory_mb ? `up to ${memoryText(memory_mb)}` : 'the default limit'} for each container${enabled ? '' : ', once the sandbox is on'}.${memory_waiting ? ' Not used yet. Run oma restart agent.' : ''}`);
  if (problem) lines.push(`Session sandbox problem: ${problem}`);
  return lines.join('\n');
}

export const agentRuns = (services: { name: string; state: string }[]) => services.some(({ name, state }) => name === 'agent' && state === 'running');

/** Every check comes before the first change, and a failed one leaves the setting as it was. */
export async function enableSandbox(directory: string, oma: string) {
  progress('Checking Docker, disk space and the session image');
  const { docker, image, folder, release, identity } = sandboxTarget(directory);
  await checkSandboxHost(docker, { oma, folder, identity, getImage: async () => {
    if (release) await pullSessionImage(release, oma, { docker: args => docker.command(args), pull: ref => runLong(docker.binary, ['pull', ref], docker.env) });
    else await requireBuiltImage(docker, image);
    return image;
  } });
  await setSandboxEnabled(oma, true);
  const note = webhookNote(oma);
  if (note) warning(note);
  return note;
}

async function setMemory(directory: string, oma: string, size: string) {
  if (size === 'default') return setSandboxMemory(oma, undefined);
  const mb = parseMemory(size), { docker, memoryLimit } = sandboxTarget(directory);
  if (!memoryLimit) throw new Error("This OMA release can't change the memory of session containers. Run oma upgrade first, or make dev-install in a checkout.");
  const most = await dockerMemoryMb(docker);
  if (most && mb > most) throw new Error(`Docker has ${most} MB of memory, less than ${memoryText(mb)}. Choose a smaller size, or give Docker more memory first.`);
  await setSandboxMemory(oma, mb);
}

export async function runSandbox(verb: 'status' | 'enable' | 'disable' | 'memory', directory: string, size?: string) {
  const { oma } = requireHostingInstallation(directory);
  if (verb === 'memory') await setMemory(directory, oma, size!);
  if (verb === 'enable') await enableSandbox(directory, oma);
  if (verb === 'disable') await setSandboxEnabled(oma, false);
  // As oma doctor, so this also answers while Docker is down.
  const status = await inInstallationDirectory(directory, () => stackStatus(true));
  const running = agentRuns(status.services);
  const sandbox = status.sandbox ?? { enabled: false, active: false };
  const { memory_waiting, ...shown } = sandbox;
  return { result: { ...shown, restart_needed: running && (sandbox.enabled !== sandbox.active || memory_waiting === true) }, text: sandboxText(sandbox, running) };
}
