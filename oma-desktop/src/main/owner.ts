/**
 * The one account of this installation. The Console needs an owner with a password; here the computer's own login already says who
 * it is, so OMA makes the account and signs the window in by itself.
 *
 * The owner may change the email and the password, and a new password ends every connection that they made to OMA (from Claude, for
 * example). So the app never uses or sets either of them after the account is made: it makes the session itself, for the one owner in
 * the Console's data.
 */
import { execFile } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { consoleEnv } from '../shared/console-env';
import { readJson, writeJson } from '../shared/files';
import { markName, processMark } from '../shared/layout';
import type { StartRequest } from '../shared/protocol';
import type { AgentSettings, Installation } from './key-source';

/** Electron's safeStorage: the Keychain on a Mac, DPAPI on Windows. */
export interface SecretStore { encryptString(text: string): Buffer; decryptString(data: Buffer): string }
type Saved = { installationId: string; secret: string };
/** On disk: `locked`, which only the key store can read, or once that has refused `plain`, in a file that only this user can read. */
type Kept = { installationId?: string; locked?: string; plain?: { secret?: string } };
export type RunAction = (action: 'status' | 'register' | 'session' | 'configure-agents', input?: object) => Promise<string>;

const email = 'owner@oma-desktop.app'; // The Console wants an address. Nothing is ever sent to it.
// The Console asks for upper and lower case letters, a number and a symbol; the rest is 192 random bits.
const newPassword = () => `Aa1!${randomBytes(24).toString('base64url')}`;

const prefix = 'oma-owner-bootstrap-v1:';
/** Reads the one owner in the Console's data, as its own command for the host does for `status`. */
const readOwner = `const { DatabaseSync } = require('node:sqlite'), { consoleDatabasePath } = require('./.owner-bootstrap/lib/db');
const data = new DatabaseSync(consoleDatabasePath(), { readOnly: true, timeout: 5000 });
process.stdout.write('${prefix}' + JSON.stringify(data.prepare('SELECT id, session_version AS version FROM users WHERE slot = 1').get()));`;

