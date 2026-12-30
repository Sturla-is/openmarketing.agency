/**
 * Runs the agent and the Console of OMA Desktop, without Docker. It is one compiled program beside the app, and most of it is
 * the server version's own code: `oma-cli`'s native agent, supervisor and sandbox files, unchanged.
 *
 * The app writes a StartRequest and later `{"do":"stop"}`. When the app is gone, even after a crash, stdin ends and
 * everything stops too.
 */
import { randomUUID } from 'node:crypto';
import { chmodSync, chownSync, existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createForegroundSupervisor } from '../../oma-cli/src/foreground-supervisor';
import { nativeAgent, nativeCallerIdentity, type SupervisedService } from '../../oma-cli/src/native-agent';
import { prepareSandbox, type SandboxRuntime } from '../../oma-cli/src/sandbox-runtime';
import { stopLeftovers } from '../src/platform/processes';
import { consoleEnv, consoleUrl } from '../src/shared/console-env';
import { readJson, writeJson } from '../src/shared/files';
import { installName, layout, markName, processMark } from '../src/shared/layout';
import { lineReader, type Command, type HelperEvent, type StartRequest } from '../src/shared/protocol';
import { serveHost } from './host-service';

type Part = SupervisedService | 'console';
const parts: readonly Part[] = ['broker', 'gateway', 'kanban', 'workspace', 'console'];

process.umask(0o077);
const say = (event: HelperEvent) => { process.stdout.write(`${JSON.stringify(event)}\n`); };
// The app keeps this in its own log. Never print a value from a key file or a request here.
const log = (text: string) => { console.error(`${new Date().toISOString()} ${text}`); };
const words = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The server version starts on a machine that does nothing else. A laptop that just woke up gets three times as long. */
const patientClock = () => performance.now() / 3;

function folders(at: ReturnType<typeof layout>, { uid, gid }: { uid: number; gid: number }) {
  for (const path of [at.dir, at.oma, at.agentHome, at.console, at.static, at.logs, at.camofox, join(at.camofox, 'profiles'), at.state, at.commands]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    const made = lstatSync(path);
    if (!made.isDirectory()) throw new Error(`${path} is not a folder.`);
    if (made.gid !== gid) chownSync(path, uid, gid); // On a Mac a new folder gets the group of the one it is in.
  }
  chmodSync(at.oma, 0o700);
}

/** Settings the agents can read and never change: the isolated terminal, and how many of them work at once. */
function managedSettings({ services }: SandboxRuntime, maxAgents: number) {
  writeFileSync(join(services.HERMES_MANAGED_DIR, 'config.yaml'),
    `terminal:\n  backend: oma_session\n  container_persistent: false\nkanban:\n  max_in_progress: ${maxAgents}\n`, { mode: 0o600 });
}

