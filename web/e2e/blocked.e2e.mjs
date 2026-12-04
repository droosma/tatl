// Run: npm run e2e --prefix web. BlockedAuth recording with no Claude token. E2E_SHOTS=<dir> saves screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const RECORDING = {
  id: 't1', state: 'BlockedAuth', failureReason: 'claude-not-configured', failureDetail: null, title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z',
  uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann'], tags: [], locales: 'nl-NL,en-US',
};

test('BlockedAuth without a Claude token shows the reason and a Settings link', async () => {
  const context = await browser.newContext({ viewport: { width: 520, height: 420 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: RECORDING }));
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByText('No Claude token is set up.').waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('link', { name: 'Open Settings' }).isVisible(), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/blocked-auth.png` });
  await context.close();
});

const DONE = { ...RECORDING, state: 'Done', failureReason: null, artifacts: { raw: true, corrected: true } };
const open = async (recording, corrections) => {
  const context = await browser.newContext({ viewport: { width: 520, height: 640 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: recording }));
  await page.route('**/artifacts/transcript.corrections.json', (route) => route.fulfill({ json: corrections }));
  await page.goto(`${base}/recording.html?id=t1`);
  return { context, page };
};

test('Done shows both downloads and the change list as text', async () => {
  const changes = [{ line: 1, before: 'Vertimarkt', after: 'Vertimart' }, { line: 2, before: 'a', after: 'b' }, { line: 5, before: 'x', after: '<img src=x onerror=alert(1)>' }];
  const { context, page } = await open(DONE, { changes, skipped: [] });
  await page.getByRole('cell', { name: '<img src=x onerror=alert(1)>' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#correctionTable img').count(), 0);
  assert.equal(await page.locator('#correctionTable tbody tr').count(), 3);
  assert.equal(await page.getByRole('link', { name: 'Download corrected transcript' }).isVisible(), true);
  assert.equal(await page.getByRole('link', { name: 'Download raw transcript' }).isVisible(), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-corrections.png` });
  await context.close();
});

test('skipped lines show Corrected with gaps', async () => {
  const { context, page } = await open(DONE, { changes: [], skipped: [3, 4] });
  await page.getByText('Corrected with gaps: lines 3, 4 were not corrected.').waitFor({ timeout: 5000 });
  assert.equal(await page.getByText('No corrections').isVisible(), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/gaps.png` });
  await context.close();
});

test('BlockedAuth shows Retry', async () => {
  const { context, page } = await open(RECORDING, {});
  await page.getByRole('button', { name: 'Retry' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#state').textContent(), 'Waiting for a Claude token');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/blocked-retry.png` });
  await context.close();
});
