/** What is added to an unpacked browser. Its ad blocker is there already, so nothing is downloaded. */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { completeBrowser } from '../src/prepare.mjs';

test('completes a browser folder once, and changes nothing the next time', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'oma-prepare-')), app = join(folder, 'Camoufox.app', 'Contents'), early = join(app, 'Resources', 'camoufox.cfg');
  for (const path of [join(app, 'MacOS'), join(app, 'Resources'), join(folder, 'addons', 'UBO')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(folder, 'addons', 'UBO', 'manifest.json'), '{}');
  writeFileSync(join(app, 'Resources', 'properties.json'), '[]');
  writeFileSync(early, '// first line\ndefaultPref("a", 1);');
  await completeBrowser(folder);
  const once = readFileSync(early, 'utf8');
  assert.equal(once, '// first line\ndefaultPref("a", 1);\npref("layers.gpu-process.enabled", false);\n');
  assert.equal(readlinkSync(join(app, 'MacOS', 'properties.json')), '../Resources/properties.json');
  await completeBrowser(folder);
  assert.equal(readFileSync(early, 'utf8'), once);
});
