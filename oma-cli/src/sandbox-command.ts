// `oma sandbox`: the owner's switch for running every agent command in a container of its session.
import { stackStatus } from './stack';
import { requireHostingInstallation } from './hosting-command';
import { inInstallationDirectory } from './installation-directory';
import { nativeCallerIdentity, verifyInstallDockerAccess } from './native-agent';
import { sandboxTarget, type SandboxStatus } from './native-stack';
import { progress, warning } from './progress';
import { runLong } from './docker';
import { pullSessionImage } from './release';
import { checkSandboxDocker, checkSandboxMount, requireBuiltImage } from './sandbox-docker';
import { setSandboxEnabled } from './sandbox-setting';
import { webhooksWithScripts } from './sandbox-webhooks';

export const sandboxHelp = `Usage: oma sandbox status|enable|disable [--output text|json]

With the sandbox on, every command, script and program an agent runs gets a container of its own chat or task. It can use
its work folders and the public web, but not your keys, OMA's data, Docker or other agents' containers. Default: off.

  enable    Check Docker, its network, disk space and the session image, download the image if needed, try it with one of
            OMA's folders, then turn the sandbox on
  disable   Turn it off; agent commands run directly on this computer again
  status    Show what is set, what runs now and any problem

A change applies when OMA starts the next time: oma restart agent.`;

/** The one or two sentences an owner reads, also in `oma status` and `oma doctor`. */
export function sandboxText({ enabled, active, sessions, problem }: SandboxStatus, running: boolean) {
  const lines = [enabled === active || !running
    ? enabled ? `Session sandbox: on. Agent commands run in containers${running ? '' : ' once OMA starts'}.${sessions === undefined ? '' : ` Running now: ${sessions}.`}`
      : 'Session sandbox: off. Agent commands run directly on this computer.'
    : enabled ? 'Session sandbox: turned on, but not used yet. Agent commands still run directly on this computer. Run oma restart agent.'
      : 'Session sandbox: turned off, but still used. Run oma restart agent.'];
  if (problem) lines.push(`Session sandbox problem: ${problem}`);
  return lines.join('\n');
}

export const agentRuns = (services: { name: string; state: string }[]) => services.some(({ name, state }) => name === 'agent' && state === 'running');

/** Every check comes before the first change, and a failed one leaves the setting as it was. */
async function enableSandbox(directory: string, oma: string) {
  progress('Checking Docker, disk space and the session image');
  const { docker, image, folder, release, identity } = sandboxTarget(directory);
  await checkSandboxDocker(docker, folder);
  if (process.geteuid?.() === 0 && identity) await verifyInstallDockerAccess(identity, docker.pin);
  if (release) await pullSessionImage(release, oma, { docker: args => docker.command(args), pull: ref => runLong(docker.binary, ['pull', ref], docker.env) });
  else await requireBuiltImage(docker, image);
  await checkSandboxMount(docker, image, oma, identity ?? nativeCallerIdentity());
  await setSandboxEnabled(oma, true);
  const routes = webhooksWithScripts(oma);
  if (routes.length) {
    warning(`Webhook scripts don't run while the sandbox is on, and these routes drop every event: ${routes.join(', ')}. Take the script out of each route, or turn the sandbox off again.`);
  }
}

export async function runSandbox(verb: 'status' | 'enable' | 'disable', directory: string) {
  const { oma } = requireHostingInstallation(directory);
  if (verb === 'enable') await enableSandbox(directory, oma);
  if (verb === 'disable') await setSandboxEnabled(oma, false);
  // As oma doctor, so this also answers while Docker is down.
  const status = await inInstallationDirectory(directory, () => stackStatus(true));
  const running = agentRuns(status.services);
  const sandbox = status.sandbox ?? { enabled: false, active: false };
  return { result: { ...sandbox, restart_needed: running && sandbox.enabled !== sandbox.active }, text: sandboxText(sandbox, running) };
}
