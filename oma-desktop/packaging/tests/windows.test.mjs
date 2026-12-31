// The parts of the Windows build that work with files and names only, so they are tried on a Mac too.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { putConsole } from '../src/payload.mjs';
import { storeVersion } from '../src/steps.mjs';
import { copyWithoutLinks, forgetWindowsFolders, linkTree, LONGEST, programFolders, spellings, tooLong } from '../src/windows-payload.mjs';

const work = mkdtempSync(join(tmpdir(), 'oma-windows-')), here = dirname(dirname(fileURLToPath(import.meta.url)));
after(() => rmSync(work, { recursive: true, force: true }));
function put(folder, files) {
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), text); }
  return folder;
}

test('the Store gets a version that it takes, and each new one is higher', () => {
  assert.deepEqual(['0.3.1', '0.10.0', '1.0.0'].map(storeVersion), ['1.3.1.0', '1.10.0.0', '2.0.0.0']);
});

test('the package names the app as Partner Center has it, and its manifest leaves nothing to fill in by hand', () => {
  const { store } = JSON.parse(readFileSync(join(here, 'product.json'), 'utf8')), manifest = readFileSync(join(here, 'windows', 'appxmanifest.xml'), 'utf8');
  assert.equal(store.identityName, 'PresentonAI.OpenMarketingAgency');
  assert.match(store.publisher, /^CN=[0-9A-F-]{36}$/);
  assert.equal(manifest.split('${version}').length, 2, 'build.mjs fills in the version once');
  assert.match(manifest, /TaskId="OMA" Enabled="false"/, 'the app never starts with Windows unless the person wants it');
  for (const name of ['StoreLogo', 'Square44x44Logo', 'Square150x150Logo', 'Wide310x150Logo']) assert.ok(existsSync(join(here, 'windows', 'appx', `${name}.png`)), name);
});

test('the programs of a tool are found, also when the list of the agent says nothing about them', () => {
  const git = { entry: 'git-2-win32-x64', env: { PATH: ['{{store}}\\git-2-win32-x64\\cmd', '{{store}}\\git-2-win32-x64\\usr\\bin'] } };
  assert.deepEqual(programFolders(git), ['git-2-win32-x64/cmd', 'git-2-win32-x64/usr/bin']);
  assert.deepEqual(programFolders({ entry: 'uv-1-win32-x64', env: {} }), ['uv-1-win32-x64']);
});

test('the payload is put in place as the same files, and a link in it is an error', () => {
  const from = put(join(work, 'tree'), { 'a.txt': 'a', 'folder/b.txt': 'b' }), to = join(work, 'linked');
  linkTree(from, to);
  assert.equal(readFileSync(join(to, 'folder', 'b.txt'), 'utf8'), 'b');
  assert.equal(statSync(join(to, 'a.txt')).ino, statSync(join(from, 'a.txt')).ino);
  symlinkSync(join(from, 'folder'), join(from, 'link'), 'junction');
  assert.throws(() => linkTree(from, join(work, 'linked again')), /link is a link/);
});

test('the Console gets the packages themselves where Next.js links to them', () => {
  const built = put(join(work, 'oma-console'), { '.next/standalone/server.js': '', '.next/standalone/.next/required-server-files.json': '{}', '.next/standalone/node_modules/argon2/index.js': 'argon2',
    'public/icon.png': '', '.next/static/a.js': '', '.owner-bootstrap/a.js': '', 'node_modules/bcryptjs/a.js': '', 'node_modules/zod/a.js': '', 'scripts/compose-startup.cjs': '', 'scripts/browser-screen-relay.cjs': '' });
  mkdirSync(join(built, '.next', 'standalone', '.next', 'node_modules'));
  symlinkSync(join(built, '.next', 'standalone', 'node_modules', 'argon2'), join(built, '.next', 'standalone', '.next', 'node_modules', 'argon2-1'), 'junction');
  putConsole(join(work, 'out'), built, copyWithoutLinks);
  linkTree(join(work, 'out', 'console'), join(work, 'in the app'));
  assert.equal(readFileSync(join(work, 'in the app', '.next', 'node_modules', 'argon2-1', 'index.js'), 'utf8'), 'argon2');
});

test('no text names a folder of whoever built the app, in any way that Windows writes it, and a program that does is named', () => {
  const folder = 'C:\\Users\\ann\\oma', home = 'C:\\Users\\ann\\';
  assert.deepEqual(spellings(folder), [folder, 'C:/Users/ann/oma', 'C:\\\\Users\\\\ann\\\\oma']);
  const out = put(join(work, 'shipped'), { 'a.js': `x('C:\\\\Users\\\\ann\\\\oma\\\\a.js') caf\u00e9`, 'b.txt': `${folder}\\b ${home}c C:/Users/ann/d C:\\Users\\anna\\e`, 'tool.exe': `\0${folder}\0`,
    'wide.exe': Buffer.from(`\0${home}`, 'utf16le'), 'clean.txt': 'C:\\Users\\anna' });
  assert.deepEqual(forgetWindowsFolders(out, [folder, home]).sort(), ['tool.exe', 'wide.exe']);
  assert.equal(readFileSync(join(out, 'a.js'), 'utf8'), "x('C:/build\\\\a.js') caf\u00e9");
  assert.equal(readFileSync(join(out, 'b.txt'), 'utf8'), 'C:/build\\b C:/build/c C:/build/d C:\\Users\\anna\\e');
});

test('a path that is too long after OMA copied it is found', () => {
  const long = `${'d'.repeat(40)}/${'f'.repeat(LONGEST - 41)}`, out = put(join(work, 'p'), { [`agent/${long}`]: '', [`agent/${long}x`]: '', 'console/short': '' });
  assert.deepEqual(tooLong(out, ['agent', 'console']), [`agent/${long}x`]);
});
