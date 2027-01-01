import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { Engine, NeedsPerson, onlyWithPerson, TryAgain } from '../src/main/engine';
import { checkSettings, chooseKeySource, fileKeys, serverKeys } from '../src/main/key-source';
import { Owner, sessionToken, signInAgain, type OpenConsole, type RunAction } from '../src/main/owner';

const key = 'made-up-key-for-a-test', good = { provider: 'anthropic', modelId: 'a-model', modelKey: key, composioKey: 'made-up-tools-key', hostKeys: true };
const installation = { id: 'an-id', secret: 'made-up-secret', appVersion: '1.0.0' };
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'oma-keys-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('settings with anything wrong are refused whole, without a key in the message', () => {
  assert.deepEqual(checkSettings(JSON.stringify({ ...good, baseUrl: null })), good);
  for (const wrong of ['', 'null', '[]', key, JSON.stringify({ ...good, shell: key }), JSON.stringify({ ...good, hostKeys: key }), JSON.stringify({ ...good, modelKey: '' }), JSON.stringify({ ...good, composioKey: undefined }),
    JSON.stringify({ ...good, modelId: 1 }), JSON.stringify({ ...good, baseUrl: 'x'.repeat(5000) }),
    JSON.stringify({ ...good, modelId: 'é'.repeat(2100) })]) { // 4096 bytes is the Console's limit, and this has fewer characters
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

test('a network that is not there yet is asked again, and a real no needs the person', async () => {
  const saying = (status: number, body = '') => async () => new Response(body, { status });
  const broken = (code: string) => async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }); };
  const cutOff = async () => new Response(new ReadableStream({ start(stream) { stream.enqueue(Buffer.from('{')); stream.error(new TypeError('terminated')); } }));
  const read = (answer: () => Promise<Response>) => onlyWithPerson(() => serverKeys('https://keys.example', answer as unknown as typeof fetch).read(installation)).then(() => 'keys', error => error as Error);
  for (const answer of [broken('ENOTFOUND'), broken('ECONNREFUSED'), cutOff, async () => { throw new DOMException('too late', 'TimeoutError'); }, ...[408, 429, 500, 502, 503].map(status => saying(status, key))]) {
    const error = await read(answer);
    assert.ok(error instanceof TryAgain, String(error));
    assert.doesNotMatch(error.message, new RegExp(`${key}|${installation.secret}`));
  }
  for (const answer of [...[400, 401, 403, 404].map(status => saying(status)), saying(200, 'not JSON'), saying(200, JSON.stringify({ ...good, modelKey: '' }))]) {
    const error = await read(answer);
    assert.ok(error instanceof NeedsPerson && !(error instanceof TryAgain), String(error));
  }
  assert.ok(await onlyWithPerson(() => { throw new Error('There is no key source.'); }).catch(error => error) instanceof NeedsPerson);

  // At a login: twice there is no Wi-Fi yet, then the server answers.
  const answers = [broken('ENOTFOUND'), broken('ENOTFOUND'), saying(200, JSON.stringify(good))], waited: number[] = [];
  const got = await new Promise((resolve, reject) => {
    const engine = new Engine({
      prepare: async () => { resolve(await onlyWithPerson(() => serverKeys('https://keys.example', answers.shift() as unknown as typeof fetch).read(installation))); void engine.stop(); throw new Error('enough for this test'); },
      spawn: () => { throw new Error('nothing starts here'); }, sweep: async () => {}, log: () => {}, wait: async ms => { waited.push(ms); },
    }, { starting() {}, ready: async () => {}, running() {}, gaveUp: reject });
    engine.start();
  });
  assert.deepEqual([got, waited], [good, [1_000, 5_000]]);
});

test('a quit does not wait for the key server', async () => {
  let asked = () => {};
  const began = new Promise<void>(resolve => { asked = resolve; }), seen: string[] = [];
  const silent = ((_: URL, { signal }: RequestInit) => new Promise((_, reject) => { signal!.addEventListener('abort', () => reject(signal!.reason)); asked(); })) as unknown as typeof fetch;
  const engine = new Engine({
    prepare: async stopped => { await onlyWithPerson(() => serverKeys('https://keys.example', silent).read(installation, stopped)); throw new Error('no answer can come'); },
    spawn: () => { throw new Error('nothing starts here'); }, sweep: async () => {}, log: text => seen.push(text),
  }, { starting() {}, ready: async () => {}, running() {}, gaveUp: reason => seen.push(reason) });
  engine.start();
  await began;
  const from = performance.now();
  await engine.stop();
  assert.ok(performance.now() - from < 1_000);
  assert.deepEqual(seen, []);
});

