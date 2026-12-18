// Run: node web/e2e/words.e2e.mjs. The Word for word tab: keyboard only, the phone, and the proof pictures (E2E_SHOTS=<dir>).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const REC = {
  id: 'w1', state: 'Done', title: 'Weekly sync', recordedAt: '2026-12-17T09:00:00Z', uploadedAt: '2026-12-17T09:00:00Z', attendees: ['Mara', 'Bram'], tags: [],
  locales: 'en-US', fileName: 'a.m4a', contentType: 'audio/mp4', sizeBytes: 10, typeId: 't1', namedTranscript: true, speakersDone: true, outputHtml: 'none',
  artifacts: { raw: true, corrected: true, output: true },
};
const TEXT = [
  'Mara: Good morning everybody.',
  'Mara: The team is on track for the January release, and the export still needs real test data.',
  'Bram: I can have the export ready by Thursday, if the Vertimart test data arrives tomorrow.',
  'Bram: Then Mara can check the numbers with the Tattle app.',
  'Mara: Fine. We talk again on Monday.',
].join('\n');
const CORRECTIONS = {
  canEdit: true, skipped: [],
  changes: [
    { line: 2, before: 'Mara: The team is on track for the January release, and the exsport still needs real test data.', after: 'Mara: The team is on track for the January release, and the export still needs real test data.', claudeAfter: 'Mara: The team is on track for the January release, and the export still needs real test data.', edit: null },
    { line: 3, before: 'Bram: I can have the export ready by Thursday, if the Vertimarkt test data arrives tomorrow.', after: TEXT.split('\n')[2], claudeAfter: TEXT.split('\n')[2], edit: null },
  ],
  doubts: [{ heard: 'Tattle', likely: 'Tatl', lines: [{ line: 4, before: TEXT.split('\n')[3], after: TEXT.split('\n')[3], edit: null }] }],
};

async function open(viewport, options = {}) {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: REC }));
  await page.route('**/api/recordings/w1/output-view', (route) => route.fulfill({ body: '<p>The team is on track.</p>', contentType: 'text/html' }));
  await page.route('**/api/recordings/w1/corrections', (route) => route.fulfill({ json: CORRECTIONS }));
  await page.route('**/api/recordings/w1/artifacts/**', (route) => route.fulfill({ body: route.request().url().includes('named') ? TEXT : 'text', contentType: 'text/plain' }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }] }));
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [REC] }));
  await page.goto(`${base}/recording.html?id=w1`);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.locator('#lines .wline').first().waitFor();
  return { context, page };
}

test('the keyboard reaches a correction, opens it and closes it with Escape', async () => {
  const { context, page } = await open({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Next correction' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'export');
  await page.keyboard.press('Enter');
  await page.getByText('I heard “exsport”.').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Put it back');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter'); // Change it
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Line 2 text');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'export');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await context.close();
});

// The four proof pictures of the pull request, with invented names and text.
test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const dir = process.env.E2E_SHOTS;
  for (const [name, scheme] of [['words-1440', 'light'], ['words-1440-dark', 'dark']]) {
    const { context, page } = await open({ width: 1440, height: 900 }, { colorScheme: scheme });
    await page.locator('#lines .fix', { hasText: 'export' }).click();
    await page.getByText('I heard “exsport”.').waitFor();
    await page.screenshot({ path: `${dir}/${name}.png` });
    await context.close();
  }
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.locator('#lines .fix.doubt').click();
  await page.getByRole('textbox', { name: 'Line 4 text' }).waitFor();
  await page.screenshot({ path: `${dir}/words-notfixed-1440.png` });
  await context.close();
  const phone = await open({ width: 390, height: 844 }, { hasTouch: true });
  await phone.page.screenshot({ path: `${dir}/words-390.png` });
  await phone.context.close();
});
