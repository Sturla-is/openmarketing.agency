/**
 * Opens the DMG as a person does, but shows nothing on the screen: mounts it, copies the app out of it, checks the signature and
 * every program in it, starts all of OMA from the app, renders a short video in a session of its agents, and checks that all this
 * changed nothing in the app.
 *
 *   node src/check-dmg.mjs [file.dmg] [--data <folder with the browsers>] [--downloaded] [--window]
 *
 *   --data        without it, the browsers are downloaded, as at a person's first start
 *   --downloaded  every file has the mark of a browser's download, and only the app itself is allowed, as after "Open Anyway"
 *   --window      starts the app itself, and so its window opens on the screen. Without it, the app's helper starts OMA
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import asar from '@electron/asar';

import { audit } from './audit.mjs';
import { builtDmg } from './built.mjs';
import { run } from './files.mjs';
import { clone, programsOf, renderInSession, startEach, startOma } from './oma.mjs';
import { faults, openPage, sayWhatIsLeft, servicesOf, untilGone } from './services.mjs';
import { checkShipped } from './shipped.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' }, downloaded: { type: 'boolean' }, window: { type: 'boolean' } } });
const product = JSON.parse(readFileSync(join(here, 'product.json'), 'utf8'));
const dmg = positionals[0] ? resolve(positionals[0]) : await builtDmg(join(here, 'build'));
const work = realpathSync(mkdtempSync('/private/tmp/oma-dmg-')), volume = join(work, 'volume'), app = join(work, 'My Apps', `${product.name}.app`), dir = join(work, 'OMA Data'), home = join(work, 'home');
sayWhatIsLeft(work);
const payload = join(app, 'Contents', 'Resources', 'payload'), MARK = 'com.apple.quarantine';
const pass = text => process.stdout.write(`PASS ${text}\n`);
const verify = () => run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
const size = async folder => (Number((await run('/usr/bin/du', ['-sk', folder])).split('\t')[0]) * 1024 / 1e9).toFixed(1);

/** The app itself. The installed app takes keys only from its server; this note says that the agents have theirs, so it goes on without. */
async function startApp() {
  writeFileSync(join(dir, '.oma', 'desktop', 'keys.json'), JSON.stringify({ givenAt: new Date().toISOString() }), { mode: 0o600 });
  const log = join(dir, '.oma', 'logs', 'oma-app.log'), read = () => existsSync(log) ? readFileSync(log, 'utf8') : '', start = Date.now();
  const child = spawn(join(app, 'Contents', 'MacOS', product.name), ['--use-mock-keychain', '--password-store=basic', `--oma-data-dir=${dir}`],
    { env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME }, stdio: 'ignore' }); // an installed app reads no folder from its environment
  const ended = new Promise(done => child.once('close', done));
  async function stop() {
    child.kill('SIGTERM'); // our own child: a normal quit, in which the app stops its parts itself
    const late = setTimeout(() => child.kill('SIGKILL'), 90_000);
    await ended;
    clearTimeout(late);
  }
  while (!read().includes('OMA is ready.')) {
    if (child.exitCode !== null || child.signalCode !== null || Date.now() - start > 300_000) { await stop(); throw new Error(`The app didn't get ready:\n${read().slice(-2000)}`); }
    await wait(500);
  }
  return { pid: child.pid, stop };
}

/** The app's own code for the copies of the agent and the Console, out of the app. It decides whether macOS lets them run. */
async function appsCopies() {
  const code = join(work, 'code'), load = async name => { const loaded = await import(pathToFileURL(join(code, 'dist', ...name)).href); return loaded.default ?? loaded; };
  asar.extractAll(join(app, 'Contents', 'Resources', 'app.asar'), code);
  const { openPayload, installCopies } = await load(['main', 'payload.js']), { layout } = await load(['shared', 'layout.js']);
  return () => installCopies(openPayload(payload), layout(dir));
}

