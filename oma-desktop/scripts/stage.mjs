// A payload for development, in resources/ (or --out): agent/, console/ and payload.json. `npm run helper` adds helper/.
//   node scripts/stage.mjs --agent <unpacked agent bundle> --console <oma-console after its build>
import { constants, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { agent: { type: 'string' }, console: { type: 'string' }, out: { type: 'string' } } });
const out = resolve(values.out ?? join(import.meta.dirname, '..', 'resources'));
// Next.js links to some packages. An app for the Windows Store can't have a link, so there the files themselves are copied.
const links = process.platform === 'win32' ? { dereference: true } : { verbatimSymlinks: true };
const copy = (from, to) => cp(from, to, { recursive: true, ...links, mode: constants.COPYFILE_FICLONE });
await mkdir(out, { recursive: true });
if (values.agent) {
  await rm(join(out, 'agent'), { recursive: true, force: true });
  await copy(resolve(values.agent), join(out, 'agent'));
}
if (values.console) {
  // The same files as the last stage of oma-console/Dockerfile.
  const from = resolve(values.console), to = join(out, 'console');
  if (!existsSync(join(from, '.next', 'standalone', 'server.js'))) throw new Error('Build the Console first: npm run build, and tsc --project tsconfig.owner-bootstrap.json --outDir .owner-bootstrap');
  await rm(to, { recursive: true, force: true });
  await copy(join(from, '.next', 'standalone'), to);
  await copy(join(from, 'public'), join(to, 'public'));
  await copy(join(from, '.next', 'static'), join(to, '.next', 'static'));
  await copy(join(from, '.owner-bootstrap'), join(to, '.owner-bootstrap'));
  for (const name of ['compose-startup.cjs', 'browser-screen-relay.cjs']) await copy(join(from, 'scripts', name), join(to, name));
  for (const name of ['bcryptjs', 'zod']) await copy(join(from, 'node_modules', name), join(to, 'node_modules', name));
}
const tools = join(out, 'agent', 'tools'), node = readdirSync(tools).find(name => /^node-\d/.test(name));
if (!node) throw new Error(`There is no Node in ${tools}. Use a complete agent bundle.`);
writeFileSync(join(out, 'payload.json'), `${JSON.stringify({ schema: 1, agent: 'agent', console: 'console', node: `agent/tools/${node}/${process.platform === 'win32' ? 'node.exe' : 'bin/node'}` }, null, 2)}\n`);
