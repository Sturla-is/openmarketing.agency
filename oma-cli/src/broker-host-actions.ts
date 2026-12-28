/** What the host does itself for the broker: reconnect the tunnel, start and stop a campaign's app copy, list app addresses. */
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { Context, type DockerOptions } from './app-manager/core/context';
import { writeJson } from './app-manager/core/fs';
import { publicAppProbes } from './app-manager/apps/domains';
import { docker as runDocker } from './app-manager/docker';
import { ingressProbeHost, templateContext } from './app-manager/routing';
import { campaignId } from './broker-host-commands';
import { AppBridgeError } from './host-app-manager';
import { camofoxScreenPort, nativeDeploymentSettings } from './native-compose';
import { consolePublicProbe, readTunnelHealth, type TunnelSample } from './tunnel-health';

// ---------------------------------------------------------------------------- the tunnel connector

export type TunnelControl = { sample(signal: AbortSignal): Promise<TunnelSample>; restart(signal: AbortSignal): Promise<boolean> };
export const reconnectEvery = 5 * 60_000;

export function tunnelControl(dir: string, docker?: DockerOptions): TunnelControl {
  const oma = join(dir, '.oma');
  const ready = async () => (await (await import('./managed-tunnel-connector')).managedConnectorStatus(oma, docker)).state === 'ready';
  const settings = async () => (await import('./hosting-command')).hostingSettingsFor(dir);
  return {
    sample: signal => readTunnelHealth({ oma, signal, connectorReady: ready, async probes() {
      const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true, lockTimeout: '0' });
      const [core, apps] = await Promise.all([settings().then(found => consolePublicProbe(oma, found.console.OMA_APP_URL)), publicAppProbes(ctx).catch(() => [])]);
      return core ? [core, ...apps] : apps;
    } }),
    // Stopping keeps the connector's saved state, so the start makes the same one again. DNS and Cloudflare are not touched.
    async restart(signal) {
      const { startManagedConnector, stopManagedConnector } = await import('./managed-tunnel-connector');
      const { withCatalogConnectorLock } = await import('./catalog-runtime');
      await withCatalogConnectorLock(oma, docker ?? {}, async () => {
        await stopManagedConnector(oma, docker);
        await startManagedConnector(oma, docker, await settings(), signal);
      });
      for (const end = Date.now() + 20_000; Date.now() < end; await Bun.sleep(1_000)) if (await ready()) return true;
      return false;
    },
  };
}

/** Restart the connector only while this host itself finds the tunnel down, and not again and again. */
export function tunnelReconnect(tunnel: TunnelControl, now: () => number = Date.now) {
  let tried = Number.NEGATIVE_INFINITY, busy = false;
  return async (signal: AbortSignal) => {
    if (busy) throw new AppBridgeError('busy', 'OMA is reconnecting the tunnel already.');
    busy = true;
    try {
      const sample = await tunnel.sample(signal);
      if (!sample.expected) throw new AppBridgeError('stale', 'No tunnel should run on this machine, so there is nothing to reconnect.');
      if (sample.connector === 'ready' || sample.reachable) return { status: 'up', message: 'The tunnel is up. OMA left it alone.' };
      const wait = tried + reconnectEvery - now();
      if (wait > 0) throw new AppBridgeError('busy', `OMA restarted the connector a moment ago. Try again in ${Math.ceil(wait / 60_000)} min.`);
      tried = now();
      return await tunnel.restart(signal) ? { status: 'reconnected', message: 'OMA restarted the tunnel connector and it is connected.' }
        : { status: 'down', message: 'OMA restarted the tunnel connector, but it is not connected yet. Check the internet connection of this machine.' };
    } finally { busy = false; }
  };
}

// ---------------------------------------------------------------------------- app copies of campaigns

const allowedSchema = z.record(campaignId, z.string().regex(/^[a-f0-9]{64}$/));
const copySchema = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/), name: z.string(), running: z.boolean(), labels: z.record(z.string(), z.string()).nullable(),
  ports: z.record(z.string(), z.array(z.object({ HostIp: z.string(), HostPort: z.string() })).nullable()).nullable() });
const copyFormat = '{"id":{{json .Id}},"name":{{json .Name}},"running":{{json .State.Running}},"labels":{{json .Config.Labels}},"ports":{{json .NetworkSettings.Ports}}}';
export const copyName = (campaign: string) => `${campaign}-app`;
export type Address = { host: string; port: number; ip: string; tls: boolean };

/** What the agent is told about its running copy. Its container reaches the copy by this name, never at 127.0.0.1. */
export function copyRunning(campaign: string, addresses: Address[]) {
  const found = addresses.map(({ host, port }) => `http://${host}:${port}`).join(' or ');
  return `${copyName(campaign)} is running. ${found ? `Open it at ${found}`
    : 'But a session can\'t open it: The owner has to publish its port on 127.0.0.1, at a port OMA doesn\'t use.'}`;
}

/**
 * A campaign may have one copy of an app on this machine, a container named `<campaign>-app`. The host starts and stops only
 * a container that exists, and only one the owner allowed: the first start waits for their yes, which the host keeps with the
 * container's ID. The campaign's name comes from the broker, so this record is what limits a broker that lies about it.
 * The same yes lets the campaign's sessions open the copy, at the ports it publishes on this machine, while it runs.
 */
