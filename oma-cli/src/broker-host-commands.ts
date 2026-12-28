/**
 * Everything the OMA broker may ask of this host, and nothing else. A request names one entry and its fields; the host
 * checks each field here and builds the command itself, so no text from an agent ever becomes an option or a shell word.
 *
 * Left out on purpose: app passwords (`oma apps credentials`), `exec`, `overrides`, raw Docker, the Cloudflare token,
 * and every setting of the sandbox, the broker and the Maintenance agent.
 */
import { z } from 'zod';
import { reasons } from './app-manager/backup';
import type { ConsoleEditPolicy } from './console-edit-policy';
import { incidentQuery } from './incidents';

export const appId = z.string().regex(/^[a-z][a-z0-9-]{1,30}$/);
export const campaignId = z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const word = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const host = z.string().max(253).regex(/^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/);
const url = z.string().max(2048).regex(/^https?:\/\/[^\s\p{Cc}]+$/u);
const reason = z.enum(reasons);
/** How far back logs go: 90s, 30m, 2h, 1d, or a date and time. */
const since = z.string().regex(/^(?:[1-9]\d{0,5}[smhd]|\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z?)?)$/);
const cursor = z.string().max(64).refine(value => {
  try { incidentQuery({ cursor: value }); return true; } catch { return false; }
});
const options = (values: Record<string, string | number | undefined>) =>
  Object.entries(values).flatMap(([name, value]) => value === undefined ? [] : [`--${name}`, String(value)]);

export type Look = { input: z.ZodType<object>; argv(input: any): string[]; timeout: number; logs?: boolean; json?: false };
const look = <S extends z.ZodRawShape>(shape: S, argv: (input: z.output<z.ZodObject<S>>) => string[],
  extra: Partial<Pick<Look, 'timeout' | 'logs' | 'json'>> = {}): Look => ({ input: z.strictObject(shape), argv, timeout: 60_000, ...extra });
const plain = (...argv: string[]) => look({}, () => argv);

/** Read-only commands, run as this release's own CLI. */
export const looks: Readonly<Record<string, Look>> = {
  status: plain('status'),
  doctor: plain('doctor'),
  versions: plain('versions'),
  updates: plain('updates'),
  'cli status': plain('cli', 'status'),
  'cli updates': plain('cli', 'updates'),
  'incidents list': look({ cursor: cursor.optional() }, input => ['incidents', 'list', ...(input.cursor ? [input.cursor] : [])]),
  'service status': plain('service', 'status'),
  'camofox status': plain('camofox', 'status'),
  'maintenance status': plain('maintenance', 'status'),
  'hosting status': plain('hosting', 'status'),
  'tunnel status': plain('tunnel', 'status'),
  'mcp status': plain('mcp', 'status'),
  'console domain show': plain('console', 'domain', 'show'),
  'backup list': plain('backup', 'list'),
  // The last 100 lines of each log. Following is not offered.
  logs: look({ target: z.enum(['agent', 'gateway', 'kanban', 'workspace', 'broker', 'console', 'camofox']) }, input => ['logs', input.target],
    { logs: true, json: false }),
  'apps status': look({ app: appId.optional() }, input => ['apps', 'status', ...(input.app ? [input.app] : [])]),
  'apps doctor': plain('apps', 'doctor'),
  'apps version': plain('apps', 'version'),
  'apps logs': look({ app: appId, tail: z.int().min(1).max(1000).default(100), since: since.optional(), service: word.optional() },
    ({ app, ...rest }) => ['apps', 'logs', app, ...options(rest)], { logs: true }),
  'apps history': look({ limit: z.int().min(1).max(50).default(20), op: z.string().regex(/^op_[0-9TZ]+_[a-f0-9]{4}$/).optional() },
    input => ['apps', 'history', ...options(input)]),
  'apps catalog list': plain('apps', 'catalog', 'list'),
  'apps catalog show': look({ app: appId }, input => ['apps', 'catalog', 'show', input.app]),
  'apps domain list': look({ app: appId, route: word.optional() }, input => ['apps', 'domain', 'list', input.app, ...options({ route: input.route })]),
  'apps backup list': look({ app: appId.optional(), reason: reason.optional() }, input => ['apps', 'backup', 'list', ...options(input)]),
  'apps backup check': { ...plain('apps', 'backup', 'check'), timeout: 30 * 60_000 },
  'apps schedule status': plain('apps', 'schedule', 'status'),
  'apps update check': look({ app: appId.optional() }, input => ['apps', 'update', ...(input.app ? [input.app] : []), '--check'], { timeout: 180_000 }),
};

