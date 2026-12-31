/** Where everything of one OMA Desktop is on disk. The shape is the server version's, so the same code reads it. */
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export type Layout = ReturnType<typeof layout>;

export function layout(dir: string) {
  const oma = join(dir, '.oma'), state = join(oma, 'desktop'), sandbox = join(oma, 'sandbox');
  return {
    dir, oma, state, sandbox,
    agentHome: join(oma, 'agent'),
    console: join(oma, 'console'),
    static: join(oma, 'static'),
    keys: join(oma, 'keys'),
    logs: join(oma, 'logs'),
    camofox: join(oma, 'camofox'),
    /** The window's own cookies and cache. */
    window: join(oma, 'window'),
    agentReleases: join(oma, 'agent-runtime', 'releases'),
    consoleReleases: join(oma, 'console-runtime'),
    file: (name: 'activity' | 'control' | 'power' | 'ports' | 'installed' | 'keys' | 'owner' | 'preferences') => join(state, `${name}.json`),
    commands: join(state, 'commands'),
  };
}

/** The name of this installation in keys, marks and socket links. */
export const installName = (dir: string) => `oma-${createHash('sha256').update(dir).digest('hex').slice(0, 16)}`;

/**
 * Every process OMA starts has this in its environment, so none can be missed when OMA stops. It names exactly one folder, and one
 * start of the helper.
 */
export const markName = 'OMA_DESKTOP_RUN';
export const processMark = (dir: string, run: string) => `${markName}=${createHash('sha256').update(dir).digest('hex')}.${run}`;
