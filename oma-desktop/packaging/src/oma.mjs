/** For the checks: starts all of OMA from a payload, and works in it as an agent does. */
import { spawn } from 'node:child_process';
import { cpSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { endChild, SERVICES, servicesOf } from './services.mjs';
import { findTools } from './shipped.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const clone = (from, to) => cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
/** Free ports, all different: each one is held until all are known. */
export async function freePorts(count) {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise((done, fail) => { const server = createServer().once('error', fail).listen(0, '127.0.0.1', () => done(server)); })));
  const ports = servers.map(server => server.address().port);
  await Promise.all(servers.map(server => new Promise(done => server.close(done))));
  return ports;
}

/**
 * As the app does it: the helper, with the agent and the Console copied to the data folder `dir`. `tools` is the `env` of
 * first-start.mjs, and `start` starts the helper, so a check decides what the helper may do. `copies` makes the two copies, for
 * a check that has the app's own code for it.
 */
export async function startOma({ payload, tools, dir, home, start = spawn, copies }) {
  const info = JSON.parse(readFileSync(join(payload, 'payload.json'), 'utf8')), at = path => join(payload, path), began = Date.now();
  const { agentDir, consoleDir } = copies ? await copies() : { agentDir: join(dir, '.oma', 'agent-runtime', 'releases', 'check'), consoleDir: join(dir, '.oma', 'console-runtime', 'check') };
  if (!copies) for (const [from, to] of [[at(info.agent), agentDir], [at(info.console), consoleDir]]) { mkdirSync(dirname(to), { recursive: true, mode: 0o700 }); clone(from, to); }
  const copied = Date.now() - began;
  // Only now, so that nothing else takes one while the copies are made.
  const names = ['gateway', 'workspace', 'dashboard', 'console', 'appManager', 'camofox'], free = await freePorts(names.length), ports = Object.fromEntries(names.map((name, i) => [name, free[i]]));
  const helper = start(at('helper/oma-helper'), [], { env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C' }, cwd: dir, stdio: 'pipe' });
  const ended = new Promise(done => helper.once('close', done).once('error', done));
  let log = '', lines = '';
  helper.stderr.on('data', text => { log += text; });
  helper.stdin.on('error', () => {}); // it may have ended
  async function stop() {
    helper.stdin.write('{"do":"stop"}\n'); // it stops every part itself, and then ends
    const late = setTimeout(() => helper.kill('SIGKILL'), 90_000);
    await ended;
    clearTimeout(late);
  }
  try {
    await new Promise((done, fail) => {
      helper.stdout.on('data', text => { lines += text; if (lines.includes('"event":"ready"')) done(); if (lines.includes('"event":"failed"')) fail(new Error(`OMA didn't start.\n${lines}\n${log.slice(-1500)}`)); });
      ended.then(() => fail(new Error(`The helper ended.\n${lines}\n${log.slice(-1500)}`)));
      setTimeout(() => fail(new Error(`Not ready after 5 minutes.\n${lines}\n${log.slice(-1500)}`)), 300_000).unref();
      helper.stdin.write(`${JSON.stringify({ dir, agentDir, consoleDir, ...(info.browser && { browserDir: at(info.browser) }), node: at(info.node), ports, maxAgents: 2,
        desktop: { ...tools, OMA_DESKTOP: '1', OMA_DESKTOP_DIR: dir, OMA_DESKTOP_STATE_DIR: join(dir, '.oma', 'desktop'), OMA_SANDBOX_BACKEND: 'desktop' } })}\n`);
    });
  } catch (error) { await stop(); throw error; }
  return { pid: helper.pid, ports, seconds: (Date.now() - began) / 1000, copied: copied / 1000, stop };
}

/**
 * Starts each program by itself and gives it a time limit: macOS holds back one with the mark of a download that nobody allowed,
 * and then it neither runs nor fails. `programs`: name -> [file, argument], `path`: their PATH. Throws with the names of all that didn't start.
 */
export async function startEach(programs, { home, path = '/usr/bin:/bin', ms = 20_000 }) {
  const held = [];
  for (const [name, [file, argument]] of Object.entries(programs)) {
    const child = spawn(file, [argument], { env: { HOME: home, TMPDIR: home, PATH: path, HERMES_HOME: join(home, 'h'), LANG: 'C' }, cwd: home, stdio: 'ignore' });
    const how = await new Promise(done => {
      const late = setTimeout(() => { child.kill('SIGKILL'); child.unref(); done(`was held back for ${ms / 1000} s`); }, ms);
      child.once('error', error => { clearTimeout(late); done(error.message); });
      child.once('exit', (code, signal) => { clearTimeout(late); done(code === 0 ? '' : `ended with ${code ?? signal}`); });
    });
    if (how) held.push(`${name} ${how}: ${file}`);
  }
  if (held.length) throw new Error(`These programs don't start:\n${held.join('\n')}`);
  return Object.keys(programs);
}

/** Every program of the app that has a file of its own, and the ones in the copy of the agent in the data folder. */
export function programsOf({ payload, dir, tools }) {
  const { runtime } = JSON.parse(readFileSync(join(payload, 'agent', 'manifest.json'), 'utf8')), copy = join(dir, '.oma', 'agent-runtime', 'releases');
  const agents = [['', join(payload, 'agent')], ...(existsSync(copy) ? readdirSync(copy).map(name => [' (copy)', join(copy, name)]) : [])];
  const inApp = Object.fromEntries(['node', 'npm', 'npx', 'python3', 'ffmpeg', 'ffprobe', 'uv', 'rg', 'gh', 'git'].map(name => [name, [join(payload, 'bin', name), name.startsWith('ff') ? '-version' : '--version']]));
  const forCommands = Object.fromEntries(Object.entries(findTools(tools.OMA_DESKTOP_TOOLS)).map(([name, file]) => [`${name} (for commands)`, [file, name === 'ffprobe' ? '-version' : '--version']]));
  return { ...inApp, ...forCommands, ...Object.fromEntries(agents.flatMap(([where, folder]) => [[`agent${where}`, [join(folder, 'bin', 'hermes'), '--version']], [`python${where}`, [join(folder, runtime.storePython), '--version']]])) };
}

/** A session in the OMA that runs under our own child `root`. Its commands run in the real sandbox of the packed app. */
async function openSession(root, payload) {
  const gateway = servicesOf(root).find(({ command }) => SERVICES.gateway.test(command)), agent = join(payload, 'agent');
  if (!gateway) throw new Error('The gateway doesn\'t run.');
  const { runtime } = JSON.parse(readFileSync(join(agent, 'manifest.json'), 'utf8'));
  const child = spawn(join(payload, 'bin', 'python3'), ['-P', join(here, 'session.py'), String(gateway.pid)], { stdio: 'pipe',
    env: { PATH: '/usr/bin:/bin', PYTHONPATH: [join(agent, 'oma-agent'), join(agent, runtime.sitePackages)].join(':'), PYTHONDONTWRITEBYTECODE: '1' } });
  let said = '';
  child.stderr.on('data', text => { said = (said + text).slice(-3000); });
  const answers = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function answer() {
    const { value, done } = await answers.next();
    if (done) throw new Error(`The session ended:\n${said}`);
    return JSON.parse(value);
  }
  try {
    return { ...await answer(), close: () => endChild(child), async run(command, seconds = 60) {
      child.stdin.write(`${JSON.stringify({ command, seconds })}\n`);
      const { code, output } = await answer();
      if (code !== 0) throw new Error(`In the session, ${command.slice(0, 200)} ended with ${code}:\n${output.slice(-3000)}`);
      return output.trim();
    } };
  } catch (error) { await endChild(child); throw error; }
}

const WANTED = ['node', 'npm', 'npx', 'python3', 'ffmpeg', 'ffprobe', 'git', 'rg', 'uv', 'chromium'];
const SYSTEM = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/** The picture of a film and its length, from what ffprobe says about it. */
export function videoIn(facts) {
  const { streams = [], format = {} } = JSON.parse(facts), picture = streams.find(stream => stream.codec_name === 'h264'), seconds = Number(format.duration);
  if (!picture || !(seconds >= 1)) throw new Error(`This is not a video: ${facts}`);
  return { ...picture, seconds };
}

/**
 * A short video in a session, as a campaign makes its first one: a new project with OMA's film kit, its packages from npm, a few
 * seconds of film. First it proves that the session has OMA's own programs and none of a developer's. `out` gets film.mp4 and
 * frame.png. `own` are the folders that programs may come from.
 */
export async function renderInSession({ root, payload, own, out, say, film = 'library-type', range = '0-89' }) {
  // Both go into a command of the session's shell.
  if (!/^[\w-]+$/.test(film) || !/^\d+-\d+$/.test(range)) throw new Error('--film is the name of a film, such as library-type, and --range its first and last picture, such as 0-89.');
  const session = await openSession(root, payload), took = async (name, work) => { const began = Date.now(), done = await work; say(`${name}: ${((Date.now() - began) / 1000).toFixed(0)} s`); return done; };
  try {
    const tools = findTools(session.tools);
    // The session's own folder is in the temporary folder of this Mac's user. Its commands there are OMA's too.
    const [path, temp, ...found] = (await session.run(`echo "$PATH"; dirname "$TMPDIR"; for name in ${WANTED.join(' ')}; do command -v "$name" || echo "$name is missing"; done`)).split('\n');
    const ours = file => [temp, ...own].some(folder => file.startsWith(`${folder}/`)), strange = [...path.split(':').filter(folder => !SYSTEM.includes(folder)), ...found, ...Object.values(tools)].filter(file => !ours(file));
    if (found.length !== WANTED.length || strange.length) throw new Error(`Not OMA's own programs in the session:\n${strange.join('\n')}\n${found.join('\n')}`);
    // Being there isn't enough: macOS can hold back a program of an app that was downloaded.
    await session.run(WANTED.map(name => `"${name}" ${name.startsWith('ff') ? '-version' : '--version'} >/dev/null 2>&1 || { echo "${name} doesn't start"; exit 1; }`).join('\n'));
    // Its command has to fail for each folder of a developer that this Mac has.
    const developer = ['/opt/homebrew', '/usr/local/bin', '/Library/Developer', join(homedir(), '.local')].filter(folder => existsSync(folder));
    await session.run(developer.map(folder => `if ls '${folder}' >/dev/null 2>&1; then echo '${folder} can be read'; exit 1; fi`).join('\n') || 'true');
    say(`Programs in the session: ${found.length} start, all OMA's own. It can't read ${developer.join(', ') || 'a developer\'s folder (there is none)'}`);

    const work = join(session.home, 'oma', 'agents', 'default', 'tmp'), kit = join(session.home, 'oma-bundle', 'skills', 'video', 'cinetic', 'kit', 'scripts', 'new-film.mjs');
    await took('New film project, with its packages', session.run(`cd '${work}' && node '${kit}' 'A Film' --name 'Bluebird Coffee'`, 600));
    await took('Render', session.run(`cd '${work}/A Film' && node scripts/frames.mjs render --film ${film} --range ${range} --out '${work}/film.mp4'`, 600));
    const video = videoIn(await session.run(`cd '${work}' && ffprobe -v error -show_entries stream=codec_name,width,height,nb_frames:format=duration -of json film.mp4`));
    await session.run(`cd '${work}' && ffmpeg -v error -y -ss ${video.seconds / 2} -i film.mp4 -frames:v 1 frame.png`);
    mkdirSync(out, { recursive: true });
    for (const name of ['film.mp4', 'frame.png']) copyFileSync(join(work, name), join(out, name));
    return `${video.width}x${video.height}, ${video.nb_frames} pictures, ${video.seconds} s. Look at ${join(out, 'frame.png')}`;
  } finally { await session.close(); }
}
