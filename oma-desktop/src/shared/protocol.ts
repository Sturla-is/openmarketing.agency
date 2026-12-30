/** What the app and its helper say to each other: one JSON object for each line, over the helper's stdin and stdout. */
import { StringDecoder } from 'node:string_decoder';

export type Ports = { gateway: number; workspace: number; dashboard: number; console: number; appManager: number; camofox: number };
export const portNames = ['gateway', 'workspace', 'dashboard', 'console', 'appManager', 'camofox'] as const satisfies readonly (keyof Ports)[];

/** The first line the helper reads. */
export type StartRequest = {
  dir: string;
  /** The agent's own copy of this version, and the Console's. */
  agentDir: string;
  consoleDir: string;
  /** The agents' browser in the payload, when the app was built with one. */
  browserDir?: string;
  node: string;
  ports: Ports;
  /** At most this many agents work at the same time (`kanban.max_in_progress`). */
  maxAgents: number;
  /** The environment all of OMA's processes get: `OMA_DESKTOP=1`, the rest of the shared contract, and PATH. */
  desktop: Record<string, string>;
};
export type Command = { do: 'stop' };

export type Stage = 'prepare' | 'agents' | 'console';
export type HelperEvent =
  | { event: 'stage'; stage: Stage }
  | { event: 'ready' }
  /** A part stopped by itself and is being started again, or runs again. */
  | { event: 'part'; part: string; running: boolean }
  /** OMA can't go on. `reason` is for the log, never for the person. `code`: the disk is full (`fullDiskCode`). */
  | { event: 'failed'; reason: string; code?: string }
  | { event: 'stopped' };

/** Splits a stream into its JSON lines. A line that isn't JSON is skipped: a library may print one. A chunk can end inside a letter. */
export function lineReader<T>(use: (message: T) => void) {
  const letters = new StringDecoder('utf8');
  let rest = '';
  return (chunk: string | Buffer) => {
    const lines = (rest + (typeof chunk === 'string' ? chunk : letters.write(chunk))).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('{')) continue;
      let message: T;
      try { message = JSON.parse(line) as T; } catch { continue; }
      use(message);
    }
  };
}
