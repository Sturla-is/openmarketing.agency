/**
 * Puts together everything the app needs beside its own code, in one folder that works from any place and that nothing
 * writes to. README.md says what is in it, and why the browsers are not.
 */
import { chmodSync, constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { download, run, sha256, unpack } from './files.mjs';
import { machO } from './macho.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const pins = json(join(here, 'pins.json'));

/** Tools of the agent that the desktop app doesn't use: with the sandbox on there is no computer use, and local models are
 * not part of the app. */
const LEFT_OUT = /^(cua-driver|llamacpp-)/;

const LINKS = { verbatimSymlinks: true };
function copy(from, to, links = LINKS) {
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true, ...links, mode: constants.COPYFILE_FICLONE });
}
const remove = (...paths) => paths.forEach(path => rmSync(path, { recursive: true, force: true }));
const compiled = folder => readdirSync(folder, { recursive: true }).filter(path => basename(path) === '__pycache__').map(path => join(folder, path));
const others = folder => readdirSync(folder).filter(name => !name.startsWith('darwin-arm64')).map(name => join(folder, name));

/** Unpacks into `to`, without the one folder that most archives have around everything. */
async function unpackTo(archive, to) {
  const fresh = mkdtempSync(`${to}-new-`);
  await unpack(archive, fresh);
  const inside = readdirSync(fresh), only = join(fresh, inside[0] ?? '');
  remove(to);
  renameSync(inside.length === 1 && lstatSync(only).isDirectory() ? only : fresh, to);
  remove(fresh);
}

/** The archive is from the revision that last changed the agent. The app's own revision has the same agent, so both name that one. */
export function nameRevision(agent, revision) {
  const file = join(agent, 'manifest.json');
  writeFileSync(file, `${JSON.stringify({ ...json(file), ref: revision }, null, 2)}\n`);
  writeFileSync(join(agent, 'oma-source-revision'), `${revision}\n`);
}

async function putAgent(out, archive, revision, cache) {
  if (await sha256(archive) !== readFileSync(`${archive}.sha256`, 'utf8').trim().split(/\s+/)[0]) throw new Error(`${archive} doesn't match its .sha256 file.`);
  const agent = join(out, 'agent');
  await unpackTo(archive, agent);
  const { target, runtime } = json(join(agent, 'manifest.json'));
  if (target !== 'darwin-arm64') throw new Error(`The agent's archive is for ${target}.`);
  nameRevision(agent, revision);
  const tools = join(agent, runtime.toolsDir), factsFile = join(tools, 'facts.json'), facts = json(factsFile);
  remove(...readdirSync(tools).filter(name => LEFT_OUT.test(name)).map(name => join(tools, name)));
  for (const name of Object.keys(facts.packages).filter(name => LEFT_OUT.test(name))) delete facts.packages[name];
  writeFileSync(factsFile, JSON.stringify(facts, null, 2));
  // OMA's own CAPTCHA solver: its libraries need macOS 14 and 15. The agent then says that it isn't installed, and goes on without it.
  remove(join(agent, 'captcha'));

  // A build computer with a newer macOS picks a numpy that needs macOS 14. The lock file also names one for macOS 11.
  const site = join(agent, runtime.sitePackages);
  const wheel = /url = "([^"]*\/(numpy-([\d.]+)-cp314-cp314-macosx_11_0_arm64\.whl))", hash = "sha256:([^"]*)", size = (\d+)/
    .exec(readFileSync(join(agent, runtime.repoDir, 'uv.lock'), 'utf8'));
  if (!wheel || !existsSync(join(site, `numpy-${wheel[3]}.dist-info`))) throw new Error("The agent's numpy is not the one in its lock file.");
  const file = await download({ url: wheel[1], sha256: wheel[4], size: Number(wheel[5]) }, join(cache, wheel[2]));
  remove(join(site, 'numpy'), join(site, `numpy-${wheel[3]}.dist-info`), join(site, 'numpy.libs'));
  await unpack(file, site);
  // 300 MB that nothing reads: the agent's launcher keeps its compiled files in the data folder. They also name the build
  // computer's folders. Python's own library needs them, for commands in the sandbox, so there they are made again without a
  // folder's name, and good for every copy: they don't look at the time of the file.
  remove(...compiled(agent), join(agent, 'uv-cache', 'interpreter-v4')); // the second is uv's own note of the build computer
  const python = join(agent, runtime.storePython), library = join(dirname(dirname(python)), 'lib');
  await run(python, ['-I', '-B', '-m', 'compileall', '-q', '-j', '0', '--invalidation-mode', 'unchecked-hash', '-s', library, '-p', '/python', '-x', '/(tests?|idlelib|site-packages)/', library]);
  const tool = name => join(tools, facts.packages[name].entry);
  remove(join(tool('node'), 'include')); // for building Node add-ons, which needs developer tools
  return { runtime, tool };
}

/** `links`: what becomes of the links that Next.js makes to some packages. */
export function putConsole(out, built, links = LINKS) {
  // The same files as the last stage of oma-console/Dockerfile.
  const to = join(out, 'console');
  copy(join(built, '.next', 'standalone'), to, links);
  for (const name of ['public', '.next/static', '.owner-bootstrap', 'node_modules/bcryptjs', 'node_modules/zod']) copy(join(built, name), join(to, name), links);
  for (const name of ['compose-startup.cjs', 'browser-screen-relay.cjs']) copyFileSync(join(built, 'scripts', name), join(to, name));
  remove(...['data', '.env', '.env.local'].map(name => join(to, name)));
  // Next writes the folder it was built in into these. In the server's image that is /app.
  for (const name of ['server.js', '.next/required-server-files.json']) {
    const file = join(to, name);
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll(built, '/app').replaceAll(dirname(built), '/'));
  }
}