await run('/usr/bin/hdiutil', ['verify', '-quiet', dmg]);
for (const folder of [volume, dirname(app), home, join(dir, '.oma', 'desktop')]) mkdirSync(folder, { recursive: true, mode: 0o700 });
await run('/usr/bin/hdiutil', ['attach', '-quiet', '-readonly', '-nobrowse', '-mountpoint', volume, dmg]);
try {
  if (readlinkSync(join(volume, 'Applications')) !== '/Applications') throw new Error('The DMG has no link to the Applications folder.');
  await run('/usr/bin/ditto', [join(volume, `${product.name}.app`), app]);
} finally { await run('/usr/bin/hdiutil', ['detach', '-quiet', volume]); }
pass(`the DMG opens (${(statSync(dmg).size / 1e6).toFixed(0)} MB)`);
await verify();
pass('the app\'s signature verifies');
const { found, problems } = await audit(app);
if (problems.length) throw new Error(problems.join('\n'));
pass(`all ${found.length} programs in the app are for Apple silicon and macOS ${product.minimumMacOS} (but for the ones that README.md lists), each with a signature that verifies`);
pass(`the sandbox part and the session files are the ones of its revision: ${await checkShipped(payload)}`);
if (values.downloaded) {
  const mark = flags => `${flags};${Math.floor(Date.now() / 1000).toString(16)};Safari;`;
  await run('/usr/bin/xattr', ['-w', '-r', MARK, mark('0183'), app]);
  await run('/usr/bin/xattr', ['-w', MARK, mark('01c3'), app]);
  if (!(await run('/usr/bin/xattr', ['-p', MARK, join(payload, 'git', 'bin', 'git')])).startsWith('0183')) throw new Error('The files got no mark.');
  pass('every file has the mark of a download, and only the app itself is allowed');
}

for (const name of ['chromium', 'camofox']) {
  const kept = values.data && join(resolve(values.data), '.oma', name);
  if (kept && existsSync(kept)) clone(kept, join(dir, '.oma', name));
}
const start = Date.now(), seconds = () => ((Date.now() - start) / 1000).toFixed(0);
const prepare = async () => (await import(pathToFileURL(join(payload, 'start', 'first-start.mjs')).href)).prepare({ payload, data: dir });
const eachStarts = async () => { const { env: tools } = await prepare(); return (await startEach(programsOf({ payload, dir, tools }), { home, path: tools.PATH })).join(', '); };
if (values.downloaded) pass(`before OMA's start, each program starts: ${await eachStarts()}`);
const oma = values.window ? await startApp() : await startOma({ payload, tools: (await prepare()).env, dir, home, copies: await appsCopies() });
try {
  pass(`${values.window ? 'the app' : 'OMA'} starts with all its parts in ${seconds()} s, ${values.data ? 'with the browsers there already' : 'with its downloads'}. On the disk: the app ${await size(app)} GB, its data ${await size(dir)} GB`);
  const missing = faults(servicesOf(oma.pid), join(dir, '.oma', 'desktop'));
  if (missing.length) throw new Error(missing.join('\n'));
  pass('the gateway and the broker have OMA_DESKTOP and OMA_DESKTOP_STATE_DIR');
  pass(`each program starts, in the app and in its copies: ${await eachStarts()}`);
  if (existsSync(join(payload, 'browser'))) {
    const camofox = oma.ports?.camofox ?? JSON.parse(readFileSync(join(dir, '.oma', 'desktop', 'ports.json'), 'utf8')).camofox;
    pass(`the agents' browser opens a page: ${await openPage(camofox, readFileSync(join(dir, '.oma', 'camofox.key'), 'utf8').trim())}`);
  }
  pass(`an agent's session renders a video: ${await renderInSession({ root: oma.pid, payload, own: [payload, dir], out: join(here, 'build', 'render-dmg'), say: text => process.stdout.write(`  ${text}\n`) })}`);
} finally { await oma.stop(); }
pass(`OMA leaves nothing running: ${await untilGone(dir)}`);
await verify();
pass('all this changed nothing in the app');
rmSync(work, { recursive: true, force: true });
