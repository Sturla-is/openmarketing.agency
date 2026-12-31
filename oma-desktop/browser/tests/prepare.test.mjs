/** What is added to an unpacked browser. Its ad blocker is there already, so nothing is downloaded. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { completeBrowser } from '../src/prepare.mjs';

test('completes a browser folder once, and changes nothing the next time', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'oma-prepare-')), app = join(folder, 'Camoufox.app', 'Contents'), early = join(app, 'Resources', 'camoufox.cfg');
  for (const path of [join(app, 'MacOS'), join(app, 'Resources', 'en.lproj'), join(app, 'Resources', 'addons', 'UBO')]) mkdirSync(path, { recursive: true });
  writeFileSync(join(app, 'Resources', 'addons', 'UBO', 'manifest.json'), '{}');
  writeFileSync(join(app, 'Resources', 'properties.json'), '[]');
  writeFileSync(early, '// first line\ndefaultPref("a", 1);');
  const plist = join(app, 'Info.plist'), names = join(app, 'Resources', 'en.lproj', 'InfoPlist.strings');
  writeFileSync(plist, '<dict>\n\t<key>CFBundleExecutable</key>\n\t<string>camoufox</string>\n\t<key>CFBundleName</key>\n\t<string>Camoufox</string>\n</dict>');
  writeFileSync(names, '\ufeff/* a comment */\nCFBundleName = "Camoufox";\n', 'utf16le');
  await completeBrowser(folder);
  assert.ok(!existsSync(join(folder, 'addons')), 'the ad blocker is inside the app, where Camoufox looks for it');
  const once = readFileSync(early, 'utf8');
  assert.equal(once, '// first line\ndefaultPref("a", 1);\npref("layers.gpu-process.enabled", false);\n');
  assert.equal(readlinkSync(join(app, 'MacOS', 'properties.json')), '../Resources/properties.json');
  const named = '<dict>\n\t<key>CFBundleExecutable</key>\n\t<string>camoufox</string>\n\t<key>CFBundleName</key>\n\t<string>OMA Browser</string>\n</dict>';
  assert.equal(readFileSync(plist, 'utf8'), named, 'the name that a person sees, and nothing else');
  assert.equal(readFileSync(names, 'utf16le'), '\ufeff/* a comment */\nCFBundleName = "OMA Browser";\n');
  await completeBrowser(folder);
  assert.deepEqual([readFileSync(early, 'utf8'), readFileSync(plist, 'utf8')], [once, named]);
});
