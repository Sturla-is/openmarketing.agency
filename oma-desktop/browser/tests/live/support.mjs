/**
 * The live tests run the real browser on this computer against OMA's real web proxy:
 *
 *   node scripts/prepare.mjs /a/folder/camoufox
 *   OMA_TEST_BROWSER_DIR=/a/folder/camoufox OMA_TEST_PYTHON=/path/to/oma-agent/.venv/bin/python npm run test:live
 *
 * They need internet access, use made-up roles, and sign in nowhere. A signal goes only to what a test started itself,
 * through its handle or `src/processes.mjs`: the person at this computer has browsers of their own open.
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBrowser } from '../../src/index.mjs';
import { platform } from '../../src/platform/index.mjs';
import { clear, familyOf, stillRunning } from '../../src/processes.mjs';
import { serverFolder } from '../../scripts/prepare.mjs';

export const browserFolder = process.env.OMA_TEST_BROWSER_DIR, python = process.env.OMA_TEST_PYTHON;
export const skip = !browserFolder || !python ? 'set OMA_TEST_BROWSER_DIR and OMA_TEST_PYTHON' : false;
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const here = dirname(fileURLToPath(import.meta.url));

/** What runs on this computer. An unclear list would prove nothing, so it is asked for again. */
export async function processes() {
  for (let time = 0; time < 25; time++) {
    const list = await platform().processes();
    if (clear(list)) return list;
    await pause(200);
  }
  throw new Error("The system doesn't tell what runs.");
}

/** Asks a Camofox address the way an agent does. */
export const asker = (port, key) => async (method, path, body) => {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, signal: AbortSignal.timeout(40_000),
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};

/** OMA's web proxy, and the file in which the broker says how to reach it. */
export async function webProxy(accessFile, said = () => {}) {
  const token = randomBytes(32).toString('hex');
  const proxy = spawn(python, ['-B', join(here, 'webproxy.py'), token], { stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONPATH: join(here, '../../../../oma-agent') } });
  proxy.stderr.on('data', (data) => said(String(data)));
  const [line] = await once(proxy.stdout, 'data');
  mkdirSync(dirname(accessFile), { recursive: true });
  writeFileSync(accessFile, JSON.stringify({ token, port: Number(line) }));
  return { close: () => proxy.stdin.end() };
}

export async function start(idle) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'oma-browser-'))), accessFile = join(folder, 'access.json');
  const key = randomBytes(16).toString('hex'), lines = [], proxy = await webProxy(accessFile, (text) => lines.push(text));
  const servers = [];
  const browser = createBrowser({ folder: join(folder, 'camofox'), serverFolder, browserFolder, accessFile, key, idle, environment: { OMA_DESKTOP_RUN: 'live-test', DEBUG: process.env.OMA_TEST_DEBUG ?? '' },
    log: (text) => lines.push(`${text}\n`), spawn: (...how) => { const child = spawn(...how); servers.push(child); return child; } });
  const { port } = await browser.start();
  let noted = [];
  /** What the servers of this test have started and still runs, themselves too: [{ pid, parent, started, command }]. */
  const running = async () => {
    const list = await processes(), now = servers.flatMap((child) => {
      const family = familyOf(child, list);
      return family.length ? [list.find(({ pid }) => pid === child.pid), ...family] : [];
    });
    noted = [...now, ...stillRunning(noted, list).filter((old) => !now.some(({ pid }) => pid === old.pid))];
    if (!noted.length) return [];
    const text = execFileSync('/bin/ps', ['-ww', '-E', '-o', 'pid=,command=', '-p', noted.map(({ pid }) => pid).join(',')], { encoding: 'utf8' });
    const commands = new Map(text.split('\n').map((line) => /^ *(\d+) (.*)/.exec(line)).filter(Boolean).map(([, pid, command]) => [Number(pid), command]));
    return noted.map((item) => ({ ...item, command: commands.get(item.pid) ?? '' }));
  };
  return { browser, folder, key, port, servers, running, ask: asker(port, key), log: () => lines.join(''),
    end: async () => { await browser.stop(); proxy.close(); } };
}

export const evaluate = async (ask, userId, tab, expression) => {
  const { status, body } = await ask('POST', `/tabs/${tab}/evaluate`, { userId, expression, timeoutMs: 15_000 });
  if (status !== 200) throw new Error(`evaluate ${status}: ${JSON.stringify(body)}`);
  return body.result;
};
