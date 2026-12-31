/** Keeps the helper running, and with it every part of OMA: starts it, starts it again after a crash, and stops it cleanly. */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { lineReader, type Command, type HelperEvent, type StartRequest } from '../shared/protocol';

export type EngineEvents = {
  /** `again`: OMA ran before and is being started again. */
  starting(again: boolean): void;
  /**
   * Runs before OMA counts as started, for example to sign the window in. An error here counts as a failed start. `life` ends with
   * this helper, or when OMA is stopped: whatever still runs then must change nothing any more.
   */
  ready(request: StartRequest, life: AbortSignal): Promise<void>;
  /** OMA runs. Never called for a helper that ended while `ready` was at work. */
  running(request: StartRequest): void;
  /** It failed too often. Nothing runs until `start` is called again. */
  gaveUp(reason: string, error: unknown): void;
};
export type EngineParts = {
  prepare(signal: AbortSignal): Promise<StartRequest>;
  spawn(): ChildProcessWithoutNullStreams;
  /** Stops what may be left when no helper runs: before each one, and after it. */
  sweep(): Promise<unknown>;
  log(text: string): void;
  wait?(ms: number, signal: AbortSignal): Promise<void>;
  now?(): number;
  /** How long a clean stop may take before the helper is ended. The browser alone may need 25 seconds to save its sign-ins. */
  stopMs?: number;
  /** How long its last lines may take after its end. */
  lastWordsMs?: number;
};

/** Another try alone doesn't help, so the person hears about it at once. */
export class NeedsPerson extends Error {}
/** Something outside this computer that may work a moment later, such as the network right after a login. */
export class TryAgain extends Error {}

const words = (error: unknown) => error instanceof Error ? error.message : String(error);

/** For a step that fails in the same way at each try, unless it says `TryAgain`. */
export async function onlyWithPerson<T>(action: () => T | Promise<T>): Promise<T> {
  try { return await action(); } catch (error) { throw error instanceof TryAgain ? error : new NeedsPerson(words(error), { cause: error }); }
}

/** Waits between tries. After the last one OMA gives up, unless it ran well for ten minutes. */
export const waits = [1_000, 5_000, 15_000];
const wellMs = 600_000;

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

export class Engine {
  private stopping = new AbortController();
  private running: Promise<void> | undefined;

  constructor(private readonly parts: EngineParts, private readonly events: EngineEvents) {}

  start() {
    if (this.running) return;
    this.stopping = new AbortController();
    this.running = this.keepRunning(this.stopping.signal).finally(() => { this.running = undefined; });
  }

  /** Resolves when nothing of OMA runs any more. */
  async stop() {
    this.stopping.abort();
    await this.running;
  }

  private async keepRunning(stopped: AbortSignal) {
    const { wait = pause, now = () => performance.now(), log } = this.parts;
    let tries = 0, ran = false;
    while (!stopped.aborted) {
      this.events.starting(ran);
      let readyAt: number | undefined, failure: unknown;
      try { failure = await this.once(stopped, () => { readyAt = now(); ran = true; }); } catch (error) { failure = error; }
      if (stopped.aborted) return;
      log(`OMA stopped by itself: ${words(failure)}`);
      if (readyAt !== undefined && now() - readyAt > wellMs) tries = 0;
      if (failure instanceof NeedsPerson || tries === waits.length) { this.events.gaveUp(words(failure), failure); return; }
      await wait(waits[tries++], stopped);
    }
  }

  /** One life of the helper. Returns why it ended, as an error. */
  private async once(stopped: AbortSignal, onReady: () => void): Promise<unknown> {
    // After a crash of the whole app, its parts still run and hold their ports. `prepare` would then give OMA another address.
    await this.parts.sweep();
    if (stopped.aborted) return undefined;
    const request = await this.parts.prepare(stopped);
    if (stopped.aborted) return undefined;
    const helper = this.parts.spawn(), send = (message: StartRequest | Command) => { helper.stdin.write(`${JSON.stringify(message)}\n`); };
    const over = new AbortController(), life = AbortSignal.any([stopped, over.signal]);
    let failure: unknown = new Error('the helper ended'), timer: ReturnType<typeof setTimeout> | undefined;
    const ended = new Promise<void>(resolve => {
      // Its last line, with the reason, can come after its end: `close` is after both. A program that holds its output open must not
      // hold up the next start.
      helper.once('close', () => resolve());
      helper.once('exit', () => {
        over.abort();
        const late = setTimeout(resolve, this.parts.lastWordsMs ?? 2_000);
        helper.once('close', () => clearTimeout(late));
      });
      helper.once('error', error => { failure = error; over.abort(); resolve(); });
    });
    const stop = () => {
      send({ do: 'stop' });
      timer ??= setTimeout(() => helper.kill('SIGKILL'), this.parts.stopMs ?? 60_000);
    };
    helper.stdin.on('error', () => { /* it is gone; its exit is what counts */ });
    createInterface({ input: helper.stderr }).on('line', line => this.parts.log(line)); // whole lines, also when they come in pieces
    helper.stdout.on('data', lineReader<HelperEvent>(message => {
      if (message.event === 'failed') failure = Object.assign(new Error(message.reason), { code: message.code });
      else if (message.event === 'part') this.parts.log(`${message.part} ${message.running ? 'runs again' : 'stopped and is started again'}`);
      else if (message.event === 'ready' && !life.aborted) {
        this.events.ready(request, life).then(() => {
          if (life.aborted) return;
          onReady();
          this.events.running(request);
        }, error => {
          if (life.aborted) return;
          failure = error;
          stop();
        });
      }
    }));
    stopped.addEventListener('abort', stop, { once: true });
    send(request);
    try {
      if (stopped.aborted) stop();
      await ended;
    } finally {
      clearTimeout(timer);
      stopped.removeEventListener('abort', stop);
      await this.parts.sweep();
    }
    return failure;
  }
}
