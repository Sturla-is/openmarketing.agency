// The Console's switch for the session sandbox. Turning it on can download the image, and both ways restart the supervisor
// that answers the Console, so a detached worker does it, as for updates and backups.
import { randomUUID } from 'node:crypto';
import { lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AppBridgeError } from './host-app-manager';
import { readSandboxSetting, setSandboxEnabled } from './sandbox-setting';
import { stackOperationRunning } from './stack-operation';
import { alive, launchDetached, readRecord, saveRecord, unfinished, workerLost } from './stack-update';

const stages = ['checking', 'restarting'] as const;
export type SandboxStage = typeof stages[number];
const journalSchema = z.strictObject({
  schema: z.literal(1), id: z.uuid(), enabled: z.boolean(), state: z.enum(['queued', 'running', 'done', 'failed']), stage: z.enum(stages),
  started_at: z.iso.datetime(), finished_at: z.iso.datetime().optional(), pid: z.number().int().positive().optional(), message: z.string().max(1000).optional(),
});
type Journal = z.infer<typeof journalSchema>;
export type SandboxOperation = Omit<Journal, 'schema' | 'pid'>;
export type SandboxControl = { operation(): SandboxOperation | null; set(enabled: boolean): Promise<void> };

const logName = 'oma-sandbox.log', journalPath = (oma: string) => join(oma, 'sandbox-operation.json');
const details = `The host's .oma/logs/${logName} has the details.`;
const revertedMessage = `Your agents didn't start again with this change, so OMA took it back. ${details}`;
const brokenMessage = `Your agents didn't start again. Run oma doctor on the host; .oma/logs/${logName} has the details.`;
const interruptedMessage = 'This was interrupted. Run oma sandbox status on the host.';
const text = (error: unknown) => error instanceof Error ? error.message : String(error);

export function createSandboxControl(directory: string, { ready, launch = dir => launchDetached(dir, '_sandbox-apply', logName) }: {
  ready(): boolean; launch?(directory: string): Promise<void>;
}): SandboxControl {
  const oma = join(directory, '.oma');
  const last = (): Journal | null => {
    const journal = readRecord(journalPath(oma), journalSchema);
    return !journal ? null : workerLost(journal) ? { ...journal, state: 'failed', message: interruptedMessage } : journal;
  };
  return {
    operation() {
      const journal = last();
      return journal && { id: journal.id, enabled: journal.enabled, state: journal.state, stage: journal.stage, started_at: journal.started_at,
        finished_at: journal.finished_at, message: journal.message };
    },
    async set(enabled) {
      const prior = last();
      if (!ready() || stackOperationRunning(oma) || prior && unfinished(prior)) throw new AppBridgeError('busy');
      saveRecord(journalPath(oma), { schema: 1, id: randomUUID(), enabled, state: 'queued', stage: enabled ? 'checking' : 'restarting',
        started_at: new Date().toISOString() } satisfies Journal);
      try { await launch(directory); }
      catch { rmSync(journalPath(oma), { force: true }); throw new AppBridgeError('unavailable'); }
    },
  };
}

/** The detached worker. *enable* checks everything and saves the choice; it returns what the owner should know. */
export async function runQueuedSandbox(directory: string, { enable, restart }: { enable(): Promise<string | undefined>; restart(): Promise<unknown> }) {
  const oma = join(directory, '.oma');
  if (!lstatSync(oma).isDirectory()) return;
  let journal = readRecord(journalPath(oma), journalSchema);
  if (!journal || !unfinished(journal) || journal.pid && journal.pid !== process.pid && alive(journal.pid)) return;
  const update = (change: Partial<Journal>) => saveRecord(journalPath(oma), journal = { ...journal!, ...change });
  const finish = (state: 'done' | 'failed', message?: string) => {
    update({ state, finished_at: new Date().toISOString(), message: message?.slice(0, 1000) });
    if (state === 'failed') process.exitCode = 1;
  };
  update({ state: 'running', pid: process.pid });
  console.log(`${new Date().toISOString()} Turning the session sandbox ${journal.enabled ? 'on' : 'off'}`);
  let before: boolean | undefined, note: string | undefined;
  try { before = readSandboxSetting(oma).enabled; } catch { /* Damaged: this change replaces it. */ }
  try {
    // Its reasons are written for the owner and say what to do.
    if (journal.enabled) note = await enable();
    else await setSandboxEnabled(oma, false);
  } catch (error) {
    console.error(`oma: ${text(error)}`);
    return finish('failed', text(error));
  }
  try {
    update({ stage: 'restarting' });
    await restart();
    finish('done', note);
  } catch (error) {
    console.error(`oma: ${text(error)}`);
    try {
      await setSandboxEnabled(oma, before);
      await restart();
      finish('failed', revertedMessage);
    } catch (again) {
      console.error(`oma: ${text(again)}`);
      finish('failed', brokenMessage);
    }
  }
}
