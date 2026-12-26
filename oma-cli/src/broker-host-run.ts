/** Runs this release's own CLI for the broker, and keeps secrets and endless output out of the answer. */
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from './app-manager/core/context';
import { Secrets } from './app-manager/core/secrets';

export type CliResult = { exit: number; stdout: string; stderr: string };
export type RunCli = (argv: string[], options: { timeout: number; signal?: AbortSignal }) => Promise<CliResult>;
const maxRead = 8 * 1024 * 1024;
export const maxShown = 1024 * 1024;

async function readBounded(stream: ReadableStream<Uint8Array>, tooMuch: () => void) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxRead) { tooMuch(); break; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The same executable and arguments a person would type, without a shell. `argv` comes from `broker-host-commands.ts` only. */
export function cliRunner(dir: string, { entry = process.argv[1], env = process.env }: { entry?: string; env?: NodeJS.ProcessEnv } = {}): RunCli {
  return async (argv, { timeout, signal }) => {
    const { OMA_STACK_RUNNER: _runner, OMA_DEV_READY_FD: _ready, ...clean } = env;
    const child = Bun.spawn([process.execPath, ...(entry.startsWith('/$bunfs/') ? [] : [entry]), ...argv],
      { cwd: dir, env: clean, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
    let stopped = '';
    const stop = (why: string) => { stopped ||= why; child.kill('SIGTERM'); };
    const timer = setTimeout(() => stop(`OMA stopped this command after ${Math.round(timeout / 1000)} seconds.`), timeout);
    const cancel = () => stop('OMA stopped this command.');
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      const tooMuch = () => stop('OMA stopped this command: it printed too much.');
      const [stdout, stderr, exit] = await Promise.all([readBounded(child.stdout, tooMuch), readBounded(child.stderr, tooMuch), child.exited]);
      return stopped ? { exit: 124, stdout, stderr: `${stderr}${stopped}\n` } : { exit, stdout, stderr };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  };
}

const secretName = /key|token|secret|pass|credential|auth|cookie/i;

/** A small regular file, or nothing. An agent can write some of these folders, so links and pipes are never opened. */
function smallFile(path: string) {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return ''; }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 256 * 1024) return '';
    const data = Buffer.alloc(info.size);
    return data.toString('utf8', 0, readSync(fd, data, 0, data.length, 0));
  } catch { return ''; } finally { closeSync(fd); }
}
const names = (path: string) => { try { return readdirSync(path); } catch { return []; } };

/** Every key and password OMA keeps on this host, read again for each answer because they change. */
export async function hostSecrets(oma: string, ctx: Context): Promise<Secrets> {
  await ctx.loadSecrets().catch(() => {});
  const add = (value: string) => { if (value.length >= 8) ctx.secrets.add(value); };
  const folder = (path: string) => { for (const name of names(path)) add(smallFile(join(path, name)).trim()); };
  for (const name of ['keys', 'app-inventory-private', 'app-provision-private', 'connector-private']) folder(join(oma, name));
  const agent = join(oma, 'agent');
  for (const path of [join(oma, 'camofox.key'), join(oma, 'managed-tunnel-api-token'), join(oma, 'managed-tunnel', 'connector-token'), join(oma, 'sandbox', 'host.key'),
    join(oma, 'console', '.env'), join(agent, '.oma-dashboard-token'), join(agent, '.oma', 'workspace.key')]) add(smallFile(path).trim());
  const walk = (value: unknown, name = '') => {
    if (typeof value === 'string') { if (secretName.test(name)) add(value); }
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) walk(item, Array.isArray(value) ? name : key);
  };
  for (const home of [agent, ...names(join(agent, 'profiles')).map(name => join(agent, 'profiles', name))]) {
    for (const line of smallFile(join(home, '.env')).split('\n')) {
      const [, name, value] = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line) ?? [];
      if (name && secretName.test(name)) add(value.replace(/^(['"])(.*)\1$/, '$2'));
    }
    try { walk(JSON.parse(smallFile(join(home, 'auth.json')))); } catch { /* No saved sign-ins. */ }
  }
  return ctx.secrets;
}

const shapes: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]'],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]*/g, '[REDACTED]'],
  [/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abeoprs]|umami|phx|omk)[-_][A-Za-z0-9_-]{16,}/g, '[REDACTED]'],
  [/([a-z][a-z0-9+.-]*:\/\/[^\s/:@"',]*:)[^\s/@"',]+@/gi, '$1[REDACTED]@'],
  [/([?&](?:[a-z_-]*token|[a-z_-]*key|code|secret|password|sig|signature)=)[^\s&"'\\]+/gi, '$1[REDACTED]'],
];
/** `password=...` in a log line. Not for other output, where such a name can stand before an ordinary value. */
const named: [RegExp, string] = [/\b([\w-]*(?:password|passwd|secret|token|api[_-]?key|cookie)[\w-]*\\?["']?\s*[=:]\s*\\?["']?)[^\s"'\\,;}]{6,}/gi, '$1[REDACTED]'];

export function withoutSecrets(text: string, secrets: Secrets, logs = false) {
  let clean = secrets.redact(text);
  for (const [shape, hidden] of logs ? [...shapes, named] : shapes) clean = clean.replace(shape, hidden);
  return clean;
}

/** The end of a text, which is what counts in a log, cut at a line. */
export function lastPart(text: string, limit: number) {
  if (text.length <= limit) return text;
  const end = text.slice(-limit);
  return `[The start is left out.]\n${end.slice(end.indexOf('\n') + 1)}`;
}
