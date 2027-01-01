/**
 * The agent for Windows, from one revision of the source: what oma/build-native-agent.sh makes for Linux and macOS, as a folder in place of
 * an archive. It needs Python 3.12 or later: `python`, or the program in the variable PYTHON.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { run } from './files.mjs';

/** Settings of the person who builds, which must not decide anything about the app. */
const own = /^(__)?HERMES_|^PYTHON|^VIRTUAL_ENV$|^UV_/i;

export async function buildWindowsAgent({ source, revision, out, cache, environment, onOutput }) {
  const agent = join(source, 'oma-agent'), home = join(cache, 'home'), uv = join(cache, 'uv');
  rmSync(out, { recursive: true, force: true });
  for (const folder of [uv, join(home, 'cache'), join(home, 'config'), join(home, 'state')]) mkdirSync(folder, { recursive: true });
  const env = Object.fromEntries(Object.entries(environment).filter(([name]) => !own.test(name)));
  await run(process.env.PYTHON || 'python', ['-B', '-m', 'scripts.bundles.native', '--out', out, '--source', agent, '--ref', revision, '--repo-name', 'oma-agent'], { cwd: agent, onOutput, env: {
    ...env, PYTHONUTF8: '1', HOME: home, USERPROFILE: home, XDG_CACHE_HOME: join(home, 'cache'), XDG_CONFIG_HOME: join(home, 'config'), HERMES_HOME: join(home, 'state'),
    HERMES_RUNTIME_DIR: join(out, 'tools'), HERMES_PYTHON_SRC_ROOT: agent, UV_CACHE_DIR: uv,
  } });
  const { target, repo, runtime } = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  if (target !== 'win32-x64' || repo !== 'oma-agent' || runtime.repoDir !== 'oma-agent' || runtime.commands.hermes !== 'bin/hermes.exe') throw new Error('The agent has another target, folder or launcher than expected.');
  mkdirSync(join(out, 'notices'), { recursive: true });
  copyFileSync(join(out, 'oma-agent', 'LICENSE'), join(out, 'notices', 'HERMES-LICENSE'));
  // The add-on that OMA's browser loads: the owner's tick works through it.
  const addon = join('camofox-plugin', 'oma-captcha');
  mkdirSync(join(out, addon), { recursive: true });
  for (const name of ['index.js', 'handover.js', 'plugin.json', 'enable.cjs']) copyFileSync(join(source, 'oma-captcha', addon, name), join(out, addon, name));
  writeFileSync(join(out, 'oma-source-revision'), `${revision}\n`);
}