export function appCopies(oma: string, docker?: DockerOptions, run = runDocker) {
  const ctx = new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true, timeout: '60' });
  const file = join(oma, 'app-copies.json');
  function allowed() {
    let fd: number;
    try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new AppBridgeError('unavailable');
    }
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.uid !== process.geteuid?.() || info.nlink !== 1 || info.mode & 0o077 || info.size > 64 * 1024) throw new AppBridgeError('unavailable');
      return allowedSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
    } finally { closeSync(fd); }
  }
  /** Docker in a virtual machine can publish a port that OMA itself has on this machine, and then OMA would answer there. */
  async function omaPorts() {
    const { ports, ingress } = nativeDeploymentSettings(dirname(oma)), apps = (await ctx.config().catch(() => null))?.ingress;
    return new Set([...Object.values(ports), camofoxScreenPort(ports.camofox), ingress?.backendPort,
      ...[ingress?.listeners, apps].flatMap(found => [found?.http_port, found?.https_port, found?.private_port, found?.console_port, found?.public_console_port])]);
  }
  async function addressesOf(campaign: string, ports: z.infer<typeof copySchema>['ports']): Promise<Address[]> {
    const taken = await omaPorts();
    const open = Object.entries(ports ?? {}).filter(([name]) => name.endsWith('/tcp')).flatMap(([, bound]) => bound ?? [])
      .filter(({ HostIp }) => ['127.0.0.1', '0.0.0.0', ''].includes(HostIp)).map(({ HostPort }) => Number(HostPort));
    return [...new Set(open)].filter(port => port > 0 && !taken.has(port)).map(port => ({ host: copyName(campaign), port, ip: '127.0.0.1', tls: false }));
  }
  async function find(campaign: string) {
    const name = copyName(campaign);
    const { exitCode, stdout, stderr } = await run(ctx, ['container', 'inspect', '--format', copyFormat, name], { allowFailure: true });
    if (exitCode !== 0) {
      if (/No such container/i.test(stderr)) throw new AppBridgeError('missing', `There is no app copy ${name} on this machine. Only the owner can create one.`);
      throw new AppBridgeError('unavailable', 'Docker did not answer.');
    }
    const copy = copySchema.parse(JSON.parse(stdout));
    if (copy.name !== `/${name}` || Object.keys(copy.labels ?? {}).some(label => label.startsWith('oma.'))) {
      throw new AppBridgeError('forbidden', `${name} is not an app copy of a campaign.`);
    }
    const mine = allowed()[campaign] === copy.id;
    return { id: copy.id, running: copy.running, allowed: mine, addresses: mine && copy.running ? await addressesOf(campaign, copy.ports) : [] };
  }
  return {
    find,
    /** Where the campaign may open its copy right now. Nothing for one that is missing, stopped or not allowed. */
    async addresses(campaign: string) {
      try { return (await find(campaign)).addresses; }
      catch (error) {
        if (error instanceof AppBridgeError && ['missing', 'forbidden'].includes(error.kind)) return [];
        throw error;
      }
    },
    /** Start it and say where it answers. Looked up after the start: Docker can give a new port each time. */
    async start(campaign: string, id: string) {
      const before = await find(campaign);
      if (!before.running) await this.set(campaign, id, true);
      const { running, addresses } = before.running ? before : await find(campaign);
      if (!running) throw new AppBridgeError('unavailable', `${copyName(campaign)} stopped by itself right after its start. The owner can see why with: docker logs ${copyName(campaign)}`);
      return copyRunning(campaign, addresses);
    },
    async set(campaign: string, id: string, start: boolean) {
      const { exitCode } = await run(ctx, start ? ['container', 'start', id] : ['container', 'stop', '--time', '20', id], { allowFailure: true });
      if (exitCode !== 0) throw new AppBridgeError('unavailable', `Docker could not ${start ? 'start' : 'stop'} ${copyName(campaign)}.`);
    },
    allow: (campaign: string, id: string) => writeJson(file, { ...allowed(), [campaign]: id }, 0o600),
  };
}

// ---------------------------------------------------------------------------- where the apps answer

/** The addresses at which this machine itself answers for the installed apps, for the Maintenance agent's own checks. */
export async function appAddresses(oma: string): Promise<Address[]> {
  const ctx = new Context({ home: join(oma, 'catalog-apps'), quiet: true });
  const config = await ctx.config().catch(() => null);
  if (!config) return [];
  const { ingress } = config, open = ingressProbeHost(ingress), secure = ingress.tls === 'acme';
  const found = new Map<string, Address>();
  const add = (host: string, port: number, ip: string, tls: boolean) => found.set(`${host}:${port}`, { host: host.toLowerCase(), port, ip, tls });
  for (const app of await ctx.apps()) {
    if (app.id === 'traefik') continue;
    const { routes = {} } = await templateContext(ctx, app.manifest, {}, {}, false);
    for (const route of app.manifest.routes) {
      if (route.private) { add('127.0.0.1', ingress.private_port, '127.0.0.1', false); continue; }
      if (ingress.console_port !== undefined) add(routes[route.name].host, ingress.console_port, '127.0.0.1', false);
      else add(routes[route.name].host, secure ? ingress.https_port : ingress.http_port, open, secure);
      for (const domain of app.domains[route.name] ?? []) {
        add(domain, ingress.http_port, open, false);
        if (secure) add(domain, ingress.https_port, open, true);
        if (ingress.public_console_port !== undefined) add(domain, ingress.public_console_port, open, false);
      }
    }
  }
  return [...found.values()];
}
