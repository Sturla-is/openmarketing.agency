/** The service that OMA Desktop runs, from its ready line to its clean end, with the real browser. */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serverFolder } from '../../scripts/prepare.mjs';
import { listen } from '../../src/gate.mjs';
import { platform } from '../../src/platform/index.mjs';
import { familyOf, stillRunning } from '../../src/processes.mjs';
import { asker, browserFolder, evaluate, skip, webProxy } from './support.mjs';

const starter = fileURLToPath(new URL('../../bin/start.mjs', import.meta.url)), user = 'oma-demo__publisher';

test('the helper starts it, agents use it with the key from its file, and SIGTERM saves the sign-ins', { skip, timeout: 90_000 }, async (t) => {
  const { executable, processes } = platform(), dir = realpathSync(mkdtempSync(join(tmpdir(), 'oma-service-')));
  const probe = createServer(), port = await listen(probe);
  probe.close();
  const proxy = await webProxy(join(dir, '.oma/sandbox/camofox/access.json'));
  t.after(proxy.close);
  // As `oma-cli/src/foreground-supervisor.ts` starts a service: its own group, and no input.
  const serve = async () => {
    const child = spawn(process.execPath, [starter], { detached: true, stdio: ['ignore', 'pipe', 'inherit'], env: { PATH: '/usr/bin:/bin', OMA_DESKTOP: '1',
      OMA_DESKTOP_DIR: dir, OMA_DESKTOP_RUN: 'live-test', OMA_DESKTOP_CAMOFOX: serverFolder, CAMOUFOX_EXECUTABLE_PATH: executable(realpathSync(browserFolder)), CAMOFOX_URL: `http://127.0.0.1:${port}` } });
    t.after(() => child.kill());
    const [line] = await once(child.stdout, 'data');
    assert.deepEqual(JSON.parse(line), { event: 'ready', url: `http://127.0.0.1:${port}` });
    return child;
  };
  const open = async (ask) => (await ask('POST', '/tabs', { userId: user, sessionKey: 'work', url: 'https://example.com/' })).body.tabId;
  const stop = async (child) => {
    const family = familyOf(child, await processes());
    assert.ok(family.length >= 3, 'Camofox, the browser and its parts');
    child.kill('SIGTERM');
    assert.deepEqual(await once(child, 'exit'), [0, null]);
    assert.deepEqual(stillRunning(family, await processes()), [], 'nothing is left running');
  };

  const first = await serve(), file = join(dir, '.oma/camofox.key'), ask = asker(port, readFileSync(file, 'utf8').trim());
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const page = await open(ask), at = () => evaluate(ask, user, page, '[innerWidth, innerHeight].join()');
  await evaluate(ask, user, page, `document.cookie = 'session=six; max-age=86400; secure'`);
  // OMA's collectors ask for this size before they read a site.
  assert.deepEqual(await ask('POST', `/tabs/${page}/viewport`, { userId: user, width: 1440, height: 900 }), { status: 200, body: { ok: true, width: 1440, height: 900 } });
  assert.equal(await at(), '1440,900');
  await stop(first);
  const second = await serve(); // the same port and key, so the agents need no new settings
  assert.equal(await evaluate(ask, user, await open(ask), 'document.cookie'), 'session=six');
  await stop(second);
});