async function putGit(out, cache) {
  const git = join(out, 'git'), whole = join(cache, 'git'), parts = join(whole, 'libexec', 'git-core');
  await unpackTo(await download(pins.git, join(cache, basename(pins.git.url))), whole);
  copy(join(whole, 'share'), join(git, 'share'));
  // Without its large-file add-on and its sign-in window, which are 120 MB.
  for (const name of readdirSync(parts)) if (/^git($|-)/.test(name) && !/^git-(lfs|credential-)/.test(name)) copy(join(parts, name), join(git, 'libexec', 'git-core', name));
  mkdirSync(join(git, 'bin'));
  writeFileSync(join(git, 'bin', 'git'), `#!/bin/sh
# This build of Git doesn't look for its own parts, so it is told where they are.
here="\${0%/*}/.."
export GIT_EXEC_PATH="$here/libexec/git-core" GIT_TEMPLATE_DIR="$here/share/git-core/templates" GIT_CONFIG_NOSYSTEM=1
exec "$GIT_EXEC_PATH/git" "$@"
`);
  chmodSync(join(git, 'bin', 'git'), 0o755);
}

/** The browser part with its server, as its own scripts/prepare.mjs left it. */
function putBrowser(out, built) {
  for (const name of ['bin', 'src', 'package.json', 'node_modules']) copy(join(built, name), join(out, 'browser', name));
  const modules = join(out, 'browser', 'node_modules');
  remove(...others(join(modules, 'better-sqlite3', 'prebuilds')), join(modules, '.bin'));
  return 'browser/node_modules/@askjo/camofox-browser';
}

/** The first start gets the browsers that the other parts were made for. */
export function checkBrowsers(source, camofox) {
  const { chromium, camoufox } = json(join(here, 'first-start.json'));
  const wanted = json(join(source, 'oma-agent', 'pm', 'lock.json')).packages.chromium.version;
  if (wanted.split('+')[1] !== chromium.version) throw new Error(`first-start.json has Chromium ${chromium.version}, but the agent uses ${wanted}.`);
  if (camofox && !readFileSync(join(camofox, 'lib', 'camoufox-download.js'), 'utf8').includes(`'${camoufox.version}'`)) throw new Error(`first-start.json has Camoufox ${camoufox.version}, but the browser's server uses another one.`);
  return { chromium, ...(camofox && { camoufox }) };
}

/**
 * The folders that no file in the app may name: the checkout, with all that the build makes, and the home folder. On GitHub's Macs
 * the makers of our tools build too, so their programs name that home folder themselves, and it says nothing about us. `readyMade` are
 * programs that the build takes as they are.
 */
export const ownFolders = (checkout, home, readyMade) => [checkout, ...(readyMade.some(file => readFileSync(file).includes(`${home}/`)) ? [] : [home])];

/** The app goes to other people, so no file in it names one of these `folders` of whoever built it. None of the files is read where the
 * app runs. Returns the programs that lost their maker's signature by that, and have an ad hoc one now. */
