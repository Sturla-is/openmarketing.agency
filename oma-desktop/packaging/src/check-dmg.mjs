/**
 * Opens the DMG as a person does: mounts it, copies the app out of it, checks the signature and every program in it, starts
 * the app, renders a short video in a session of its agents, and checks that all this changed nothing in the app.
 *
 *   node src/check-dmg.mjs [file.dmg] [--data <folder with the browsers>]     without --data the app downloads them, as for a person
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { audit } from './audit.mjs';
import { builtDmg } from './built.mjs';
import { run } from './files.mjs';
import { clone, renderInSession } from './oma.mjs';
import { faults, openPage, servicesOf, untilGone } from './services.mjs';
import { checkShipped } from './shipped.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const { values, positionals } = parseArgs({ allowPositionals: true, options: { data: { type: 'string' } } });
const product = JSON.parse(readFileSync(join(here, 'product.json'), 'utf8'));
const dmg = positionals[0] ? resolve(positionals[0]) : await builtDmg(join(here, 'build'));
const work = realpathSync(mkdtempSync('/private/tmp/oma-dmg-')), volume = join(work, 'volume'), app = join(work, 'My Apps', `${product.name}.app`), dir = join(work, 'OMA Data'), payload = join(app, 'Contents', 'Resources', 'payload');
const pass = text => process.stdout.write(`PASS ${text}\n`);
const verify = () => run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);

await run('/usr/bin/hdiutil', ['verify', '-quiet', dmg]);
for (const folder of [volume, dirname(app), join(dir, '.oma', 'desktop')]) mkdirSync(folder, { recursive: true, mode: 0o700 });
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

// The installed app takes keys only from its server. This note says that the agents have theirs, so the start goes on without.
writeFileSync(join(dir, '.oma', 'desktop', 'keys.json'), JSON.stringify({ givenAt: new Date().toISOString() }), { mode: 0o600 });
for (const name of ['chromium', 'camofox']) {
  const kept = values.data && join(resolve(values.data), '.oma', name);
  if (kept && existsSync(kept)) clone(kept, join(dir, '.oma', name));
}
const log = join(dir, '.oma', 'logs', 'oma-app.log'), read = () => existsSync(log) ? readFileSync(log, 'utf8') : '', start = Date.now();
const child = spawn(join(app, 'Contents', 'MacOS', product.name), ['--use-mock-keychain', '--password-store=basic'],
  { env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, OMA_DESKTOP_DIR: dir }, stdio: 'ignore' });
const ended = new Promise(done => child.once('close', done));
try {
  while (!read().includes('OMA is ready.')) {
    if (child.exitCode !== null || child.signalCode !== null || Date.now() - start > 300_000) throw new Error(`The app didn't get ready:\n${read().slice(-2000)}`);
    await wait(500);
  }
  const size = async folder => (Number((await run('/usr/bin/du', ['-sk', folder])).split('\t')[0]) * 1024 / 1e9).toFixed(1);
  pass(`the app starts with all its parts in ${((Date.now() - start) / 1000).toFixed(0)} s, ${values.data ? 'with the browsers there already' : 'with its downloads'}. On the disk: the app ${await size(app)} GB, its data ${await size(dir)} GB`);
  const missing = faults(servicesOf(child.pid), join(dir, '.oma', 'desktop'));
  if (missing.length) throw new Error(missing.join('\n'));
  pass('the gateway and the broker have OMA_DESKTOP and OMA_DESKTOP_STATE_DIR');
  if (existsSync(join(payload, 'browser'))) {
    const { camofox } = JSON.parse(readFileSync(join(dir, '.oma', 'desktop', 'ports.json'), 'utf8'));
    pass(`the agents' browser opens a page: ${await openPage(camofox, readFileSync(join(dir, '.oma', 'camofox.key'), 'utf8').trim())}`);
  }
  pass(`an agent's session renders a video: ${await renderInSession({ root: child.pid, payload, own: [payload, dir], out: join(here, 'build', 'render-dmg'), say: text => process.stdout.write(`  ${text}\n`) })}`);
} finally {
  child.kill('SIGTERM'); // our own child: a normal quit, in which the app stops its parts itself
  const late = setTimeout(() => child.kill('SIGKILL'), 90_000);
  await ended;
  clearTimeout(late);
}
pass(`the app leaves nothing running: ${await untilGone(dir)}`);
await verify();
pass('all this changed nothing in the app');
rmSync(work, { recursive: true, force: true });
