/**
 * The `/broker/*` routes of the host app manager: what the OMA broker may look at, fix by itself, or ask the owner for.
 *
 * Two keys, two sides. The broker's key can look, use the safe fixes and ask for a change. It has no route that approves or
 * starts one. The Console's operator key lists the waiting plans and answers them; the host runs the exact plan it showed.
 *
 *     broker    POST /broker/look {command, input, json}       -> {exit, stdout, stderr}
 *               POST /broker/verify {app}                      -> {exit, stdout, stderr}
 *               POST /broker/tunnel/reconnect {}               -> {status, message}
 *               POST /broker/recover {incident_id, task_id}    -> {status}
 *               POST /broker/changes {command, input, by, preview?} -> {approval}, or {title, steps} for a preview
 *               GET  /broker/changes/<id>                      -> {approval}
 *               POST /broker/app-copy {action, by}             -> {status, message} or {approval}
 *               POST /broker/app-copy/addresses {campaign_id}  -> {addresses}, for the web proxy
 *               GET  /broker/addresses                         -> {addresses}
 *     operator  GET  /broker/approvals                         -> {approvals}
 *               POST /broker/approvals/<id> {approve}          -> {approval}
 *
 * The broker says for which agent it asks. This host can't check that: a broker that was taken over could name any agent or
 * campaign. So nothing here is allowed because of the name; it is shown to the owner, and app copies need their recorded yes.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { Context, type DockerOptions } from './app-manager/core/context';
import { fs } from './app-manager/core/fs';
import { appAddresses, appCopies, copyName, tunnelControl, tunnelReconnect, type TunnelControl } from './broker-host-actions';
import { appId, campaignId, changes, looks, type Change } from './broker-host-commands';
import { brokerPlans, planId, type ChangeRequest, type Prepared } from './broker-host-plans';
import { cliRunner, hostSecrets, lastPart, maxShown, withoutSecrets, type RunCli } from './broker-host-run';
import type { CatalogRecoveryStatus } from './catalog-health';
import type { ConsoleEditPolicy } from './console-edit-policy';
import { AppBridgeError, parseJson, reply, type AppManagerBackend, type AppRequest, type ConsoleDomainControl } from './host-app-manager';
import { incidentId, incidentTaskId } from './incidents';

const asker = z.strictObject({ profile: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), campaign_id: campaignId.nullable() });
const lookBody = z.strictObject({ command: z.string(), input: z.unknown(), json: z.boolean().default(false) });
const planBody = z.strictObject({ command: z.string(), input: z.unknown(), by: asker, preview: z.boolean().default(false) });
const copyBody = z.strictObject({ action: z.enum(['start', 'stop']), by: asker });
const recoverBody = z.strictObject({ incident_id: incidentId, task_id: incidentTaskId });
const planOutput = z.object({ targets: z.array(z.string()).default([]), steps: z.array(z.string()).default([]) });
const copyInput = z.strictObject({ campaign: campaignId, id: z.string().regex(/^[a-f0-9]{64}$/) });
/** The one plan the broker can't name: it comes from `/broker/app-copy`. */
const allowCopy = 'app-copy allow';

const minute = 60_000, maxResult = 64 * 1024, maxLooks = 4;
export type BrokerHostOptions = {
  dir: string; adapter: AppManagerBackend; docker?: DockerOptions; consoleDomain?: ConsoleDomainControl;
  /** The app manager's own step after an install, which gives the app its public address. */
  afterInstall?(app: string): Promise<unknown>;
  policy(): ConsoleEditPolicy;
  /** Starts the stopped services of an incident's app. `task` is the Maintenance card the broker names. */
  recover?(id: string, task: string, signal: AbortSignal): Promise<CatalogRecoveryStatus>;
  /** An OMA update, backup or other operation on the whole stack is running. */
  stackBusy?(): boolean;
  run?: RunCli; tunnel?: TunnelControl; copies?: ReturnType<typeof appCopies>; now?: () => number;
};
export type BrokerHostService = ReturnType<typeof brokerHostService>;

function read<T>(schema: z.ZodType<T>, value: unknown, detail?: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppBridgeError('invalid', detail);
  return parsed.data;
}
const entry = <T>(list: Readonly<Record<string, T>>, name: string): T => {
  if (!Object.hasOwn(list, name)) throw new AppBridgeError('forbidden', 'This host doesn\'t do that for an agent.');
  return list[name];
};
const text = (path: string) => fs.readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });

