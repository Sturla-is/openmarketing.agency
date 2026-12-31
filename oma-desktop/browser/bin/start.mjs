/**
 * The browser as one of OMA Desktop's services: `node bin/start.mjs`. README.md says how the app's helper starts it.
 *
 * It opens the agents' browser address at once and prints one line, `{"event":"ready","url":"http://127.0.0.1:…"}`. The
 * browser itself starts when somebody needs it. SIGTERM ends it cleanly. On Windows, which has no such signal, the end
 * of its input does; elsewhere only with `--stdin`, because a service there often starts with a closed input.
 */

import { createBrowser } from '../src/index.mjs';
import { browserKey, settings } from '../src/settings.mjs';

process.umask(0o077);
const log = (line) => console.error(`${new Date().toISOString()} ${line}`);

let browser, ending;
function end() {
  ending ??= (async () => {
    await browser?.stop();
    process.exit(0);
  })().catch((error) => { log(`The browser didn't stop cleanly: ${error.message}`); process.exit(1); });
}
for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, end);
if (process.platform === 'win32' || process.argv.includes('--stdin')) process.stdin.on('error', end).on('close', end).resume();

try {
  const { keyFile, ...rest } = settings(process.env);
  browser = createBrowser({ ...rest, key: browserKey(keyFile), log });
  const { port } = await browser.start();
  if (!ending) console.log(JSON.stringify({ event: 'ready', url: `http://127.0.0.1:${port}` }));
} catch (error) {
  log(`The browser can't start: ${error.message}`);
  process.exit(1);
}
