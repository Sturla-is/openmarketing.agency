/**
 * What the app does before each start of OMA: it gets the browsers that are not in the app, and says which settings OMA's
 * parts need from the payload. It only writes to the data folder, never into the app.
 *
 *   const { env } = await prepare({ payload, data, onProgress, signal })
 *
 * Only the first start downloads something (first-start.json, about 420 MB). It can be stopped and started again at any point.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { download, unpack } from './files.mjs';

const NEED = 3 * 1024 ** 3; // the downloads and what they unpack to, with room for the first work

/** Gets one browser, unless it is there. Only a complete one gets the name that is looked for. */
async function browser(pin, data, { signal, onProgress }) {
  const folder = join(data, pin.folder), to = join(folder, pin.version), program = join(to, pin.program);
  if (existsSync(program)) return program;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const archive = await download(pin, join(folder, `${pin.version}.zip`), { signal, onProgress });
  const fresh = mkdtempSync(join(folder, 'new-'));
  try {
    await unpack(archive, fresh);
    for (const [name, text] of Object.entries(pin.files ?? {})) writeFileSync(join(fresh, name), text);
    rmSync(to, { recursive: true, force: true });
    renameSync(fresh, to);
  } finally { rmSync(fresh, { recursive: true, force: true }); }
  for (const old of readdirSync(folder)) if (old !== pin.version) rmSync(join(folder, old), { recursive: true, force: true });
  return program;
}

/** `data` is OMA_DESKTOP_DIR. `onProgress({ step, done })`: `done` goes from 0 to 1 over all downloads together. */
export async function prepare({ payload, data, onProgress = () => {}, signal }) {
  const root = resolve(payload), info = JSON.parse(readFileSync(join(root, 'payload.json'), 'utf8')), at = path => join(root, path);
  const pins = Object.entries(info.firstStart), missing = pins.filter(([, pin]) => !existsSync(join(data, pin.folder, pin.version, pin.program)));
  if (missing.length) {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    const { bavail, bsize } = statfsSync(data);
    if (bavail * bsize < NEED) throw Object.assign(new Error('The first start needs 3 GB of free space.'), { code: 'OMA_DISK_FULL' });
  }
  const all = missing.reduce((sum, [, pin]) => sum + pin.size, 0), got = {}, programs = {};
  // Both at once: they come from different servers. When one fails, the other stops too and keeps what it has, and only then this
  // ends. So nothing still writes into a part when the person tries again.
  const failed = new AbortController(), either = signal ? AbortSignal.any([signal, failed.signal]) : failed.signal;
  await Promise.allSettled(pins.map(async ([step, pin]) => {
    const report = bytes => {
      if (got[step] === bytes) return;
      got[step] = bytes;
      onProgress({ step, done: Object.values(got).reduce((sum, part) => sum + part, 0) / all });
    };
    try {
      programs[step] = await browser(pin, data, { signal: either, onProgress: report });
      if (missing.some(([name]) => name === step)) report(pin.size); // its download may have been there already
    } catch (error) { failed.abort(error); }
  }));
  if (failed.signal.aborted) throw failed.signal.reason; // what failed first
  // The browser part adds what else has to be in its folder: its ad blocker (5 MB, checked there). OMA works without it too.
  const complete = info.browser && programs.camoufox && join(root, info.browser, 'src', 'prepare.mjs');
  if (complete && existsSync(complete)) {
    const { completeBrowser } = await import(pathToFileURL(complete).href);
    await completeBrowser(join(data, info.firstStart.camoufox.folder, info.firstStart.camoufox.version)).catch(() => {});
  }
  const system = process.platform === 'win32' ? [join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')] : ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return { ...programs, env: {
    PATH: [at(info.path), ...system].join(delimiter),
    OMA_DESKTOP_NODE: at(info.node), OMA_DESKTOP_SRT: at(info.sandboxRuntime), OMA_DESKTOP_CA_FILE: at(info.ca), OMA_DESKTOP_SESSION_FILES: at(info.sessionFiles),
    // Programs for agents' commands that the agent itself doesn't bring.
    OMA_DESKTOP_TOOLS: [...info.tools.map(at), dirname(programs.chromium)].join(delimiter),
    ...(programs.camoufox && { CAMOUFOX_EXECUTABLE_PATH: programs.camoufox }),
    ...(info.camofox && { OMA_DESKTOP_CAMOFOX: at(info.camofox) }),
  } };
}
