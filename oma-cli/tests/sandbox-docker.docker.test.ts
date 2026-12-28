import { expect, test } from 'bun:test';
import { randomInt, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { HELPER_IMAGE } from '../src/app-manager/docker/images';
import { checkSandboxDocker, checkSandboxMount, countSessions, openNetwork, removeSessionContainers, sandboxProblem } from '../src/sandbox-docker';

const docker = { binary: Bun.which('docker') ?? 'docker', env: process.env };
const run = (...args: string[]) => {
  const result = Bun.spawnSync([docker.binary, ...args], { timeout: 60_000 });
  if (result.exitCode !== 0) throw new Error(`Docker fixture ${args[0]} failed: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};

// Explicit opt-in: this starts only disposable Docker fixtures.
test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('removes this install\'s session containers and networks, running ones too, and no others', async () => {
  const id = randomUUID().slice(0, 8), mine = `t13-${id}-mine`, other = `t13-${id}-other`, plain = `t13-${id}-plain`;
  const labels = (install: string, part: string) => ['--label', 'oma.sandbox=1', '--label', `oma.install=${install}`, '--label', `oma.part=${part}`];
  const box = (name: string, network: string, ...extra: string[]) =>
    run('run', '-d', '--name', name, '--network', network, ...extra, HELPER_IMAGE, 'sh', '-c', "trap '' TERM; while :; do sleep 1; done");
  const subnet = randomInt(256);
  try {
    [mine, other].forEach((name, index) => run('network', 'create', '--subnet', `10.214.${subnet}.${index * 8}/29`, ...labels(name, 'session'), name));
    box(`${mine}-session`, mine, ...labels(mine, 'session'));
    box(`${mine}-gate`, mine, ...labels(mine, 'gate'));
    box(`${other}-session`, other, ...labels(other, 'session'));
    box(plain, 'none');
    expect(await countSessions(docker, mine)).toBe(1);
    await removeSessionContainers(docker, mine);
    await removeSessionContainers(docker, mine);
    expect(await countSessions(docker, mine)).toBe(0);
    expect(run('ps', '--all', '--format', '{{.Names}}', '--filter', `name=t13-${id}`).split('\n').sort()).toEqual([`${other}-session`, plain].sort());
    expect(run('network', 'ls', '--format', '{{.Name}}', '--filter', `name=t13-${id}`)).toBe(other);
  } finally {
    await removeSessionContainers(docker, mine);
    await removeSessionContainers(docker, other);
    Bun.spawnSync([docker.binary, 'rm', '-f', plain]);
  }
}, 120_000);

test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('the check before enabling sees a shared folder, also with odd characters, and refuses an empty one', async () => {
  const root = mkdtempSync(join(homedir(), '.oma-sandbox-test-'));
  try {
    const folder = mkdtempSync(join(root, 'a, "b" c-'));
    // How a folder looks that Docker's virtual machine doesn't share.
    await expect(checkSandboxDocker(docker, folder)).rejects.toThrow('does not share the folder');
    writeFileSync(join(folder, 'file'), '');
    await checkSandboxDocker(docker, folder);
    expect(await sandboxProblem(docker, HELPER_IMAGE)).toBeUndefined();
    expect(await sandboxProblem(docker, HELPER_IMAGE, true)).toBeUndefined();
    expect(await sandboxProblem(docker, 'oma-session:t13-missing')).toContain('is not on this computer');
    expect(await sandboxProblem({ ...docker, env: { ...process.env, DOCKER_HOST: 'unix:///nonexistent.sock' } }, HELPER_IMAGE)).toContain("Docker can't be reached");
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('a real folder is tried as the agent account, and a real network is closed; neither leaves anything', async () => {
  const root = mkdtempSync(join(homedir(), '.oma-sandbox-test-')), me = { uid: process.getuid!(), gid: process.getgid!() };
  const networks = () => run('network', 'ls', '--quiet', '--filter', 'name=oma-check-');
  try {
    await checkSandboxMount(docker, HELPER_IMAGE, root, me);
    await expect(checkSandboxMount(docker, 'oma-session:f2-missing', root, me)).rejects.toThrow("can't write to OMA's folders");
    expect(await openNetwork(docker, HELPER_IMAGE)).toBeUndefined();
    await expect(openNetwork(docker, 'oma-session:f2-missing')).rejects.toThrow('could not make a network');
    expect(readdirSync(root)).toEqual([]);
    expect(networks()).toBe('');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);