export function brokerHostService({ dir, adapter, docker, consoleDomain, afterInstall, policy, recover, stackBusy = () => false,
  run = cliRunner(dir), tunnel = tunnelControl(dir, docker), copies = appCopies(join(dir, '.oma'), docker), now = Date.now }: BrokerHostOptions) {
  const oma = join(dir, '.oma'), abort = new AbortController();
  const context = () => new Context({ ...docker, home: join(oma, 'catalog-apps'), quiet: true });
  const reconnect = tunnelReconnect(tunnel, now);
  const fixes = new Set<Promise<unknown>>();
  let looking = 0, otherWork = () => false;

  async function clean(result: { exit: number; stdout: string; stderr: string }, { logs = false, json = false, limit = maxShown } = {}) {
    const secrets = await hostSecrets(oma, context());
    const stdout = withoutSecrets(result.stdout, secrets, logs), stderr = lastPart(withoutSecrets(result.stderr, secrets, true), maxResult);
    if (json && stdout.length > limit) return { exit: 1, stdout: '', stderr: 'The answer is too long. Ask about one app, or without --output json.\n' };
    return { exit: result.exit, stdout: lastPart(stdout, limit), stderr };
  }

  /** What a change depends on. When any of it differs between the question and the answer, the plan is refused. */
  async function state(targets: string[]) {
    const ctx = context();
    const apps = await Promise.all([...new Set(targets)].filter(id => appId.safeParse(id).success).sort().map(async id => {
      const app = await ctx.appOrNull(id);
      return app && [id, app.deployment_id, app.version, app.fingerprint, app.desired_state, app.links, app.domains, app.tunnel?.url];
    }));
    return [await text(ctx.p('omactl.yml')), await text(ctx.p('state', 'catalog.lock.json')), apps];
  }

  async function appRequest(command: string, input: { app: string; settings?: Record<string, string> }): Promise<AppRequest> {
    const action = command.slice('apps '.length) as 'install' | 'start' | 'stop' | 'restart' | 'remove';
    const found = (await adapter.inventory()).apps.find(app => app.app_id === input.app);
    if (!found) throw new AppBridgeError('missing', `There is no app ${input.app} in this catalog.`);
    if (action !== 'install') {
      if (!found.deployment) throw new AppBridgeError('missing', `${input.app} is not installed.`);
      return { action, app_id: input.app, deployment_id: found.deployment.deployment_id };
    }
    // A password in a command would stay in the agent's chat and in the plan. The owner types it in the Console.
    const secret = found.settings.find(setting => setting.secret && Object.hasOwn(input.settings ?? {}, setting.name));
    if (secret) throw new AppBridgeError('settings', `${secret.name} is a password or key. The owner enters it in the Console under Apps.`);
    return { action, app_id: input.app, ...(Object.keys(input.settings ?? {}).length ? { settings: input.settings } : {}) };
  }

  async function prepareChange(command: string, rule: Change, input: any): Promise<Prepared> {
    if (rule.policy && policy()[rule.policy] === false) {
      throw new AppBridgeError('forbidden', 'The person who runs this machine has switched this change off for the Console.');
    }
    let seen: unknown, targets: string[] = [], more: string[] = [];
    if (rule.via === 'app') {
      const request = await appRequest(command, input), found = await adapter.preview(request);
      targets = [input.app];
      if (command === 'apps install') more = found.steps; // Names the apps it needs, too.
      seen = [request, found.revision];
    } else if (rule.via === 'console-domain') {
      if (!consoleDomain) throw new AppBridgeError('unavailable');
      seen = [await consoleDomain.status(), await text(join(oma, 'config.yaml'))];
    } else {
      if (command === 'tunnel sync' && !existsSync((await import('./managed-tunnel')).apiTokenPath(oma))) {
        throw new AppBridgeError('settings', 'OMA has no saved Cloudflare token, so only the owner can do this: they run `oma hosting sync` on the host.');
      }
      const answer = await run([...rule.via(input).plan, '--output', 'json'], { timeout: 5 * minute, signal: abort.signal });
      let data: any;
      try { data = JSON.parse(answer.stdout); } catch { data = undefined; }
      if (answer.exit !== 0 || !data || data.ok === false) {
        const why = typeof data?.error?.message === 'string' ? data.error.message : answer.stderr.trim();
        throw new AppBridgeError('settings', withoutSecrets(lastPart(why, 2000) || 'OMA could not plan this change.', await hostSecrets(oma, context())));
      }
      const plan = command === 'tunnel sync' ? { targets: [], steps: [] } : read(planOutput, data.data);
      if (command === 'apps update' && !plan.targets.length) throw new AppBridgeError('settings', `${input.app} is up to date already.`);
      targets = [...plan.targets, ...['app', 'consumer', 'provider'].flatMap(name => typeof input[name] === 'string' ? [input[name]] : [])];
      seen = command === 'tunnel sync' ? [data, await text(join(oma, 'managed-tunnel.json')), await text(join(oma, 'config.yaml'))] : plan;
    }
    const revision = createHash('sha256').update(JSON.stringify([command, input, seen, await state(targets)])).digest('hex');
    return { title: rule.title(input), steps: [...rule.steps(input), ...more], target: input.app ?? input.consumer ?? input.host ?? null,
      irreversible: rule.irreversible === true, revision };
  }

  async function prepareCopy(input: object): Promise<Prepared> {
    const { campaign, id } = copyInput.parse(input), copy = await copies.find(campaign);
    if (copy.id !== id) throw new AppBridgeError('stale', `${copyName(campaign)} was replaced since.`);
    return { title: `Let the campaign ${campaign} use its app copy ${copyName(campaign)}`, target: campaign, irreversible: false, revision: id,
      steps: [`Start the container ${copyName(campaign)}, which is on this machine already`,
        `Let the agents of ${campaign} start, open and stop this container from now on, without asking again`] };
  }
  const prepare = (command: string, input: object) => command === allowCopy ? prepareCopy(input) : prepareChange(command, entry(changes, command), input);

  /** Called by the plan store alone, for a plan the owner approved and that still fits the host. */
  async function execute({ command, input, id }: ChangeRequest & { input: any }): Promise<{ ok: boolean; text: string }> {
    if (stackBusy()) throw new AppBridgeError('busy', 'Another OMA operation was running, so this change did not start. Ask for it again.');
    console.error(`Owner-approved change ${id}: ${command}.`);
    if (command === allowCopy) {
      await copies.allow(input.campaign, input.id);
      return { ok: true, text: await copies.start(input.campaign, input.id) };
    }
    const { via } = entry(changes, command);
    if (via === 'console-domain') {
      const { url } = await consoleDomain!.stage(input.url);
      return { ok: true, text: `Saved ${url}. The owner stops OMA, runs \`oma reconfigure\` and starts it to use the new address.` };
    }
    if (via === 'app') {
      const request = await appRequest(command, input);
      await adapter.execute(request, await adapter.preview(request));
      if (request.action === 'install') await afterInstall?.(input.app).catch(() => console.error(`Could not publish ${input.app}.`));
      return { ok: true, text: `Done: ${changes[command].title(input)}.` };
    }
    const answer = await clean(await run([...via(input).apply, '--output', 'json'], { timeout: 60 * minute }), { limit: maxResult });
    return { ok: answer.exit === 0, text: [answer.stdout, answer.stderr].filter(Boolean).join('\n') };
  }
  const plans = brokerPlans({ prepare, execute }, now);

  const notBusy = () => {
    if (stackBusy() || otherWork()) throw new AppBridgeError('busy', 'Another OMA operation is running. Try again shortly.');
  };
  /** One fix of a kind at a time, finished also when the caller leaves. */
  async function fix<T>(work: () => Promise<T>) {
    notBusy();
    if (fixes.size >= 2) throw new AppBridgeError('busy');
    const running = work();
    fixes.add(running);
    try { return await running; } finally { fixes.delete(running); }
  }

  async function look(body: unknown, signal: AbortSignal) {
    const { command, input, json } = read(lookBody, body), rule = entry(looks, command);
    const checked = read(rule.input, input ?? {}, `OMA doesn't take these options for oma ${command}.`);
    if (json && rule.json === false) throw new AppBridgeError('invalid', `oma ${command} has no JSON output.`);
    if (looking >= maxLooks) throw new AppBridgeError('busy');
    looking++;
    try {
      const argv = [...rule.argv(checked), ...(json ? ['--output', 'json'] : [])];
      return await clean(await run(argv, { timeout: rule.timeout, signal: AbortSignal.any([signal, abort.signal]) }), { logs: rule.logs, json });
    } finally { looking--; }
  }

  async function ask(body: unknown) {
    const { command, input, by, preview } = read(planBody, body), rule = entry(changes, command);
    const checked = read(rule.input, input ?? {}, `OMA doesn't take these options for oma ${command}.`);
    const prepared = await prepareChange(command, rule, checked);
    return preview ? { title: prepared.title, steps: prepared.steps } : { approval: plans.add(command, checked, by, prepared) };
  }

  async function appCopy(body: unknown) {
    const { action, by } = read(copyBody, body), campaign = by.campaign_id;
    if (!campaign) throw new AppBridgeError('invalid', 'Only a campaign has an app copy.');
    const copy = await copies.find(campaign);
    if (!copy.allowed) {
      if (action === 'stop') throw new AppBridgeError('forbidden', `The owner hasn't allowed ${copyName(campaign)} yet, so OMA doesn't touch it.`);
      const input = { campaign, id: copy.id };
      return { approval: plans.add(allowCopy, input, by, await prepareCopy(input)) };
    }
    if (action === 'start') return { status: 'running', message: await copies.start(campaign, copy.id) };
    if (copy.running) await copies.set(campaign, copy.id, false);
    return { status: 'stopped', message: `${copyName(campaign)} is stopped.` };
  }

  async function asBroker(request: Request, path: string) {
    const body = request.method === 'POST' ? await parseJson(request) : undefined;
    if (path === 'approvals' || path.startsWith('approvals/')) throw new AppBridgeError('forbidden', 'Only the owner answers, in the Console.');
    if (body === undefined) {
      const id = path.startsWith('changes/') ? path.slice('changes/'.length) : '';
      if (request.method === 'GET' && planId.test(id)) return { approval: plans.get(id) };
      if (request.method === 'GET' && path === 'addresses') return { addresses: await appAddresses(oma) };
      throw new AppBridgeError('missing');
    }
    switch (path) {
      case 'look': return look(body, request.signal);
      case 'changes': return ask(body);
      case 'app-copy': return fix(() => appCopy(body));
      case 'app-copy/addresses': return { addresses: await copies.addresses(read(z.strictObject({ campaign_id: campaignId }), body).campaign_id) };
      case 'verify': {
        const { app } = read(z.strictObject({ app: appId }), body);
        return fix(async () => clean(await run(['apps', 'verify', app, '--output', 'json'], { timeout: 15 * minute, signal: abort.signal })));
      }
      case 'tunnel/reconnect':
        read(z.strictObject({}), body);
        return fix(() => reconnect(abort.signal));
      case 'recover': {
        const { incident_id, task_id } = read(recoverBody, body);
        if (!recover) throw new AppBridgeError('unavailable');
        return fix(async () => ({ status: await recover(incident_id, task_id, abort.signal) }));
      }
    }
    throw new AppBridgeError('missing');
  }

  async function asOperator(request: Request, path: string) {
    if (request.method === 'GET' && path === 'approvals') return { approvals: plans.list() };
    const id = path.startsWith('approvals/') ? path.slice('approvals/'.length) : '';
    if (request.method !== 'POST' || !planId.test(id)) throw new AppBridgeError('missing');
    const { approve } = read(z.strictObject({ approve: z.boolean() }), await parseJson(request, 256));
    // Checked before the answer is taken, so the plan stays open and the owner can press again.
    if (approve) {
      const { policy: key } = changes[plans.get(id).action] ?? {};
      if (key && policy()[key] === false) throw new AppBridgeError('forbidden', 'The person who runs this machine has switched this change off for the Console.');
      notBusy();
    }
    return { approval: plans.decide(id, approve) };
  }

  return {
    async handle(request: Request, server: Pick<Bun.Server<unknown>, 'timeout'>, who: 'broker' | 'operator') {
      const url = new URL(request.url), path = url.pathname.slice('/broker/'.length);
      if (url.search) throw new AppBridgeError('missing');
      if (abort.signal.aborted) throw new AppBridgeError('unavailable');
      server.timeout(request, 0); // Each command has a limit of its own.
      return reply(await (who === 'broker' ? asBroker : asOperator)(request, path));
    },
    /** The app manager's own queue, updates and backups, which an approved change must not cross. */
    waitFor(work: () => boolean) { otherWork = work; },
    running: () => plans.running() || fixes.size > 0,
    async close() {
      abort.abort();
      await Promise.allSettled([...fixes, plans.close()]);
    },
  };
}
