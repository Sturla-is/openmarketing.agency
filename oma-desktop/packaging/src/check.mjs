/**
 * Proves that the payload is complete: it copies it to a folder with a space in its name, makes this Mac look like one
 * without developer tools (clean-mac.mjs), and starts every part with nothing of this computer's environment.
 *
 *   node src/check.mjs [payload] [--data <folder>]     --data keeps the downloaded browsers for the next run
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, constants, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { cleanMac } from './clean-mac.mjs';
import { files } from './macho.mjs';
import { faults, openPage, servicesOf } from './services.mjs';
import { run } from './files.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' } } });
const clone = (from, to) => cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
// A short path: the broker's socket has to fit in 103 characters.
const work = realpathSync(mkdtempSync('/private/tmp/oma-check-')), payload = join(work, 'My Apps', 'payload'), home = join(work, 'home');
const data = resolve(values.data ?? join(work, 'browsers')), dir = join(work, 'OMA Data');
for (const folder of [join(work, 'My Apps'), home, data]) mkdirSync(folder, { recursive: true });
clone(resolve(positionals[0] ?? 'build/payload'), payload);
const info = JSON.parse(readFileSync(join(payload, 'payload.json'), 'utf8')), at = path => join(payload, path);
const { runtime } = JSON.parse(readFileSync(at('agent/manifest.json'), 'utf8'));
const state = () => new Map([...files(payload)].map(file => { const { size, mtimeNs } = statSync(file, { bigint: true }); return [file, `${size} ${mtimeNs}`]; }));
const mac = cleanMac(payload), before = state(), results = [];

async function check(name, action) {
  const start = Date.now();
  let note = '', ok = true;
  try { note = String(await action() ?? '').trim().split('\n')[0].slice(0, 110); } catch (error) { ok = false; note = error.message.trim().split('\n').slice(-8).join('\n     '); }
  results.push(ok);
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name} (${((Date.now() - start) / 1000).toFixed(1)} s) ${note}\n`);
}
const expect = (value, message) => { if (!value) throw new Error(message); return value; };
const freePort = () => new Promise(done => { const server = createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); }); });

const { prepare } = await import(pathToFileURL(at('start/first-start.mjs')).href);
let ready;
await check('first start: the downloads', async () => { ready = await prepare({ payload, data }); return Object.keys(info.firstStart).join(', '); });
if (!ready) process.exit(1);
await check('second start: nothing to download', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('It wanted to download something.'); };
  try { const start = Date.now(); await prepare({ payload, data }); return `${Date.now() - start} ms`; } finally { globalThis.fetch = real; }
});

const env = { ...ready.env, HOME: home, TMPDIR: home, LANG: 'en_US.UTF-8' }, options = { env, cwd: home };
const tool = (name, ...args) => mac.run(at(`bin/${name}`), args, options);
for (const [name, argument] of [['node', '--version'], ['npm', '--version'], ['npx', '--version'], ['python3', '--version'], ['ffmpeg', '-version'], ['ffprobe', '-version'], ['uv', '--version'], ['rg', '--version'], ['gh', '--version']]) {
  await check(`starts: ${name}`, () => tool(name, argument));
}
await check('starts: the agent', () => mac.run(at('agent/bin/hermes'), ['--version'], { ...options, env: { ...env, HERMES_HOME: join(home, 'h') } }));
await check('the agent\'s Python packages load', () => mac.run(at('bin/python3'), ['-c',
  'import ssl, sqlite3, numpy, PIL, lxml, cryptography, uvloop, tornado.speedups; numpy.linalg.inv(numpy.eye(3)); print("numpy", numpy.__version__, "and 7 more")'],
{ ...options, env: { ...env, PYTHONPATH: at(join('agent', runtime.sitePackages)), PYTHONDONTWRITEBYTECODE: '1' } }));
await check('git clones over https', async () => { await tool('git', 'clone', '--quiet', '--depth', '1', 'https://github.com/octocat/Hello-World.git', join(home, 'clone')); return tool('git', '--version'); });
await check('Chromium draws a page', async () => {
  const page = await mac.run(ready.chromium, ['--no-sandbox', '--use-mock-keychain', '--password-store=basic', `--user-data-dir=${join(home, 'chromium')}`, '--dump-dom', 'data:text/html,<p>draws</p>'], options);
  return expect(page.includes('<p>draws</p>'), page) && 'draws';
});
await check('the command sandbox runs a command and hides a file', async () => {
  const own = join(home, 'own'), settings = join(home, 'srt.json'), secret = join(home, 'secret.txt');
  mkdirSync(own);
  writeFileSync(secret, 'secret');
  writeFileSync(settings, JSON.stringify({ network: { allowedDomains: [], deniedDomains: [] }, filesystem: { denyRead: ['/'], allowRead: ['/usr', '/bin', '/System', '/dev', '/private/var/select', '/private/var/db/dyld', own], allowWrite: [own], denyWrite: ['/tmp/claude'] } }));
  const said = await run(at(info.node), [join(at(info.sandboxRuntime), 'dist', 'cli.js'), '--settings', settings, '-c', `cd '${own}' && echo inside; cat '${secret}' || echo hidden`], { env, cwd: own });
  return expect(said.includes('inside') && said.includes('hidden') && !/^secret$/m.test(said), said) && 'inside, and the file is hidden';
});

// It makes a sandbox of its own, so it runs without clean-mac.mjs, but with nothing of this computer's environment.
if (info.camofox) await check('the agents\' browser opens a page through OMA\'s web proxy', async () => {
  const port = await freePort(), own = join(work, 'Browser Data'), broker = join(own, '.oma', 'sandbox'), token = randomBytes(32).toString('hex'), children = [];
  const start = async (program, args, more) => {
    const child = spawn(program, args, { cwd: home, stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...more } });
    let said = '';
    child.stderr.on('data', text => { said += text; });
    children.push(child);
    return new Promise((done, fail) => { child.stdout.once('data', text => done(String(text))); child.once('close', () => fail(new Error(said.slice(-1500)))); });
  };
  const proxy = `import socket, sys
from hermes_cli.oma_broker.webproxy import BROWSER, serve
listener = socket.create_server(("127.0.0.1", 0)); running = serve([listener], lambda given: BROWSER if given == sys.argv[1] else None)
print(listener.getsockname()[1], flush=True); sys.stdin.read(); running.close()`;
  try {
    const way = Number(await start(at('bin/python3'), ['-c', proxy, token], { PYTHONPATH: [at('agent/oma-agent'), at(join('agent', runtime.sitePackages))].join(':'), PYTHONDONTWRITEBYTECODE: '1', HERMES_HOME: join(home, 'h') }));
    mkdirSync(join(broker, 'camofox'), { recursive: true, mode: 0o700 });
    writeFileSync(join(broker, 'camofox', 'access.json'), JSON.stringify({ token, port: way }), { mode: 0o600 });
    await start(at(info.node), [join(at(info.browser), 'bin', 'start.mjs'), '--stdin'], { OMA_DESKTOP_DIR: own, CAMOFOX_URL: `http://127.0.0.1:${port}` });
    const key = readFileSync(join(own, '.oma', 'camofox.key'), 'utf8').trim();
    return await openPage(port, key);
  } finally {
    // Both end when their input does. Only our own two children get anything from here.
    for (const child of children.reverse()) await new Promise(done => { if (child.exitCode !== null) done(); child.once('close', done); child.stdin.end(); setTimeout(() => child.kill('SIGKILL'), 45_000).unref(); });
  }
});

// The whole of OMA, as the app starts it: its helper, with the agent and the Console copied to the data folder. It gets no
// network, so whatever it still wanted to download or update would fail here.
await check('OMA starts without any network', async () => {
  const names = ['gateway', 'workspace', 'dashboard', 'console', 'appManager', 'camofox'], ports = Object.fromEntries(await Promise.all(names.map(async name => [name, await freePort()])));
  const agentDir = join(dir, '.oma', 'agent-runtime', 'releases', 'check'), consoleDir = join(dir, '.oma', 'console-runtime', 'check'), start = Date.now();
  for (const [from, to] of [[at(info.agent), agentDir], [at(info.console), consoleDir]]) { mkdirSync(join(to, '..'), { recursive: true, mode: 0o700 }); clone(from, to); }
  const copied = Date.now() - start;
  const helper = mac.startOffline(at('helper/oma-helper'), [], { env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C' }, cwd: dir, stdio: 'pipe' });
  const ended = new Promise(done => helper.once('close', done));
  let log = '';
  helper.stderr.on('data', text => { log += text; });
  try {
    await new Promise((done, fail) => {
      let lines = '';
      helper.stdout.on('data', text => { lines += text; if (lines.includes('"event":"ready"')) done(); });
      ended.then(() => fail(new Error(`The helper ended.\n${lines}\n${log.slice(-1500)}`)));
      setTimeout(() => fail(new Error(`Not ready after 5 minutes.\n${lines}\n${log.slice(-1500)}`)), 300_000).unref();
      helper.stdin.write(`${JSON.stringify({ dir, agentDir, consoleDir, ...(info.browser && { browserDir: at(info.browser) }), node: at(info.node), ports, maxAgents: 2, desktop: { ...ready.env, OMA_DESKTOP: '1', OMA_DESKTOP_DIR: dir, OMA_DESKTOP_STATE_DIR: join(dir, '.oma', 'desktop'), OMA_SANDBOX_BACKEND: 'desktop' } })}\n`);
    });
    const seconds = ((Date.now() - start) / 1000).toFixed(0), page = await fetch(`http://127.0.0.1:${ports.console}/`);
    expect(page.ok && (await page.text()).includes('<html'), `The Console answered ${page.status}.`);
    const missing = faults(servicesOf(helper.pid), join(dir, '.oma', 'desktop'));
    expect(!missing.length, `${missing.join('\n')}`);
    return `ready after ${seconds} s, ${(copied / 1000).toFixed(0)} s of it for the copies; the gateway and the broker have their settings`;
  } finally {
    helper.stdin.write('{"do":"stop"}\n'); // it stops every part itself, and then ends
    const late = setTimeout(() => helper.kill('SIGKILL'), 60_000);
    await ended;
    clearTimeout(late);
  }
});
await check('nothing wrote into the app\'s own folder', () => {
  const after = state(), changed = [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file));
  expect(!changed.length, `Changed: ${changed.slice(0, 5).map(file => relative(payload, file)).join(', ')}`);
});
const passed = results.filter(Boolean).length;
process.stdout.write(`${passed} of ${results.length} passed\n`);
if (passed === results.length) rmSync(work, { recursive: true, force: true }); else process.stdout.write(`Left for a look: ${work}\n`);
process.exit(passed === results.length ? 0 : 1);
