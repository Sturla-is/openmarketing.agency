/**
 * Renders a short video in a session of OMA, as a campaign does it the first time. It starts all of OMA from the payload with
 * nothing of this computer's environment, and the session is the agents' real one: its sandbox lets a command read OMA's own
 * programs and those of macOS, and no others.
 *
 *   node src/check-render.mjs [payload] [--data <folder with the browsers>] [--out <folder>] [--film library-type] [--range 0-89]
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { clone, renderInSession, startOma } from './oma.mjs';
import { sayWhatIsLeft, untilGone } from './services.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { data: { type: 'string', default: 'build/data' }, out: { type: 'string', default: 'build/render' }, film: { type: 'string' }, range: { type: 'string' } } });
const say = text => process.stdout.write(`${text}\n`);
// A short path, as the broker's socket has to fit in 103 characters, and one with a space, as on a person's Mac.
const work = realpathSync(mkdtempSync('/private/tmp/oma-render-')), payload = join(work, 'My Apps', 'payload'), dir = join(work, 'OMA Data'), home = join(work, 'home');
sayWhatIsLeft(work);
for (const folder of [join(work, 'My Apps'), dir, home, resolve(values.data)]) mkdirSync(folder, { recursive: true, mode: 0o700 });
clone(resolve(positionals[0] ?? 'build/payload'), payload);
const data = realpathSync(resolve(values.data)), { prepare } = await import(pathToFileURL(join(payload, 'start', 'first-start.mjs')).href);
const { env: tools } = await prepare({ payload, data });
const oma = await startOma({ payload, tools, dir, home });
try {
  say(`OMA runs after ${oma.seconds.toFixed(0)} s`);
  say(`PASS ${await renderInSession({ root: oma.pid, payload, own: [payload, dir, data], out: resolve(values.out), say, film: values.film, range: values.range })}`);
} finally { await oma.stop(); }
say(`After OMA stopped, ${await untilGone(dir)}`);
rmSync(work, { recursive: true, force: true });