/** A session of 30 days, as the Console's own sign-in makes it (`signAccessToken` in oma-console/lib/server/identity/tokens.ts). */
export function sessionToken({ id, version }: { id: string; version: number }, signingKey: string, now = Date.now()): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const text = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, aud: ['fastapi-users:auth'], session_version: version, exp: Math.floor(now / 1000) + 30 * 86_400 })}`;
  return `${text}.${createHmac('sha256', signingKey).update(text).digest('base64url')}`;
}

/**
 * Runs the Console's own command for its host, with the input on stdin and never as an argument. It ends with `signal`. After a crash of
 * the app nobody gives that signal, so it has a mark too, and the next start finds it.
 */
export function ownerBootstrap(request: Pick<StartRequest, 'dir' | 'ports' | 'desktop' | 'node' | 'consoleDir'>, signal: AbortSignal): RunAction {
  const { node, consoleDir } = request, env = consoleEnv({ ...request, desktop: { ...request.desktop, [markName]: processMark(request.dir, 'app').slice(markName.length + 1) } });
  const run = (action: string, args: string[], input?: object) => new Promise<string>((resolve, reject) => {
    const child = execFile(node, args, {
      cwd: consoleDir, env, signal, encoding: 'utf8', maxBuffer: 4096, killSignal: 'SIGKILL', timeout: action === 'configure-agents' ? 300_000 : 60_000,
    }, (error, stdout) => {
      // Its error text could quote the input, so it is dropped.
      if (error || !stdout.startsWith(prefix)) reject(new Error(`The Console could not do ${action}.`));
      else resolve(stdout.slice(prefix.length).trim());
    });
    child.stdin?.on('error', () => { /* its exit says more */ });
    child.stdin?.end(input && JSON.stringify(input));
  });
  return async (action, input) => action !== 'session' ? run(action, [join('.owner-bootstrap', 'scripts', 'owner-bootstrap.js'), action], input)
    : sessionToken(JSON.parse(await run(action, ['-e', readOwner])) as { id: string; version: number }, readFileSync(join(env.OMA_DATA_DIR, '.signing-key'), 'utf8'));
}

/** The Console that runs now: its command for the host, and its address. `signal` ends with it. */
export type OpenConsole = { run: RunAction; url: string; signal: AbortSignal };

/**
 * For a window whose session has ended: true when it has a new one. Never in a circle, so once in 10 seconds. Between the end of a
 * helper and the next `ready` no Console runs. Then this does nothing, and that start signs the window in.
 */
export function signInAgain({ running, signIn, now = Date.now }: { running(): OpenConsole | undefined; signIn(console: OpenConsole): Promise<void>; now?(): number }) {
  let last = -Infinity;
  return async (): Promise<boolean> => {
    const console = running();
    if (!console || console.signal.aborted || now() - last < 10_000) return false;
    last = now();
    return signIn(console).then(() => true, () => false);
  };
}

export class Owner {
  private current: Saved | undefined;
  /** The key store didn't take the secret. It isn't asked again: a person who said no would get the same question at each start. */
  private refused = false;

  constructor(private readonly options: { file: string; keysFile: string; secrets: SecretStore; appVersion: string; log?(text: string): void; request?: typeof fetch }) {}

  private save({ installationId, secret }: Saved) {
    let kept: Kept = { plain: { secret } };
    if (!this.refused) {
      try { kept = { locked: this.options.secrets.encryptString(JSON.stringify({ secret })).toString('base64') }; } catch {
        this.refused = true;
        this.options.log?.("The system's key store refused, so OMA keeps this installation's secret in a private file.");
      }
    }
    writeJson(this.options.file, { installationId, ...kept });
  }

  /**
   * What this installation tells the key server. Both parts are made new when one is missing, or when the key store doesn't give the
   * secret back: another Mac, a removed Keychain item, or a person who said no. The server knows an installation by its secret, so a new one
   * needs a new id too.
   */
  private mine() {
    if (this.current) return this.current;
    const { installationId, locked, plain } = readJson<Kept>(this.options.file, {});
    let secret = plain?.secret;
    this.refused = Boolean(plain);
    if (!plain && locked) {
      try { ({ secret } = JSON.parse(this.options.secrets.decryptString(Buffer.from(locked, 'base64'))) as Saved); } catch {
        this.options.log?.("The system's key store didn't give this installation's secret back, so OMA makes a new one.");
      }
    }
    if (installationId && secret) return this.current = { installationId, secret };
    this.current = { installationId: randomUUID(), secret: randomBytes(32).toString('hex') };
    this.save(this.current); // Before anything uses them.
    return this.current;
  }

  installation(): Installation {
    const { installationId: id, secret } = this.mine();
    return { id, secret, appVersion: this.options.appVersion };
  }

  /** A signed-in session for the window. Makes the account at the first start. Whatever fails here, the account stays as it is. */
  async signIn({ run, url, signal }: OpenConsole): Promise<string> {
    if (await run('status') !== 'ready') {
      const answer = await run('register', { email, password: newPassword() });
      if (answer !== 'registered') throw new Error(`The Console could not make the account (${answer}).`);
    }
    const token = await run('session'), answer = await (this.options.request ?? fetch)(`${url}/api/v1/users/me`, {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    await answer.body?.cancel();
    if (!answer.ok) throw new Error(`The Console answered ${answer.status} to the sign-in.`);
    return token;
  }

  needsKeys() { return !readJson<{ givenAt?: string }>(this.options.keysFile, {}).givenAt; }

  /**
   * Gives the agents their keys. Nothing of them stays with the app. When the model or Composio doesn't confirm them, offline for example,
   * OMA still starts: the Console then shows the agent setup, and the next start gives the keys once more.
   */
  async giveKeys({ run }: OpenConsole, settings: AgentSettings) {
    const answer = await run('configure-agents', settings);
    if (answer === 'agents-unconfirmed') return this.options.log?.('The AI model or Composio did not confirm its key, so OMA opens with the agent setup.');
    if (answer !== 'agents-configured' && answer !== 'agents-kept') throw new Error(`The agents did not take their keys (${answer}).`);
    writeJson(this.options.keysFile, { givenAt: new Date().toISOString() });
  }
}
