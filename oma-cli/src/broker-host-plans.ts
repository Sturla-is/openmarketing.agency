/**
 * Changes the broker asked for, kept until the owner decides. A plan runs only after `decide`, which the service calls for
 * the Console's operator key alone, and at most once: the answer is taken in one step, before anything else can run. Plans
 * live in memory, so a restart of OMA forgets them and nothing half-approved is left.
 */
import { randomBytes } from 'node:crypto';
import { AppBridgeError } from './host-app-manager';

export type Asker = { profile: string; campaign_id: string | null };
export type Prepared = { title: string; steps: string[]; target: string | null; irreversible: boolean;
  /** Everything the change depends on, as one hash. */
  revision: string };
export type ChangeRequest = { id: string; command: string; input: object };
/** The shape the Console shows, the same as for campaign actions (`oma_broker/approvals.py`). */
export type HostApproval = {
  id: string; agent: string; campaign_id: string | null; target: string | null; action: string; summary: string; details: string[];
  irreversible: boolean; created_at: string; expires_at: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'refused' | 'expired'; result: string | null;
};
type Stored = ChangeRequest & { view: HostApproval; revision: string; ends: number; settled: boolean };
type Work = { prepare(command: string, input: object): Promise<Prepared>; execute(change: ChangeRequest): Promise<{ ok: boolean; text: string }> };

const day = 24 * 60 * 60_000;
export const maxWaiting = 16, planLife = day;
export const planId = /^host-[a-f0-9]{32}$/;

export function brokerPlans({ prepare, execute }: Work, now: () => number = Date.now) {
  const plans = new Map<string, Stored>();
  let last: Promise<void> = Promise.resolve();
  let unfinished = 0, closing = false;
  const at = (time: number) => new Date(time).toISOString();
  function settle(plan: Stored, state: 'done' | 'failed' | 'refused' | 'expired', result: string) {
    Object.assign(plan.view, { state, result });
    plan.settled = true;
    plan.ends = now() + day;
  }
  function sweep() {
    for (const [id, plan] of plans) {
      if (plan.ends > now() || plan.view.state === 'running') continue;
      if (plan.settled) plans.delete(id);
      else settle(plan, 'expired', 'Nobody answered in time. The agent has to ask again.');
    }
  }
  function find(id: string) {
    sweep();
    const plan = plans.get(id);
    if (!plan) throw new AppBridgeError('missing', 'OMA has no such request. OMA may have restarted since: look at the state now, and ask again if it is still needed.');
    return plan;
  }
  async function run(plan: Stored) {
    if (closing) return;
    try {
      if ((await prepare(plan.command, plan.input)).revision !== plan.revision) {
        return settle(plan, 'failed', 'Something changed since the agent asked, so OMA did nothing. The agent has to look again and ask again.');
      }
      const { ok, text } = await execute({ id: plan.id, command: plan.command, input: plan.input });
      settle(plan, ok ? 'done' : 'failed', text);
    } catch (error) {
      settle(plan, 'failed', error instanceof AppBridgeError ? error.message : 'The change failed. Check the app history on the host.');
    }
  }
  return {
    /** The same open request twice is one plan. One that no longer fits the host makes room for the new one. */
    add(command: string, input: object, by: Asker, { title, steps, target, irreversible, revision }: Prepared): HostApproval {
      sweep();
      if (closing) throw new AppBridgeError('unavailable');
      const open = [...plans.values()].filter(plan => !plan.settled);
      const same = open.find(plan => plan.command === command && plan.view.agent === by.profile && plan.view.campaign_id === by.campaign_id &&
        JSON.stringify(plan.input) === JSON.stringify(input));
      if (same && (same.revision === revision || same.view.state === 'running')) return { ...same.view };
      if (same) settle(same, 'expired', 'Something changed, so the agent asked again.');
      else if (open.length >= maxWaiting) throw new AppBridgeError('busy', 'Too many changes wait for the owner already.');
      const id = `host-${randomBytes(16).toString('hex')}`, ends = now() + planLife;
      const view: HostApproval = { id, agent: by.profile, campaign_id: by.campaign_id, target, action: command, summary: title, details: steps, irreversible,
        created_at: at(now()), expires_at: at(ends), state: 'pending', result: null };
      plans.set(id, { id, command, input, view, revision, ends, settled: false });
      return { ...view };
    },
    get: (id: string): HostApproval => ({ ...find(id).view }),
    list(): HostApproval[] { sweep(); return [...plans.values()].map(plan => ({ ...plan.view })).reverse(); },
    /** The owner's answer. Only the operator route may call this. */
    decide(id: string, approve: boolean): HostApproval {
      const plan = find(id);
      if (closing) throw new AppBridgeError('unavailable');
      if (plan.view.state !== 'pending') throw new AppBridgeError('stale', 'This was answered already, or its time is over.');
      if (approve) {
        plan.view.state = 'running';
        unfinished++;
        last = last.then(() => run(plan)).finally(() => { unfinished--; });
      } else settle(plan, 'refused', 'The owner said no.');
      return { ...plan.view };
    },
    running: () => unfinished > 0,
    async close() { closing = true; await last; plans.clear(); },
  };
}
