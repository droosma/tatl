// Run: npm run e2e --prefix web. Truncated transcript: coverage, both actions, then Accept anyway. E2E_SHOTS=<dir> saves screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const RECORDING = {
  id: 't1', state: 'Failed', failureReason: 'speech-truncated', failureDetail: 0.72, title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z',
  uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann'], tags: [], locales: 'nl-NL,en-US',
};

test('speech-truncated shows the coverage; Accept anyway ends in Done with the download link', async () => {
  const context = await browser.newContext({ viewport: { width: 520, height: 520 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  let current = RECORDING;
  let accepted = 0;
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/t1/accept-transcript', (route) => {
    accepted++;
    current = { ...RECORDING, state: 'Done', failureReason: null, failureDetail: null, artifacts: { raw: true, corrected: false } };
    route.fulfill({ json: current });
  });
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByText('Speech covers 72% of the recording').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Transcribe again' }).isVisible(), true);
  await page.getByRole('button', { name: 'Accept anyway' }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/1-truncated.png` });

  await page.getByRole('button', { name: 'Accept anyway' }).click();
  await page.getByRole('link', { name: 'Transcript, as I heard it' }).waitFor();
  assert.equal(accepted, 1);
  assert.equal(await page.getByRole('button', { name: 'Accept anyway' }).isVisible(), false);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/2-done.png` });
  await context.close();
});