test('an answer without an end is not read to its end', async () => {
  let sent = 0, ended = false;
  const endless = new ReadableStream({ pull(stream) { sent += 1000; stream.enqueue(Buffer.alloc(1000, 'x')); }, cancel() { ended = true; } });
  await assert.rejects(serverKeys('https://keys.example', (async () => new Response(endless)) as unknown as typeof fetch).read(installation), /not one short JSON object/);
  assert.ok(ended && sent < 10_000, `${sent} bytes`);
});

test('the developer file must be private, and the installed app never reads it', async () => {
  const file = join(dir, 'settings.json');
  writeFileSync(file, JSON.stringify(good), { mode: 0o600 });
  assert.deepEqual(await fileKeys(file).read(installation), good);
  assert.deepEqual(await chooseKeySource({ packaged: false, file, server: 'https://keys.example' })!.read(installation), good);
  assert.equal(chooseKeySource({ packaged: true, file }), undefined);
  assert.equal(chooseKeySource({ packaged: false, server: '' }), undefined);
  // A test build names a file in the home folder of the one person who tests it. That comes before any server.
  assert.deepEqual(await chooseKeySource({ packaged: true, home: dir, testFile: 'settings.json', server: 'https://keys.example' })!.read(installation), good);
  await assert.rejects(chooseKeySource({ packaged: true, home: join(dir, 'another'), testFile: 'settings.json' })!.read(installation));
  if (process.platform === 'win32') return; // no modes there, and a developer's file is that developer's to keep
  symlinkSync(file, join(dir, 'link.json'));
  await assert.rejects(fileKeys(join(dir, 'link.json')).read(installation), /private file/);
  chmodSync(file, 0o644);
  await assert.rejects(fileKeys(file).read(installation), /private file/);
});

/** A Console with one account, as owner-bootstrap.js and its API answer. */
function office({ answer = 'agents-configured' } = {}) {
  const calls: string[] = [], state: { password?: string; given?: object; unreadable?: boolean; forgets?: boolean; asked: number; status: number } = { asked: 0, status: 200 };
  const run: RunAction = async (action, input) => {
    calls.push(action);
    if (action === 'status') return state.password ? 'ready' : 'empty';
    if (action === 'session') return 'a-session';
    if (action === 'configure-agents') { state.given = input; return answer; }
    state.password = (input as { password: string }).password;
    return 'registered';
  };
  const request = (async (url: string, { headers }: { headers: Record<string, string> }) => {
    assert.deepEqual([url, headers.Authorization], ['http://127.0.0.1:1/api/v1/users/me', 'Bearer a-session']);
    return new Response('{}', { status: state.status });
  }) as unknown as typeof fetch;
  const turn = (data: Buffer) => Buffer.from(data.map(byte => byte ^ 0x5a));
  /** Each use may be a question to the person, as on a Mac after an update. `forgets`: another Mac, or a removed Keychain item. */
  const locked = () => { state.asked++; if (state.unreadable) throw new Error('locked'); };
  const secrets = { encryptString: (text: string) => { locked(); return turn(Buffer.from(text)); }, decryptString: (data: Buffer) => { locked(); if (state.forgets) throw new Error('not from here'); return turn(data).toString(); } };
  const console = { run, url: 'http://127.0.0.1:1', signal: new AbortController().signal };
  /** The app after a new start: it knows only what is in its files. */
  const start = () => new Owner({ file: join(dir, 'owner.json'), keysFile: join(dir, 'keys.json'), secrets, appVersion: '1.0.0', request });
  return { calls, state, console, start };
}

test('the first start makes the account; later ones only sign in, and never need or change its password', async () => {
  const { calls, state, console, start } = office(), first = start(), installation = first.installation();
  assert.equal(await first.signIn(console), 'a-session');
  assert.match(state.password!, /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^\w]).{30,72}$/);
  const saved = readFileSync(join(dir, 'owner.json'), 'utf8');
  assert.ok(!saved.includes(state.password!) && !saved.includes(installation.secret));
  assert.deepEqual(calls.splice(0), ['status', 'register', 'session']);
  const second = start();
  assert.equal(await second.signIn(console), 'a-session');
  assert.deepEqual(second.installation(), installation);
  // Whatever happens to the key store or to the Console, the account stays as the owner has it.
  state.unreadable = true;
  assert.equal(await start().signIn(console), 'a-session');
  rmSync(join(dir, 'owner.json'));
  assert.equal(await start().signIn(console), 'a-session');
  for (state.status of [400, 401, 403, 429, 503]) await assert.rejects(start().signIn(console), new RegExp(`answered ${state.status}`));
  assert.deepEqual([...new Set(calls)], ['status', 'session']);
});

