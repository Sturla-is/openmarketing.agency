/**
 * The one account of this installation. The Console needs an owner with a password; here the computer's own login already says who
 * it is, so OMA makes the account, keeps a random password in the system's key store and signs the window in by itself.
 *
 * Setting a new password also ends every connection the owner made to OMA (from Claude, for example). So that happens only after the
 * Console has refused the saved one, and what was saved must be there at the next start, whatever the key store does.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJson } from '../shared/files';
import type { AgentSettings, Installation } from './key-source';

/** Electron's safeStorage: the Keychain on a Mac, DPAPI on Windows. */
export interface SecretStore { encryptString(text: string): Buffer; decryptString(data: Buffer): string }
type Secrets = { password: string; secret: string };
type Saved = Secrets & { installationId: string };
/** On disk: `locked`, which only the key store can read, or once that has refused `plain`, in a file that only this user can read. */
type Kept = { installationId?: string; locked?: string; plain?: Partial<Secrets> };
export type RunAction = (action: 'status' | 'register' | 'reset-password' | 'configure-agents', input?: object) => Promise<string>;

const email = 'owner@oma-desktop.app'; // The Console wants an address. Nothing is ever sent to it.
// The Console asks for upper and lower case letters, a number and a symbol; the rest is 192 random bits.
const newPassword = () => `Aa1!${randomBytes(24).toString('base64url')}`;

/** Runs the Console's own command for its host, with the input on stdin and never as an argument. It ends with `signal`. */
export function ownerBootstrap(node: string, consoleDir: string, env: Record<string, string>, signal: AbortSignal): RunAction {
  const prefix = 'oma-owner-bootstrap-v1:';
  return (action, input) => new Promise((resolve, reject) => {
    const child = execFile(node, [join('.owner-bootstrap', 'scripts', 'owner-bootstrap.js'), action], {
      cwd: consoleDir, env, signal, encoding: 'utf8', maxBuffer: 4096, killSignal: 'SIGKILL', timeout: action === 'configure-agents' ? 300_000 : 60_000,
    }, (error, stdout) => {
      // Its error text could quote the input, so it is dropped.
      if (error || !stdout.startsWith(prefix)) reject(new Error(`The Console could not do ${action}.`));
      else resolve(stdout.slice(prefix.length).trim());
    });
    child.stdin?.on('error', () => { /* its exit says more */ });
    child.stdin?.end(input && JSON.stringify(input));
  });
}

/** The Console that runs now: its command for the host, and its address. `signal` ends with it. */
export type OpenConsole = { run: RunAction; url: string; signal: AbortSignal };

export class Owner {
  private current: Saved | undefined;
  /** The key store has refused once. It may do so again after each update of an app without a company's signature. */
  private refused = false;

  constructor(private readonly options: { file: string; keysFile: string; secrets: SecretStore; appVersion: string; log?(text: string): void; request?: typeof fetch }) {}

  private refuse() {
    this.refused = true;
    this.options.log?.("The system's key store refused, so OMA keeps its own password in a private file.");
  }

  private save({ installationId, ...secrets }: Saved) {
    let kept: Kept = { plain: secrets };
    if (!this.refused) {
      try { kept = { locked: this.options.secrets.encryptString(JSON.stringify(secrets)).toString('base64') }; } catch { this.refuse(); }
    }
    writeJson(this.options.file, { installationId, ...kept });
  }

  /** What was saved. All of it is made new when a part is missing, or when the key store doesn't give it back: another Mac, a removed
   * Keychain item, or a person who said no. The key server knows an installation by its secret, so a new one needs a new id too. */
  private mine() {
    if (this.current) return this.current;
    const { installationId, locked, plain } = readJson<Kept>(this.options.file, {});
    let { password, secret } = plain ?? {};
    this.refused = Boolean(plain);
    if (!plain && locked) {
      try { ({ password, secret } = JSON.parse(this.options.secrets.decryptString(Buffer.from(locked, 'base64'))) as Secrets); } catch { this.refuse(); }
    }
    if (installationId && password && secret) return this.current = { installationId, password, secret };
    this.current = { installationId: randomUUID(), password: newPassword(), secret: randomBytes(32).toString('hex') };
    this.save(this.current); // Before anything uses them.
    return this.current;
  }

  installation(): Installation {
    const { installationId: id, secret } = this.mine();
    return { id, secret, appVersion: this.options.appVersion };
  }

  /** A signed-in session for the window. Makes the account at the first start. */
  async signIn({ run, url, signal }: OpenConsole): Promise<string> {
    const { password } = this.mine();
    if (await run('status') !== 'ready') {
      const answer = await run('register', { email, password });
      if (answer !== 'registered') throw new Error(`The Console could not make the account (${answer}).`);
    }
    let token = await this.login(url, password, signal);
    if (!token) { // It was changed in the Console, or the saved one was lost. This computer's login is what counts here.
      if (await run('reset-password', { password }) !== 'password-reset') throw new Error('The Console could not set the password.');
      token = await this.login(url, password, signal);
    }
    if (!token) throw new Error('The Console refused its own account.');
    return token;
  }

  needsKeys() { return !readJson<{ givenAt?: string }>(this.options.keysFile, {}).givenAt; }

  /** Gives the agents their keys. Nothing of them stays with the app. */
  async giveKeys({ run }: OpenConsole, settings: AgentSettings) {
    const answer = await run('configure-agents', settings);
    if (answer !== 'agents-configured' && answer !== 'agents-kept') throw new Error(`The agents did not take their keys (${answer}).`);
    writeJson(this.options.keysFile, { givenAt: new Date().toISOString() });
  }

  /** Undefined only when the Console says that the password is wrong. Every other refusal is an error. */
  private async login(url: string, password: string, signal: AbortSignal): Promise<string | undefined> {
    const answer = await (this.options.request ?? fetch)(`${url}/api/v1/auth/jwt/login`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), body: new URLSearchParams({ username: email, password }),
    });
    const { access_token: token, detail } = await answer.json().catch(() => ({})) as { access_token?: unknown; detail?: unknown };
    if (answer.status === 400 && detail === 'LOGIN_BAD_CREDENTIALS') return undefined;
    if (!answer.ok) throw new Error(`The Console answered ${answer.status} to the sign-in.`);
    if (typeof token !== 'string') throw new Error('The Console gave no session.');
    return token;
  }
}
