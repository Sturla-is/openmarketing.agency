/**
 * Makes the browser ready to run from the source, or to be packed into the app:
 *
 *   node scripts/prepare.mjs [folder for the browser]
 *
 * 1. Adds OMA's plugins to the installed Camofox server: this folder's, and the CAPTCHA solver's from oma-captcha.
 * 2. With a folder, puts the Camoufox version there that Camofox pins, and its ad blocker, unless they are there already.
 */

import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { completeBrowser, unpack } from '../src/prepare.mjs';

const here = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
export const serverFolder = join(here, 'node_modules', '@askjo', 'camofox-browser');
const version = '152.0.4', release = 'beta.30';
// Straight from the release and checked, rather than through Camofox's own downloader: that one asks GitHub's API,
// which refuses after 60 questions an hour from one address, and checks nothing.
const FILES = {
  'darwin-arm64': ['mac.arm64', '3b43e766574f286a6a63296cf58b660b7a3120952086c869b4df4c9a71604bc3'],
  'win32-x64': ['win.x86_64', 'ea52a02fb1cfb1813ef6a326bea03fb2b650c9774143d953a94a27bfc8f10072'],
};

export function installPlugins(server = serverFolder, captcha = join(here, '..', '..', 'oma-captcha', 'camofox-plugin', 'oma-captcha')) {
  const { enable } = require(join(captcha, 'enable.cjs')); // the server version switches its plugin on the same way
  for (const [name, folder] of [['oma-desktop', join(here, 'plugin', 'oma-desktop')], ['oma-captcha', captcha]]) {
    cpSync(folder, join(server, 'plugins', name), { recursive: true });
    enable(join(server, 'camofox.config.json'), name);
  }
}

const have = (folder) => {
  try {
    const found = JSON.parse(readFileSync(join(folder, 'version.json'), 'utf8'));
    return found.version === version && found.release === release;
  } catch { return false; }
};

export async function fetchBrowser(folder, system = `${process.platform}-${process.arch}`) {
  if (!have(folder)) {
    const [name, sum] = FILES[system] ?? (() => { throw new Error(`There is no Camoufox for ${system}.`); })();
    await unpack(`https://github.com/daijro/camoufox/releases/download/v${version}-${release}/camoufox-${version}-${release}-${name}.zip`, sum, folder);
    writeFileSync(join(folder, 'version.json'), JSON.stringify({ version, release }));
  }
  await completeBrowser(folder);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!existsSync(serverFolder)) throw new Error('Run npm ci first.');
  installPlugins();
  if (process.argv[2]) await fetchBrowser(resolve(process.argv[2]));
}
