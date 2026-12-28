import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { appCopies, copyName, copyRunning } from '../src/broker-host-actions';
import { HELPER_IMAGE } from '../src/app-manager/docker/images';
import { catalogFixture } from './fixtures/catalog-runtime';

const docker = (...args: string[]) => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(['docker', ...args]);
  if (exitCode !== 0) throw new Error(stderr.toString());
  return stdout.toString().trim();
};

test.skipIf(process.env.OMA_TEST_DOCKER !== '1')('a real app copy starts and stops by its own ID, and OMA\'s containers are left alone', () => catalogFixture(async ({ oma }) => {
  await mkdir(oma, { recursive: true, mode: 0o700 });
  const campaign = `t12-${randomBytes(4).toString('hex')}`, own = `${campaign}-own`;
  const copies = appCopies(oma, { dockerBinary: 'docker', dockerEnv: process.env });
  const running = (name: string) => docker('inspect', '--format', '{{.State.Running}}', name);
  try {
    expect(await copies.addresses(campaign)).toEqual([]);
    await expect(copies.find(campaign)).rejects.toThrow(/no app copy/);
    docker('create', '--name', copyName(campaign), '--publish', '127.0.0.1::8080', '--expose', '5432', '--init', HELPER_IMAGE, 'sleep', '600');
    docker('create', '--name', copyName(own), '--network', 'none', '--label', 'oma.managed=true', HELPER_IMAGE, 'sleep', '600');
    const copy = await copies.find(campaign);
    expect(copy).toMatchObject({ running: false, allowed: false });
    await copies.allow(campaign, copy.id);
    const said = await copies.start(campaign, copy.id);
    expect(running(copyName(campaign))).toBe('true');
    const port = Number(docker('port', copyName(campaign), '8080').split(':').at(-1));
    const addresses = [{ host: copyName(campaign), port, ip: '127.0.0.1', tls: false }];
    expect(await copies.find(campaign)).toMatchObject({ running: true, allowed: true, addresses });
    expect(said).toBe(copyRunning(campaign, addresses));
    expect(await copies.addresses(campaign)).toEqual(addresses);
    await copies.set(campaign, copy.id, false);
    expect(running(copyName(campaign))).toBe('false');
    expect(await copies.addresses(campaign)).toEqual([]);
    await expect(copies.find(own)).rejects.toThrow(/not an app copy/);
    expect(await copies.addresses(own)).toEqual([]);
  } finally { for (const name of [copyName(campaign), copyName(own)]) Bun.spawnSync(['docker', 'rm', '-f', name]); }
}), 120_000);
