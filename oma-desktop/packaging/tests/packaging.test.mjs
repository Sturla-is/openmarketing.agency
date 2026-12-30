import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

import { audit } from '../src/audit.mjs';
import { download, unpack } from '../src/files.mjs';
import { prepare } from '../src/first-start.mjs';
import { machO, newer } from '../src/macho.mjs';
import { faults, servicesOf } from '../src/services.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const work = mkdtempSync(join(tmpdir(), 'oma packaging '));
after(() => rmSync(work, { recursive: true, force: true }));
const json = name => JSON.parse(readFileSync(join(here, name), 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
const mac = { skip: process.platform !== 'darwin' };

/** Serves `body`, with parts, and counts the bytes it sent. */
async function served(body, use) {
  let sent = 0;
  const server = createServer((request, reply) => {
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0), part = body.subarray(from);
    sent += part.length;
    reply.writeHead(from ? 206 : 200, { 'content-length': part.length }).end(part);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try { await use(`http://127.0.0.1:${server.address().port}/file`, () => sent); } finally { server.close(); }
}

test('every download has an https address, a checksum and a size', () => {
  for (const [name, pin] of [...Object.entries(json('pins.json')), ...Object.entries(json('first-start.json'))]) {
    if (name === '//') continue;
    assert.match(pin.url, /^https:\/\//, name);
    assert.match(pin.sha256, /^[0-9a-f]{64}$/, name);
    assert.ok(pin.size > 0, name);
  }
});

test('a lost download goes on where it stopped', async () => {
  const body = Buffer.from('x'.repeat(5000)), file = join(work, 'a', 'file');
  await served(body, async (url, sent) => {
    mkdirSync(dirname(file));
    writeFileSync(`${file}.part`, body.subarray(0, 4000));
    await download({ url, sha256: sha(body), size: body.length }, file);
    assert.equal(sent(), 1000);
    assert.deepEqual(readFileSync(file), body);
    await download({ url, sha256: sha(body), size: body.length }, file); // it is there: nothing is fetched
    assert.equal(sent(), 1000);
  });
});

test('a file with another checksum is removed', async () => {
  const body = Buffer.from('changed'), file = join(work, 'b');
  await served(body, async url => {
    await assert.rejects(download({ url, sha256: sha('expected'), size: body.length }, file), /not the expected file/);
    assert.equal(existsSync(file) || existsSync(`${file}.part`), false);
  });
});

test('reads what a Mac program needs', mac, () => {
  const parts = machO(process.execPath);
  assert.ok(parts.some(part => part.arch === (process.arch === 'arm64' ? 'arm64' : 'x86_64') && /^\d+\.\d+$/.test(part.minimum)));
  assert.equal(machO(join(here, 'package.json')), null);
  assert.equal(newer('14.0', '13.5'), true);
  assert.equal(newer('13.5', '13.5'), false);
  assert.equal(newer('9.0', '13.5'), false);
});

/** A payload with one small browser in place of the two real ones. */
function tryPayload(name, url, body) {
  const payload = join(work, name, 'My App', 'payload'), data = join(work, name, 'data');
  mkdirSync(payload, { recursive: true });
  const pin = (folder, more) => ({ version: '1.0-beta.2', url, sha256: sha(body), size: body.length, folder, program: 'Browser.app/browser', ...more });
  writeFileSync(join(payload, 'payload.json'), JSON.stringify({ path: 'bin', node: 'bin/node', sandboxRuntime: 'srt', ca: 'ca.pem', sessionFiles: 'session', tools: ['git'], camofox: 'camofox',
    firstStart: { chromium: pin('.oma/chromium'), camoufox: pin('.oma/camofox/browser', { files: { 'version.json': '{"version":"1.0"}' } }) } }));
  return { payload, data };
}
function browserZip() {
  const folder = mkdtempSync(join(work, 'zip-'));
  mkdirSync(join(folder, 'in', 'Browser.app'), { recursive: true });
  writeFileSync(join(folder, 'in', 'Browser.app', 'browser'), 'browser');
  execFileSync('tar', ['-czf', join(folder, 'browser.tgz'), '-C', join(folder, 'in'), '.']);
  return readFileSync(join(folder, 'browser.tgz'));
}

test('the first start gets both browsers, and the next one downloads nothing', async () => {
  const body = browserZip();
  await served(body, async (url, sent) => {
    const { payload, data } = tryPayload('first', url, body), steps = [];
    const { env, camoufox, chromium } = await prepare({ payload, data, onProgress: step => steps.push(step) });
    assert.equal(readFileSync(camoufox, 'utf8'), 'browser');
    assert.equal(readFileSync(join(data, '.oma', 'camofox', 'browser', '1.0-beta.2', 'version.json'), 'utf8'), '{"version":"1.0"}');
    assert.equal(env.CAMOUFOX_EXECUTABLE_PATH, camoufox);
    assert.deepEqual(env.OMA_DESKTOP_TOOLS.split(delimiter), [join(payload, 'git'), dirname(chromium)]);
    assert.equal(env.PATH.split(delimiter)[0], join(payload, 'bin'));
    assert.equal(steps.at(-1).done, 1);
    assert.ok(steps.every(({ done }, i) => done >= (steps[i - 1]?.done ?? 0)));
    assert.equal(sent(), 2 * body.length);

    mkdirSync(join(data, '.oma', 'chromium', '0.9')); // an old version, and a start that was cut off
    rmSync(join(data, '.oma', 'chromium', '1.0-beta.2'), { recursive: true });
    await prepare({ payload, data });
    assert.equal(sent(), 3 * body.length);
    assert.deepEqual(readdirSync(join(data, '.oma', 'chromium')), ['1.0-beta.2']);
    await prepare({ payload, data });
    assert.equal(sent(), 3 * body.length);
    assert.deepEqual(readdirSync(payload), ['payload.json']); // nothing is written into the app
  });
});

test('a browser that is not the expected file is never used', async () => {
  const body = browserZip();
  await served(Buffer.from(body).fill(0, 40, 60), async url => {
    const { payload, data } = tryPayload('wrong', url, body);
    await assert.rejects(prepare({ payload, data }), /not the expected file/);
    assert.equal(existsSync(join(data, '.oma', 'chromium', '1.0-beta.2')), false);
  });
});

test('a zip is unpacked with the system\'s own tar', mac, async () => {
  writeFileSync(join(work, 'one.txt'), 'one');
  execFileSync('/usr/bin/zip', ['-qj', join(work, 'one.zip'), join(work, 'one.txt')]);
  await unpack(join(work, 'one.zip'), join(work, 'unzipped'));
  assert.equal(readFileSync(join(work, 'unzipped', 'one.txt'), 'utf8'), 'one');
});

test('a program with a changed byte can\'t be in the app', mac, async () => {
  const folder = join(work, 'programs'), program = join(folder, 'program');
  mkdirSync(folder);
  copyFileSync('/bin/ls', program);
  writeFileSync(join(folder, 'text'), 'no program');
  assert.deepEqual((await audit(folder)).problems, []);
  const bytes = readFileSync(program), text = bytes.lastIndexOf('usage:');
  bytes[text] ^= 1;
  writeFileSync(program, bytes);
  const { found, problems } = await audit(folder);
  assert.deepEqual(found.map(({ file }) => file), ['program']);
  assert.deepEqual(problems, ['program: its signature is broken']);
});

test('a service without the desktop settings is found', () => {
  const dir = '/a folder/.oma/desktop', all = `OMA_DESKTOP=1 OMA_DESKTOP_STATE_DIR=${dir} PATH=/usr/bin`;
  const gateway = { command: 'python hermes gateway run', environment: all }, broker = { command: 'python hermes --run-module hermes_cli.oma_broker serve', environment: all };
  assert.deepEqual(faults([gateway, broker], dir), []);
  assert.deepEqual(faults([gateway], dir), ["the broker doesn't run"]);
  assert.deepEqual(faults([gateway, { ...broker, environment: 'OMA_DESKTOP=1' }], dir), [`the broker has no OMA_DESKTOP_STATE_DIR=${dir}`]);
  assert.deepEqual(faults([{ ...gateway, environment: `OMA_DESKTOP=10 OMA_DESKTOP_STATE_DIR=${dir}` }, broker], dir), ['the gateway has no OMA_DESKTOP=1']);

});

// `ps` can't start inside a sandbox, so a sandboxed test run leaves this one out.
const canLook = process.platform === 'darwin' && spawnSync('/bin/ps', ['-o', 'pid=', '-p', String(process.pid)]).status === 0;
test('the settings of a program that runs are read', { skip: !canLook, timeout: 20_000 }, async () => {
  const dir = '/a folder/.oma/desktop';
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume(); console.log("up")', 'gateway', 'run'], { env: { OMA_DESKTOP: '1', OMA_DESKTOP_STATE_DIR: dir }, stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = once(child, 'close');
  try {
    await once(child.stdout, 'data');
    assert.deepEqual(faults(servicesOf(process.pid), dir), ["the broker doesn't run"]);
  } finally {
    child.stdin.end(); // it ends when its input does
    await ended;
  }
  assert.deepEqual(servicesOf(999_999_999), []);
});
