/** What the starter needs, from the environment that OMA Desktop gives all its parts. */

import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { platform } from './platform/index.mjs';

const KEY = /^[0-9a-f]{64}$/;

/** The same file, with the same rules, as on a server (`oma-cli/src/native-agent.ts`, `configureCamofox`). Made when there is none. */
export function browserKey(file) {
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (found?.isFile() && found.nlink === 1 && (process.platform === 'win32' || (found.mode & 0o777) === 0o600)) {
    const key = readFileSync(file, 'utf8').trim();
    if (KEY.test(key)) return key;
  }
  if (found?.isDirectory()) throw new Error(`${file} is a folder.`);
  const key = randomBytes(32).toString('hex'); // one that others could read, or half of one, is of no use
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  rmSync(file, { force: true });
  writeFileSync(file, `${key}\n`, { mode: 0o600, flag: 'wx' });
  return key;
}

function need(environment, name, fits = isAbsolute) {
  const value = environment[name];
  if (!value || !fits(value)) throw new Error(`${name} is missing or wrong.`);
  return value;
}

/** @param {Record<string, string | undefined>} environment */
export function settings(environment, system = platform()) {
  const oma = join(need(environment, 'OMA_DESKTOP_DIR'), '.oma'), broker = environment.OMA_BROKER_DIR || join(oma, 'sandbox', 'run');
  const address = URL.parse(need(environment, 'CAMOFOX_URL', URL.canParse)), port = Number(address.port);
  if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || !port) throw new Error('CAMOFOX_URL must be http://127.0.0.1:<port>.');
  const mark = environment.OMA_DESKTOP_RUN;
  return {
    port, folder: join(oma, 'camofox'), logs: join(oma, 'logs'), keyFile: join(oma, 'camofox.key'),
    // The broker writes this when it runs, and the gate reads it for each connection.
    accessFile: join(dirname(broker), 'camofox', 'access.json'),
    serverFolder: need(environment, 'OMA_DESKTOP_CAMOFOX'),
    browserFolder: system.folderOf(need(environment, 'CAMOUFOX_EXECUTABLE_PATH')),
    node: environment.OMA_DESKTOP_NODE || process.execPath,
    // The app finds what it left behind after a crash by this mark, so the browser gets it too. It is no secret.
    environment: mark ? { OMA_DESKTOP_RUN: mark } : {},
  };
}
