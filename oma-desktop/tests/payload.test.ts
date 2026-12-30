import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { forgetOldCopies, installCopies, openPayload, payloadSettings } from '../src/main/payload';
import { layout } from '../src/shared/layout';

let dir: string, root: string;
const put = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oma-payload-'));
  root = join(dir, 'payload');
  put('payload.json', JSON.stringify({ agent: 'agent', console: 'console', node: 'bin/node', path: 'bin', ca: 'ca/all.pem', sandboxRuntime: 'sandbox' }));
  put('agent/manifest.json', '{}');
  put('agent/oma-source-revision', 'one');
  put('console/.next/BUILD_ID', 'one');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('each version gets a copy of its own, and the old one goes once the new one runs', async () => {
  const at = layout(join(dir, 'OMA')), first = await installCopies(openPayload(root), at);
  writeFileSync(join(first.agentDir, 'made-while-running'), '');
  assert.deepEqual(await installCopies(openPayload(root), at), first);
  assert.ok(existsSync(join(first.agentDir, 'made-while-running')) && !existsSync(join(root, 'agent', 'made-while-running')));
  put('agent/oma-source-revision', 'two');
  mkdirSync(join(at.agentReleases, 'not-a-version'));
  mkdirSync(`${first.agentDir}.new`);
  const second = await installCopies(openPayload(root), at);
  assert.equal(readFileSync(join(second.agentDir, 'oma-source-revision'), 'utf8'), 'two');
  assert.ok(existsSync(first.agentDir));
  await forgetOldCopies(second);
  assert.deepEqual(readdirSync(at.agentReleases).sort(), [second.agentDir.split('/').at(-1), 'not-a-version'].sort());
  assert.equal(readdirSync(at.consoleReleases).length, 1);
});

test('the settings come from the payload and from its first-start step', async () => {
  const seen: number[] = [], read = () => payloadSettings(openPayload(root), dir, new AbortController().signal, done => seen.push(done));
  assert.deepEqual(await read(), { PATH: `${join(root, 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, OMA_DESKTOP_CA_FILE: join(root, 'ca/all.pem') });
  put('start/first-start.mjs', 'export const prepare = async ({ payload, data, onProgress }) => { onProgress({ step: "browser", done: 0.5 }); return { env: { PATH: payload, DATA: data } }; };');
  assert.deepEqual(await read(), { PATH: root, DATA: dir, OMA_DESKTOP_CA_FILE: join(root, 'ca/all.pem') });
  assert.deepEqual(seen, [0.5]);
  assert.throws(() => openPayload(dir), /no payload/);
});
