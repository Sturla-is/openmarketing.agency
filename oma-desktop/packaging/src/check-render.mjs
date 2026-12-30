/**
 * Renders a short video with OMA's own film kit and only the payload's tools, on a Mac without developer tools
 * (clean-mac.mjs), as a campaign does it the first time: new project, its packages from npm, a few seconds of film. Then it
 * measures the file and saves one picture of it.
 *
 *   node src/check-render.mjs [payload] [--data <folder with the browsers>] [--out <folder>] [--film library-type] [--range 0-89]
 */
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { cleanMac } from './clean-mac.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { data: { type: 'string', default: 'build/data' }, out: { type: 'string', default: 'build/render' }, film: { type: 'string', default: 'library-type' }, range: { type: 'string', default: '0-89' } } });
const payload = realpathSync(resolve(positionals[0] ?? 'build/payload'));
mkdirSync(resolve(values.out), { recursive: true });
const out = realpathSync(resolve(values.out)), film = join(out, 'A Film'), home = join(out, 'home'), video = join(out, 'film.mp4');
const { prepare } = await import(pathToFileURL(join(payload, 'start', 'first-start.mjs')).href);
const ready = await prepare({ payload, data: resolve(values.data) }), mac = cleanMac(payload);
mkdirSync(home, { recursive: true });
// CHROME_PATH and PUPPETEER_EXECUTABLE_PATH are what an agent's command gets from OMA. It gets a launcher like this one too:
// Chromium can't make its own sandbox inside another.
const browser = join(out, 'chromium');
writeFileSync(browser, `#!/bin/sh\nexec '${ready.chromium.replaceAll("'", "'\\''")}' --no-sandbox --use-mock-keychain --password-store=basic "$@"\n`);
chmodSync(browser, 0o755);
const env = { ...ready.env, HOME: home, TMPDIR: home, LANG: 'en_US.UTF-8', CHROME_PATH: browser, PUPPETEER_EXECUTABLE_PATH: browser };
async function step(name, program, args, cwd = home) {
  const start = Date.now(), said = await mac.run(join(payload, 'bin', program), args, { env, cwd });
  process.stdout.write(`${name}: ${((Date.now() - start) / 1000).toFixed(0)} s\n`);
  return said;
}

const kit = join(payload, 'agent', 'oma-agent', 'oma-bundle', 'skills', 'video', 'cinetic', 'kit', 'scripts', 'new-film.mjs');
if (!existsSync(join(film, 'node_modules'))) await step('New film project, with its packages', 'node', [kit, film, '--name', 'Bluebird Coffee']);
rmSync(video, { force: true });
await step('Render', 'node', ['scripts/frames.mjs', 'render', '--film', values.film, '--range', values.range, '--out', video], film);
const facts = JSON.parse(await step('Measure', 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,nb_frames:format=duration', '-of', 'json', video]));
await step('One picture', 'ffmpeg', ['-v', 'error', '-y', '-ss', String(Number(facts.format.duration) / 2), '-i', video, '-frames:v', '1', join(out, 'frame.png')]);
const picture = facts.streams.find(stream => stream.codec_name === 'h264');
if (!picture || !(Number(facts.format.duration) >= 1)) throw new Error(`This is not a video: ${JSON.stringify(facts)}`);
process.stdout.write(`PASS ${picture.width}x${picture.height}, ${picture.nb_frames} pictures, ${facts.format.duration} s. Look at ${join(out, 'frame.png')}\n`);
