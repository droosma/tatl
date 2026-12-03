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
