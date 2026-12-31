import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyticsChoice } from '../helper/analytics';

test('no usage data is sent until the person says so, and the choice stays', async t => {
  const oma = mkdtempSync(join(tmpdir(), 'oma-analytics-')), file = join(oma, 'analytics.json');
  t.after(() => rmSync(oma, { recursive: true, force: true }));
  chmodSync(oma, 0o700);
  const { enabled, installId } = await analyticsChoice(oma).status();
  assert.equal(enabled, false);
  assert.match(installId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); // what the agents accept
  assert.deepEqual(await analyticsChoice(oma).status(), { enabled, installId });
  for (const choice of [true, false, true]) {
    assert.deepEqual(await analyticsChoice(oma).set(choice), { enabled: choice, installId });
    assert.deepEqual(await analyticsChoice(oma).status(), { enabled: choice, installId }, 'also after a new start');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { enabled: choice, installId }, 'the agents read this file');
  }
  assert.equal(statSync(file).mode & 0o022, 0);
});
