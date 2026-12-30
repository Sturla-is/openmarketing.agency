import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { checkSettings, chooseKeySource, fileKeys, serverKeys } from '../src/main/key-source';
import { Owner, type RunAction } from '../src/main/owner';

const key = 'made-up-key-for-a-test', good = { provider: 'anthropic', modelId: 'a-model', modelKey: key, composioKey: 'made-up-tools-key', hostKeys: true };
const installation = { id: 'an-id', secret: 'made-up-secret', appVersion: '1.0.0' };
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'oma-keys-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('settings with anything wrong are refused whole, without a key in the message', () => {
  assert.deepEqual(checkSettings(JSON.stringify({ ...good, baseUrl: null })), good);
  for (const wrong of ['', 'null', '[]', key, JSON.stringify({ ...good, shell: key }), JSON.stringify({ ...good, hostKeys: key }), JSON.stringify({ ...good, modelKey: '' }), JSON.stringify({ ...good, composioKey: undefined }),
    JSON.stringify({ ...good, modelId: 1 }), JSON.stringify({ ...good, baseUrl: 'x'.repeat(5000) })]) {
    assert.throws(() => checkSettings(wrong), error => error instanceof Error && !error.message.includes(key), wrong.slice(0, 60));
  }
});

test('the server gets one private request for this installation', async () => {
  const asked: [string, RequestInit][] = [];
  const answer = (status: number, body: string) => (async (url: URL, init: RequestInit) => { asked.push([String(url), init]); return new Response(body, { status }); }) as unknown as typeof fetch;
  assert.deepEqual(await serverKeys('https://keys.example/oma', answer(200, JSON.stringify(good))).read(installation), good);
  const [url, { method, headers, body, redirect }] = asked[0];
  assert.equal(url, 'https://keys.example/oma/v1/desktop/installations');
  assert.deepEqual([method, redirect, (headers as Record<string, string>).Authorization], ['POST', 'error', 'Bearer made-up-secret']);
  assert.deepEqual(JSON.parse(String(body)), { installationId: 'an-id', appVersion: '1.0.0', platform: process.platform, arch: process.arch });
  await assert.rejects(serverKeys('https://keys.example', answer(403, key)).read(installation), /answered 403/);
  for (const address of ['http://keys.example', 'https://me:secret@keys.example']) assert.throws(() => serverKeys(address));
});

test('the developer file must be private, and the installed app never reads it', async () => {
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify(good), { mode: 0o600 });
  assert.deepEqual(await fileKeys(file).read(installation), good);
  assert.deepEqual(await chooseKeySource({ packaged: false, file, server: 'https://keys.example' })!.read(installation), good);
  assert.equal(chooseKeySource({ packaged: true, file }), undefined);
  assert.equal(chooseKeySource({ packaged: false, server: '' }), undefined);
  symlinkSync(file, join(dir, 'link.json'));
  await assert.rejects(fileKeys(join(dir, 'link.json')).read(installation), /private file/);
  chmodSync(file, 0o644);
  await assert.rejects(fileKeys(file).read(installation), /private file/);
});

/** A Console with one account, as owner-bootstrap.js and its sign-in answer. */
function office({ answer = 'agents-configured' } = {}) {
  const calls: string[] = [], state: { password?: string; given?: object; unreadable?: boolean } = {};
  const run: RunAction = async (action, input) => {
    calls.push(action);
    const { password } = (input ?? {}) as { password?: string };
    if (action === 'status') return state.password ? 'ready' : 'empty';
    if (action === 'configure-agents') { state.given = input; return answer; }
    state.password = password;
    return action === 'register' ? 'registered' : 'password-reset';
  };
  const request = (async (_: string, { body }: { body: URLSearchParams }) =>
    body.get('password') === state.password ? Response.json({ access_token: 'a-session' }) : new Response('', { status: 400 })) as unknown as typeof fetch;
  const turn = (data: Buffer) => Buffer.from(data.map(byte => byte ^ 0x5a));
  const locked = () => { if (state.unreadable) throw new Error('locked'); };
  const secrets = { encryptString: (text: string) => { locked(); return turn(Buffer.from(text)); }, decryptString: (data: Buffer) => { locked(); return turn(data).toString(); } };
  const console = { run, url: 'http://127.0.0.1:1' };
  /** The app after a new start: it knows only what is in its files. */
  const start = () => new Owner({ file: join(dir, 'owner.json'), keysFile: join(dir, 'keys.json'), secrets, appVersion: '1.0.0', request });
  return { calls, state, console, start };
}

test('the first start makes the account; later ones only sign in', async () => {
  const { calls, state, console, start } = office(), first = start(), installation = first.installation();
  assert.equal(await first.signIn(console), 'a-session');
  assert.match(state.password!, /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\w]).{30,72}$/);
  const saved = readFileSync(join(dir, 'owner.json'), 'utf8');
  assert.ok(!saved.includes(state.password!) && !saved.includes(installation.secret));
  const second = start();
  assert.equal(await second.signIn(console), 'a-session');
  assert.deepEqual(second.installation(), installation);
  assert.deepEqual(calls, ['status', 'register', 'status']);
});

test('a password that is lost or was changed is replaced, and the installation stays the same', async () => {
  const { state, console, start } = office(), first = start(), { id } = first.installation();
  await first.signIn(console);
  state.password = 'changed in the Console';
  assert.equal(await start().signIn(console), 'a-session');
  state.unreadable = true;
  for (let i = 0; i < 2; i++) {
    const again = start();
    assert.equal(await again.signIn(console), 'a-session');
    assert.equal(await again.signIn(console), 'a-session');
    assert.equal(again.installation().id, id);
  }
});

test('the agents get their keys once, and the app keeps none of them', async () => {
  const { state, console, start } = office();
  assert.equal(start().needsKeys(), true);
  await start().giveKeys(console, good);
  assert.deepEqual(state.given, good);
  assert.ok(!readFileSync(join(dir, 'keys.json'), 'utf8').includes(key));
  assert.equal(start().needsKeys(), false);
});

test('keys that the agents refuse do not count as given', async () => {
  const { console, start } = office({ answer: 'agents-failed' });
  await assert.rejects(start().giveKeys(console, good), /did not take their keys/);
  assert.equal(start().needsKeys(), true);
});