export type Change = {
  input: z.ZodType<object>;
  title(input: any): string;
  /** What will happen, in words the owner reads before they decide. */
  steps(input: any): string[];
  /** The Console permission the host operator can switch off for this change. */
  policy?: keyof ConsoleEditPolicy;
  /** The owner can't get back what was there before. */
  irreversible?: true;
  /** `app`: the app manager's own action. `cli`: a CLI command that can plan and apply. `console-domain`: the Console's own control. */
  via: 'app' | 'console-domain' | ((input: any) => { plan: string[]; apply: string[] });
};
const change = <S extends z.ZodRawShape>(shape: S, rest: Omit<Change, 'input' | 'title' | 'steps'> & {
  title(input: z.output<z.ZodObject<S>>): string; steps(input: z.output<z.ZodObject<S>>): string[] }): Change =>
  ({ ...rest, input: z.strictObject(shape) });
/** Catalog commands plan with `--plan` and apply without it. */
const cli = (argv: (input: any) => string[], confirm: (input: any) => string[] = () => []) => (input: any) =>
  ({ plan: [...argv(input), '--plan'], apply: [...argv(input), ...confirm(input)] });
const oneApp = { app: appId };
const backUp = (app: string) => `Back up ${app} first, if app backups are set up`;

/** Changes. Each waits until the owner says yes in the Console, and runs once. */
export const changes: Readonly<Record<string, Change>> = {
  'apps install': change({ app: appId, settings: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
    z.string().max(4096).refine(value => !/\p{Cc}/u.test(value))).refine(value => Object.keys(value).length <= 32).default({}) }, {
    title: input => `Install ${input.app}`, via: 'app',
    steps: input => [`Download ${input.app}, start it and check that it works`,
      ...Object.entries(input.settings).map(([name, value]) => `Set ${name} to ${value}`),
      'Give it a public address, if this OMA gives new apps one'],
  }),
  'apps start': change(oneApp, { title: input => `Start ${input.app}`, via: 'app', steps: input => [`Start ${input.app} and keep it running`] }),
  'apps stop': change(oneApp, { title: input => `Stop ${input.app}`, via: 'app',
    steps: input => [`Stop ${input.app}. It stays off until someone starts it`, 'Its data stays'] }),
  'apps restart': change(oneApp, { title: input => `Restart ${input.app}`, via: 'app', steps: input => [`Stop ${input.app} and start it again. It is offline for a moment`] }),
  'apps remove': change(oneApp, { title: input => `Remove ${input.app}`, via: 'app',
    steps: input => [`Check that no campaign uses ${input.app}`, 'Remove the app and its addresses', 'Its data stays on this machine'] }),
  'apps setup': change(oneApp, { title: input => `Run the setup of ${input.app} again`, via: cli(input => ['apps', 'setup', input.app]),
    steps: input => [backUp(input.app), `Run the setup of ${input.app} again. Its data stays`] }),
  'apps update': change({ app: appId, to: word.optional() }, { title: input => `Update ${input.app}`,
    via: cli(input => ['apps', 'update', input.app, ...options({ to: input.to })]),
    steps: input => ['Replace the app catalog with the new one', backUp(input.app),
      `Update ${input.app} and check that it works. OMA goes back to the old version if it doesn't`] }),
  'apps verify repair': change(oneApp, { title: input => `Repair ${input.app}`, via: cli(input => ['apps', 'verify', input.app, '--repair']),
    steps: input => [`Start ${input.app} again if part of it is down, and run its setup again if its check fails`] }),
  'apps link': change({ consumer: appId, provider: appId, capability: word.optional() }, { title: input => `Connect ${input.consumer} to ${input.provider}`,
    via: cli(input => ['apps', 'link', input.consumer, input.provider, ...options({ capability: input.capability })]),
    steps: input => [backUp(input.consumer), `Let ${input.consumer} use ${input.provider}, and restart ${input.consumer}`] }),
  'apps unlink': change({ consumer: appId, provider: appId, capability: word.optional() }, { title: input => `Disconnect ${input.consumer} from ${input.provider}`,
    via: cli(input => ['apps', 'unlink', input.consumer, input.provider, ...options({ capability: input.capability })]),
    steps: input => [backUp(input.consumer), `Stop ${input.consumer} using ${input.provider}, and restart ${input.consumer}`] }),
  'apps tunnel': change(oneApp, { title: input => `Give ${input.app} a temporary public address`, policy: 'apps.domains',
    via: cli(input => ['apps', 'tunnel', input.app]),
    steps: input => [`Make ${input.app} public on the internet through a temporary Cloudflare address`, `Restart ${input.app} with that address`] }),
  'apps domain add': change({ app: appId, host, route: word.optional() }, { title: input => `Add ${input.host} to ${input.app}`, policy: 'apps.domains',
    via: cli(input => ['apps', 'domain', 'add', input.app, input.host, ...options({ route: input.route })]),
    steps: input => [`Answer requests for ${input.host} with ${input.app}. This doesn't change DNS`, `Restart ${input.app} if its own address changes`] }),
  'apps domain remove': change({ app: appId, host, route: word.optional() }, { title: input => `Remove ${input.host} from ${input.app}`, policy: 'apps.domains',
    via: cli(input => ['apps', 'domain', 'remove', input.app, input.host, ...options({ route: input.route })]),
    steps: input => [`Stop answering ${input.host} with ${input.app}. This doesn't change DNS`, `Restart ${input.app} if its own address changes`] }),
  'apps domain refresh': change(oneApp, { title: input => `Refresh the saved address of ${input.app}`, policy: 'apps.domains',
    via: cli(input => ['apps', 'domain', 'refresh', input.app]),
    steps: input => [`Save the current address in ${input.app}, and restart it if that changed`] }),
  'apps backup run': change(oneApp, { title: input => `Back up ${input.app}`, via: cli(input => ['apps', 'backup', 'run', '--app', input.app]),
    steps: input => [`Save a backup of ${input.app}. It can be offline for a moment`] }),
  'apps restore': change({ app: appId, snapshot: z.string().regex(/^[a-f0-9]{8,64}$/), with_config: z.boolean().default(false) }, {
    title: input => `Restore ${input.app} from backup ${input.snapshot}`, irreversible: true,
    via: cli(input => ['apps', 'restore', input.app, '--snapshot', input.snapshot, ...(input.with_config ? ['--with-config'] : [])],
      input => ['--confirm', input.app]),
    steps: input => [`Back up ${input.app} as it is now`, `Replace all data of ${input.app} with backup ${input.snapshot}. Newer changes are lost`,
      ...(input.with_config ? ['Restore its settings too'] : []), 'Start it and check that it works'] }),
  'apps schedule install': change({}, { title: () => 'Turn on the app schedule', via: cli(() => ['apps', 'schedule', 'install']),
    steps: () => ['Let this machine back up, check and look for updates of the apps on a schedule'] }),
  'apps schedule remove': change({}, { title: () => 'Turn off the app schedule', via: cli(() => ['apps', 'schedule', 'remove']),
    steps: () => ['Stop the scheduled backups, checks and update checks of the apps'] }),
  'console domain set': change({ url }, { title: input => `Change the Console's address to ${input.url}`, policy: 'settings.hosting', via: 'console-domain',
    steps: input => [`Save ${input.url} as the Console's address`, 'It is used after OMA is stopped, reconfigured and started again'] }),
  'tunnel sync': change({ publish: z.array(host).max(20).default([]), unpublish: z.array(host).max(20).default([]) }, {
    title: () => 'Update the public addresses of the tunnel', policy: 'settings.hosting',
    via: input => {
      const argv = ['tunnel', 'sync', ...input.publish.flatMap((name: string) => ['--publish', name]),
        ...input.unpublish.flatMap((name: string) => ['--unpublish', name])];
      return { plan: [...argv, '--plan'], apply: [...argv, '--apply'] };
    },
    steps: input => [...input.publish.map(name => `Publish ${name} on the internet, and change its DNS at Cloudflare`),
      ...input.unpublish.map(name => `Stop publishing ${name}, and remove its DNS at Cloudflare`),
      'Bring the other published addresses up to date'] }),
};
