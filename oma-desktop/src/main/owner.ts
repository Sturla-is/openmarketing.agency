/**
 * The one account of this installation. The Console needs an owner with a password; here the computer's own login already says who
 * it is, so OMA makes the account, keeps a random password in the system's key store and signs the window in by itself.
 */
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJson } from '../shared/files';
import type { AgentSettings, Installation } from './key-source';

/** Electron's safeStorage: the Keychain on a Mac, DPAPI on Windows. */
export interface SecretStore { encryptString(text: string): Buffer; decryptString(data: Buffer): string }
type Saved = { installationId: string; password: string; secret: string };
export type RunAction = (action: 'status' | 'register' | 'reset-password' | 'configure-agents', input?: object) => Promise<string>;

const email = 'owner@oma-desktop.app'; // The Console wants an address. Nothing is ever sent to it.
// The Console asks for upper and lower case letters, a number and a symbol; the rest is 192 random bits.
const newPassword = () => `Aa1!${randomBytes(24).toString('base64url')}`;

/** Runs the Console's own command for its host, with the input on stdin and never as an argument. */
export function ownerBootstrap(node: string, consoleDir: string, env: Record<string, string>): RunAction {
  const prefix = 'oma-owner-bootstrap-v1:';
  return (action, input) => new Promise((resolve, reject) => {
    const child = execFile(node, [join('.owner-bootstrap', 'scripts', 'owner-bootstrap.js'), action], {
      cwd: consoleDir, env, encoding: 'utf8', maxBuffer: 4096, killSignal: 'SIGKILL', timeout: action === 'configure-agents' ? 300_000 : 60_000,
    }, (error, stdout) => {
      // Its error text could quote the input, so it is dropped.
      if (error || !stdout.startsWith(prefix)) reject(new Error(`The Console could not do ${action}.`));
      else resolve(stdout.slice(prefix.length).trim());
    });
    child.stdin?.on('error', () => { /* its exit says more */ });
    child.stdin?.end(input && JSON.stringify(input));
  });
}

/** The Console that runs now: its command for the host, and its address. */
export type OpenConsole = { run: RunAction; url: string };

export class Owner {
  private current: (Saved & { fresh: boolean }) | undefined;

  constructor(private readonly options: { file: string; keysFile: string; secrets: SecretStore; appVersion: string; request?: typeof fetch }) {}

  /** The password and the secret are kept only as the key store's unreadable text. Without the key store they are not kept. */
  private save(saved: Saved) {
    const lock = (text: string) => this.options.secrets.encryptString(text).toString('base64');
    let locked = {};
    try { locked = { password: lock(saved.password), secret: lock(saved.secret) }; } catch { /* the next start makes a new password */ }
    writeJson(this.options.file, { installationId: saved.installationId, ...locked });
  }

  /** What was saved. New parts are made and saved for what is missing, or what the key store doesn't give back: another Mac, a
   * removed Keychain item, or a person who said no. */
  private mine() {
    if (this.current) return this.current;
    const { installationId = randomUUID(), password, secret } = readJson<Partial<Saved>>(this.options.file, {});
    const open = (text: string) => this.options.secrets.decryptString(Buffer.from(text, 'base64'));
    if (password && secret) {
      try { return this.current = { installationId, password: open(password), secret: open(secret), fresh: false }; } catch { /* made again below */ }
    }
    this.current = { installationId, password: newPassword(), secret: randomBytes(32).toString('hex'), fresh: true };
    this.save(this.current); // First: a crash after the next step then still leaves a password that works.
    return this.current;
  }

  installation(): Installation {
    const { installationId: id, secret } = this.mine();
    return { id, secret, appVersion: this.options.appVersion };
  }

  /** A signed-in session for the window. Makes the account at the first start. */
  async signIn({ run, url }: OpenConsole): Promise<string> {
    const reset = async (password: string) => {
      if (await run('reset-password', { password }) !== 'password-reset') throw new Error('The Console could not set the password.');
    };
    let mine = this.mine();
    if (await run('status') !== 'ready') {
      const answer = await run('register', { email, password: mine.password });
      if (answer !== 'registered') throw new Error(`The Console could not make the account (${answer}).`);
    } else if (mine.fresh) await reset(mine.password);
    let token = await this.login(url, mine.password);
    if (!token) { // The password was changed elsewhere. This computer's login is what counts here.
      mine = { ...mine, password: newPassword() };
      await reset(mine.password);
      this.save(mine);
      token = await this.login(url, mine.password);
    }
    if (!token) throw new Error('The Console refused its own account.');
    this.current = { ...mine, fresh: false };
    return token;
  }

  needsKeys() { return !readJson<{ givenAt?: string }>(this.options.keysFile, {}).givenAt; }

  /** Gives the agents their keys. Nothing of them stays with the app. */
  async giveKeys({ run }: OpenConsole, settings: AgentSettings) {
    const answer = await run('configure-agents', settings);
    if (answer !== 'agents-configured' && answer !== 'agents-kept') throw new Error(`The agents did not take their keys (${answer}).`);
    writeJson(this.options.keysFile, { givenAt: new Date().toISOString() });
  }

  private async login(url: string, password: string): Promise<string | undefined> {
    const answer = await (this.options.request ?? fetch)(`${url}/api/v1/auth/jwt/login`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000), body: new URLSearchParams({ username: email, password }),
    });
    if (!answer.ok) {
      await answer.body?.cancel();
      if (answer.status >= 500 || answer.status === 429) throw new Error(`The Console answered ${answer.status} to the sign-in.`);
      return undefined;
    }
    const { access_token: token } = await answer.json() as { access_token?: unknown };
    if (typeof token !== 'string') throw new Error('The Console gave no session.');
    return token;
  }
}