export async function forgetBuildFolders(out, folders) {
  const nothing = error => { if (error.code === 1) return ''; throw error; };
  // Not the start of another folder's name, such as /Users/anna for /Users/ann. In a program any byte can follow a name, so there each one counts.
  const all = folders.toSorted((a, b) => b.length - a.length).map(folder => Buffer.from(folder).toString('latin1').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const name = `(?:${all.join('|')})(?![\\w-]|\\.\\w)`;
  const names = file => { const bytes = readFileSync(file); return bytes.includes(0) || new RegExp(name).test(bytes.toString('latin1')); };
  // In the language C it reads bytes. In others it passes over a file that isn't valid UTF-8.
  const look = async () => (await run('/usr/bin/grep', ['-rlF', ...folders.flatMap(folder => ['-e', folder]), out], { env: { LC_ALL: 'C' } }).catch(nothing)).trim().split('\n').filter(file => file && names(file));
  const signedAgain = [];
  for (const file of await look()) {
    if (machO(file)) { // one that was compiled here: the names are in its notes for a debugger
      await run('/usr/bin/strip', ['-S', file]);
      await run('/usr/bin/codesign', ['--force', '--sign', '-', file]);
      signedAgain.push(relative(out, file));
    } else if (!readFileSync(file).includes(0)) { // only text. As Latin-1 every byte is one letter, so all others stay as they are
      writeFileSync(file, readFileSync(file, 'latin1').replace(new RegExp(name, 'g'), '/build'), 'latin1');
    }
  }
  const left = await look();
  if (left.length) throw new Error(`These files name ${folders.join(' or ')}:\n${left.join('\n')}`);
  return signedAgain;
}

/** `source` is the source tree after its parts were built (build.mjs), `archive` what oma/build-native-agent.sh made. */
export async function buildPayload({ source, revision, archive, out, cache, say }) {
  remove(out);
  mkdirSync(join(out, 'bin'), { recursive: true });
  mkdirSync(cache, { recursive: true });
  const at = path => relative(out, path);

  say('The agent and its tools');
  const { runtime, tool } = await putAgent(out, archive, revision, cache);
  say('The Console, the helper and the browser part');
  putConsole(out, join(source, 'oma-console'));
  copy(join(source, 'oma-desktop', 'resources', 'helper'), join(out, 'helper'));
  const browserPart = join(source, 'oma-desktop', 'browser'), camofox = existsSync(browserPart) && putBrowser(out, browserPart);
  const firstStart = checkBrowsers(source, camofox && join(out, camofox));
  if (!camofox) say('This source has no oma-desktop/browser, so the app gets no browser for its agents.');

  say('The command sandbox');
  const sandbox = join(out, 'sandbox'), srt = join(sandbox, 'node_modules', '@anthropic-ai', 'sandbox-runtime');
  copy(join(here, 'sandbox-runtime'), sandbox);
  await run(join(tool('node'), 'bin', 'node'), [join(tool('npm'), 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd: sandbox, env: { PATH: `${join(tool('node'), 'bin')}:/usr/bin:/bin`, HOME: homedir() } });
  remove(join(srt, 'vendor', 'seccomp'), join(srt, 'vendor', 'srt-win')); // Linux and Windows
  for (const name of ['bin', 'lib']) copy(join(source, 'oma', 'images', 'session', name), join(out, 'session', name));
  remove(join(out, 'session', 'lib', '__pycache__'));

  say('Small tools');
  await putGit(out, cache);
  await unpack(await download(pins.ffprobe, join(cache, 'ffprobe.zip')), join(out, 'ffprobe'));
  const links = { node: join(tool('node'), 'bin', 'node'), npm: join(tool('npm'), 'bin', 'npm'), npx: join(tool('npm'), 'bin', 'npx'), python3: join(out, 'agent', runtime.storePython),
    ffmpeg: join(tool('ffmpeg'), 'ffmpeg'), ffprobe: join(out, 'ffprobe', 'ffprobe'), uv: join(tool('uv'), 'uv'), rg: join(tool('ripgrep'), 'rg'), gh: join(tool('gh'), 'bin', 'gh') };
  for (const [name, program] of Object.entries(links)) symlinkSync(relative(join(out, 'bin'), program), join(out, 'bin', name));
  // Not a link: it finds its parts from where it is.
  writeFileSync(join(out, 'bin', 'git'), '#!/bin/sh\nexec "${0%/*}/../git/bin/git" "$@"\n', { mode: 0o755 });
  mkdirSync(join(out, 'ca'));
  copyFileSync(join(out, 'agent', runtime.sitePackages, 'certifi', 'cacert.pem'), join(out, 'ca', 'cacert.pem'));

  mkdirSync(join(out, 'start'));
  for (const name of ['first-start.mjs', 'files.mjs']) copyFileSync(join(here, 'src', name), join(out, 'start', name));
  mkdirSync(join(out, 'licenses'));
  copyFileSync(join(here, 'NOTICES.md'), join(out, 'licenses', 'NOTICES.md'));
  for (const name of Object.keys(pins).filter(name => name.startsWith('license-'))) copyFileSync(await download(pins[name], join(cache, `${name}.txt`)), join(out, 'licenses', `${name.slice('license-'.length)}.txt`));
  for (const [name, file] of Object.entries({ oma: join(source, 'LICENSE'), 'hermes-agent': join(out, 'agent', 'notices', 'HERMES-LICENSE'), 'sandbox-runtime': join(srt, 'LICENSE'),
    node: join(tool('node'), 'LICENSE'), ...(camofox && { 'camofox-browser': join(out, camofox, 'LICENSE') }) })) copyFileSync(file, join(out, 'licenses', `${name}.txt`));

  // Every path is relative to this file. The shell part reads the first six, start/first-start.mjs all of them.
  writeFileSync(join(out, 'payload.json'), `${JSON.stringify({ schema: 1, revision,
    agent: 'agent', console: 'console', node: 'bin/node', path: 'bin', sandboxRuntime: at(srt), ca: 'ca/cacert.pem',
    sessionFiles: 'session', tools: ['git', 'ffprobe'], ...(camofox && { browser: 'browser', camofox }), firstStart }, null, 2)}\n`);
  const own = ownFolders(dirname(dirname(here)), homedir(), ['node', 'ffmpeg', 'ffprobe', 'uv', 'rg', 'gh'].map(name => links[name]));
  say(`Folders of this computer that no file may name: ${own.join(', ')}`);
  const signedAgain = await forgetBuildFolders(out, own);
  say(`Signed again here, because they named a folder of this computer: ${signedAgain.join(', ') || 'none'}`);
}