async function run(request: StartRequest, stopped: AbortSignal) {
  // The folder may be reached through a link (/tmp on a Mac); the agent wants the real one.
  mkdirSync(request.dir, { recursive: true, mode: 0o700 });
  const dir = realpathSync(request.dir), at = layout(dir), install = installName(dir), identity = nativeCallerIdentity();
  const { ports, node, agentDir, consoleDir } = request;
  const start = randomUUID(), desktop = { ...request.desktop, [markName]: processMark(dir, start).slice(markName.length + 1) };
  folders(at, identity);
  const old = await stopLeftovers({ dir }, log);
  if (old) log(`Stopped ${old} processes that an earlier run left behind.`);

  const supervisor = createForegroundSupervisor<Part>();
  let host: ReturnType<typeof serveHost> | undefined, watch: ReturnType<typeof setInterval> | undefined;
  try {
    say({ event: 'stage', stage: 'prepare' });
    const sandbox = await prepareSandbox({ oma: at.oma, install, image: 'oma-desktop', identity, callerOwned: true,
      dockerHost: '', dockerFolder: '/usr/bin', takenPorts: Object.values(ports) });
    managedSettings(sandbox, request.maxAgents);
    const { DOCKER_HOST: _, ...services } = sandbox.services;
    sandbox.services = { ...services, ...desktop };
    sandbox.broker = { ...sandbox.broker, ...desktop };

    const agent = nativeAgent({ project: install, omaDir: at.oma, releaseDir: agentDir, identity, consoleIdentity: identity,
      ports, consoleUrl: consoleUrl(ports.console), sandbox },
    { callerOwned: true, foreground: supervisor, signal: stopped, now: patientClock });

    const installed = readJson<{ agent?: string }>(at.file('installed'), {});
    if (installed.agent !== agentDir) {
      // The first start of this version. Keys are made only where there are none yet.
      await agent.setup({ provisionMissing: !existsSync(join(at.agentHome, '.oma', 'workspace.key')) || !installed.agent, signal: stopped });
      writeJson(at.file('installed'), { agent: agentDir });
    }
    stopped.throwIfAborted();
    host = serveHost({ port: ports.appManager, credentials: await agent.appManagerCredentials(), brokerKey: sandbox.hostKey });

    say({ event: 'stage', stage: 'agents' });
    await agent.start();
    await agent.maintenance().catch(error => log(`The Maintenance board is unavailable: ${words(error)}`));
    stopped.throwIfAborted();

    say({ event: 'stage', stage: 'console' });
    const consoleLog = join(at.logs, 'oma-console.log');
    if (!existsSync(consoleLog)) writeFileSync(consoleLog, '', { mode: 0o600, flag: 'wx' });
    supervisor.start('console', { argv: [node, '--require', './compose-startup.cjs', 'server.js'], cwd: consoleDir,
      env: consoleEnv({ dir, ports, desktop }), log: consoleLog });
    await consoleReady(ports.console, supervisor.state, stopped);
    say({ event: 'ready' });

    const running = new Map(parts.map(part => [part, true]));
    watch = setInterval(() => {
      for (const part of parts) {
        const now = supervisor.state(part) === 'active';
        if (running.get(part) === now) continue;
        running.set(part, now);
        say({ event: 'part', part, running: now });
      }
    }, 500);
    const ended = new Promise<undefined>(resolve => stopped.addEventListener('abort', () => resolve(undefined), { once: true }));
    const failure = await Promise.race([supervisor.failure, ended]);
    if (failure) throw failure;
  } finally {
    clearInterval(watch);
    await supervisor.shutdown().catch(error => log(`Could not stop every part: ${words(error)}`));
    await host?.close().catch(() => {});
    // Agents at work are processes of their own, so they can outlive the part that started them. Only this run's: after a crash
    // of the app, its next start may be under way already.
    await stopLeftovers({ dir, run: start }, log);
  }
}

async function consoleReady(port: number, state: (part: Part) => string, stopped: AbortSignal) {
  const deadline = patientClock() + 60_000;
  while (patientClock() < deadline) {
    stopped.throwIfAborted();
    if (state('console') === 'failed') break;
    if (state('console') === 'active' && await fetch(`${consoleUrl(port)}/health/ready`, { signal: AbortSignal.timeout(2_000) }).then(answer => answer.ok, () => false)) return;
    await Bun.sleep(200);
  }
  throw new Error('The Console did not become ready.');
}

const stop = new AbortController();
let work: Promise<void> | undefined;
const read = lineReader<StartRequest | Command>(message => {
  if ('do' in message) { if (message.do === 'stop') stop.abort(); return; }
  work ??= run(message, stop.signal).then(() => 0, error => {
    if (stop.signal.aborted) return 0;
    log(`OMA stopped: ${words(error)}${error instanceof Error && error.cause ? ` (${words(error.cause)})` : ''}`);
    say({ event: 'failed', reason: words(error) });
    return 1;
  }).then(code => { say({ event: 'stopped' }); process.exit(code); });
});
process.stdin.on('data', read);
process.stdin.on('end', () => { stop.abort(); if (!work) process.exit(0); });
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => { stop.abort(); if (!work) process.exit(0); });