test('a window that lost its session does nothing between the end of a Console and the next one, and then signs in at once', async () => {
  const { console, start } = office(), life = new AbortController(), seen: string[] = [];
  let running: OpenConsole | undefined, clock = 0;
  const again = signInAgain({ running: () => running, signIn: async one => { seen.push(one === running ? await start().signIn(one) : 'another'); }, now: () => clock });
  assert.equal(await again(), false, 'before the first one');
  running = { ...console, signal: life.signal };
  assert.equal(await again(), true);
  clock = 60_000;
  life.abort(); // The helper ended.
  assert.equal(await again(), false);
  assert.deepEqual(seen, ['a-session'], 'nobody asked the Console that is gone');
  running = { ...console };
  assert.equal(await again(), true, 'the one before didn\'t count as a try');
  clock += 9_000;
  assert.equal(await again(), false, 'never in a circle');
  clock += 1_000;
  assert.equal(await again(), true);
  const broken = signInAgain({ running: () => running, signIn: async () => { throw new Error('no'); } });
  assert.equal(await broken(), false);
});

test('the app makes the same session as the Console\'s own sign-in', async () => {
  const { readAccessToken } = await import(new URL('../../oma-console/lib/server/identity/tokens.ts', import.meta.url).href) as
    { readAccessToken(token: string, settings: { secretKey: string }): { sub: string; sessionVersion: number } | null };
  const id = randomUUID(), secretKey = 'made-up-signing-key-for-a-test-000', day = 86_400_000;
  assert.deepEqual(readAccessToken(sessionToken({ id, version: 3 }, secretKey), { secretKey }), { sub: id, sessionVersion: 3 });
  assert.ok(readAccessToken(sessionToken({ id, version: 0 }, secretKey, Date.now() - 29 * day), { secretKey }));
  assert.equal(readAccessToken(sessionToken({ id, version: 0 }, secretKey, Date.now() - 31 * day), { secretKey }), null);
  assert.equal(readAccessToken(sessionToken({ id, version: 0 }, 'another key'), { secretKey }), null);
});

const kept = () => JSON.parse(readFileSync(join(dir, 'owner.json'), 'utf8')) as { locked?: string; plain?: object };

test('a key store that refuses, from the first start on or after an update, moves the secret to a private file and is not asked again', () => {
  for (const before of [false, true]) {
    rmSync(join(dir, 'owner.json'), { force: true });
    const { state, start } = office();
    if (before) start().installation();
    state.unreadable = true; // The person says Deny to every question.
    state.asked = 0;
    const installation = start().installation(), questions = state.asked;
    assert.equal(questions, before ? 2 : 1);
    for (let i = 0; i < 3; i++) assert.deepEqual(start().installation(), installation);
    state.unreadable = false; // It stays there, whatever the person would answer later.
    assert.deepEqual(start().installation(), installation);
    assert.equal(state.asked, questions, 'no later start asks');
    assert.ok(kept().plain && !kept().locked);
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'owner.json')).mode & 0o777, 0o600);
  }
});

test('a key store that only lost the old secret keeps the new one, not in plain text', () => {
  const { state, start } = office(), first = start().installation();
  state.forgets = true;
  const second = start().installation();
  assert.notEqual(second.secret, first.secret);
  assert.ok(kept().locked && !kept().plain);
  assert.ok(!readFileSync(join(dir, 'owner.json'), 'utf8').includes(second.secret));
  state.forgets = false;
  assert.deepEqual(start().installation(), second);
});

test('a lost secret comes with a new installation, so the key server never sees an old one with another secret', () => {
  const { state, start } = office(), first = start().installation();
  state.unreadable = true;
  const second = start().installation();
  assert.notEqual(second.secret, first.secret);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(start().installation(), second);
});

test('what an earlier version of the app saved, with a password, is still the same installation', () => {
  const { start } = office(), turn = (text: string) => Buffer.from(Buffer.from(text).map(byte => byte ^ 0x5a)).toString('base64');
  for (const saved of [{ locked: turn('{"password":"old","secret":"s"}') }, { plain: { password: 'old', secret: 's' } }]) {
    writeFileSync(join(dir, 'owner.json'), JSON.stringify({ installationId: 'an-id', ...saved }));
    assert.deepEqual(start().installation(), { id: 'an-id', secret: 's', appVersion: '1.0.0' });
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

test('keys that nobody confirmed stop no start, and the next one gives them again', async () => {
  const { state, console, start } = office({ answer: 'agents-unconfirmed' });
  await start().giveKeys(console, good);
  assert.deepEqual(state.given, good);
  assert.equal(start().needsKeys(), true);
});

test('keys that the agents could not save do not count as given', async () => {
  const { console, start } = office({ answer: 'agents-failed' });
  await assert.rejects(start().giveKeys(console, good), /did not take their keys/);
  assert.equal(start().needsKeys(), true);
});
