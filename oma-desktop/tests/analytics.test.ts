import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { analyticsChoice, markUsageData } from '../helper/analytics';

function newFolder(t: TestContext) {
  const oma = mkdtempSync(join(tmpdir(), 'oma-analytics-')), file = join(oma, 'analytics.json');
  t.after(() => rmSync(oma, { recursive: true, force: true }));
  chmodSync(oma, 0o700);
  return { oma, file, saved: () => JSON.parse(readFileSync(file, 'utf8')) as unknown };
}

test('no usage data is sent until the person says so, and the choice stays', async t => {
  const { oma, file, saved } = newFolder(t);
  const { enabled, installId, environment } = await analyticsChoice(oma).status();
  assert.deepEqual([enabled, environment], [false, 'production']);
  assert.match(installId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); // what the agents accept
  assert.deepEqual(await analyticsChoice(oma).status(), { enabled, installId, environment });
  for (const choice of [true, false, true]) {
    assert.deepEqual(await analyticsChoice(oma).set(choice), { enabled: choice, installId, environment });
    assert.deepEqual(await analyticsChoice(oma).status(), { enabled: choice, installId, environment }, 'also after a new start');
    assert.deepEqual(saved(), { enabled: choice, installId }, 'the agents read this file');
  }
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o022, 0); // there the folder's access list keeps others out
});

test('a start from the source or of a test build marks its usage data, and turns nothing on', async t => {
  const { oma, saved } = newFolder(t);
  await markUsageData(oma, { OMA_ANALYTICS: 'development' });
  const { installId } = await analyticsChoice(oma).status();
  assert.deepEqual(saved(), { enabled: false, installId, environment: 'development' });
  await analyticsChoice(oma).set(true);
  await markUsageData(oma, { OMA_ANALYTICS: 'testing' });
  assert.deepEqual(await analyticsChoice(oma).status(), { enabled: true, installId, environment: 'testing' });
  await markUsageData(oma, {}); // the app that everybody has
  assert.deepEqual(saved(), { enabled: true, installId, environment: 'testing' }, 'the computer of somebody in the team stays marked');
});
