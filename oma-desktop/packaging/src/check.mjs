/**
 * Proves that the payload is complete: it copies it to a folder with a space in its name, makes this Mac look like one
 * without developer tools (clean-mac.mjs), and starts every part with nothing of this computer's environment.
 *
 *   node src/check.mjs [payload] [--data <folder>]     --data keeps the downloaded browsers for the next run
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { cleanMac } from './clean-mac.mjs';
import { run } from './files.mjs';
import { files } from './macho.mjs';
import { clone, freePort, startOma } from './oma.mjs';
import { endChild, faults, openPage, sayWhatIsLeft, servicesOf, untilGone } from './services.mjs';
import { checkShipped, findTools } from './shipped.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' } } });
// A short path: the broker's socket has to fit in 103 characters.
const work = realpathSync(mkdtempSync('/private/tmp/oma-check-')), payload = join(work, 'My Apps', 'payload'), home = join(work, 'home');
sayWhatIsLeft(work);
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
function end() {
  const passed = results.filter(Boolean).length, all = passed === results.length;
  process.stdout.write(`${passed} of ${results.length} passed\n`);
  if (all) rmSync(work, { recursive: true, force: true });
  process.exit(all ? 0 : 1);
}
const expect = (value, message) => { if (!value) throw new Error(message); return value; };

await check('the sandbox part and the session files are the ones of its revision', () => checkShipped(payload));
const { prepare } = await import(pathToFileURL(at('start/first-start.mjs')).href);
let ready;
await check('first start: the downloads', async () => { ready = await prepare({ payload, data }); return Object.keys(info.firstStart).join(', '); });
if (!ready) end(); // nothing below works without it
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
await check('agents\' commands get Chromium, git and FFprobe', async () => {
  const found = findTools(ready.env.OMA_DESKTOP_TOOLS);
  for (const [name, file] of Object.entries(found)) await mac.run(file, [name === 'ffprobe' ? '-version' : '--version'], options);
  return Object.keys(found).join(', ');
});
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
    return new Promise((done, fail) => { child.once('error', fail); child.stdout.once('data', text => done(String(text))); child.once('close', () => fail(new Error(said.slice(-1500)))); });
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
    for (const child of children.reverse()) await endChild(child); // both end when their input does
  }
});

// The whole of OMA, as the app starts it: its helper, with the agent and the Console copied to the data folder. It gets no
// network, so whatever it still wanted to download or update would fail here.
await check('OMA starts without any network', async () => {
  const oma = await startOma({ payload, tools: ready.env, dir, home, start: mac.startOffline });
  try {
    const page = await fetch(`http://127.0.0.1:${oma.ports.console}/`);
    expect(page.ok && (await page.text()).includes('<html'), `The Console answered ${page.status}.`);
    const missing = faults(servicesOf(oma.pid), join(dir, '.oma', 'desktop'));
    expect(!missing.length, `${missing.join('\n')}`);
    return `ready after ${oma.seconds.toFixed(0)} s, ${oma.copied.toFixed(0)} s of it for the copies; the gateway and the broker have their settings`;
  } finally { await oma.stop(); }
});
await check('OMA leaves nothing running', () => untilGone(dir));
// With a network the agent also gets its plugins, in the background. That is why it waits.
await check('OMA starts with a network, and nothing asks for Apple\'s developer tools', async () => {
  const online = join(work, 'OMA Online');
  mkdirSync(online);
  const oma = await startOma({ payload, tools: ready.env, dir: online, home, start: mac.start });
  try { await wait(30_000); } finally { await oma.stop(); }
  const after = await untilGone(online, 90), refused = await mac.refused();
  expect(!refused.length, `On a clean Mac this opens Apple's dialog:\n${refused.join('\n')}`);
  return after;
});
await check('nothing wrote into the app\'s own folder', () => {
  const after = state(), changed = [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file));
  expect(!changed.length, `Changed: ${changed.slice(0, 5).map(file => relative(payload, file)).join(', ')}`);
});
end();
