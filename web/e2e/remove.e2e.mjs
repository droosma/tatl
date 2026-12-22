// Run: node web/e2e/remove.e2e.mjs (also in npm run e2e). Remove a file that did not upload, on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const NAME = 'Supplier call.m4a';

test('a failed file is removed after the question, Cancel keeps it, and it stays away after a reload', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  await page.route('**/api/uploads**', (route) => route.fulfill({ status: 404 })); // as an earlier server: the upload fails
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', { name: NAME, mimeType: 'audio/mp4', buffer: Buffer.alloc(4096, 1) });
  await page.waitForURL(/\/add\.html\?local=/);
  const sheet = page.locator('.sheet-row');
  await sheet.getByRole('button', { name: `Remove ${NAME}` }).waitFor();

  await page.locator('.upload-bar summary').click();
  const remove = page.locator('.upload-bar').getByRole('button', { name: `Remove ${NAME}` });
  await remove.waitFor();
  await shot(page, 'remove-1-bar');
  await remove.click();
  const question = page.getByRole('dialog', { name: 'Remove this file?' });
  assert.match(await question.innerText(), /only copy/);
  await shot(page, 'remove-2-question');
  await question.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await sheet.count(), 1);
  assert.equal(await remove.count(), 1);

  await remove.click();
  await question.getByRole('button', { name: 'Remove' }).click();
  await page.locator('.upload-bar').waitFor({ state: 'hidden' });
  await sheet.waitFor({ state: 'detached' });
  await shot(page, 'remove-3-after');

  await page.reload();
  await page.locator('.sheet h1').waitFor();
  await sleep(2500); // the bar reads the outbox again
  assert.equal(await sheet.count(), 0);
  assert.equal(await page.locator('.upload-bar').isHidden(), true);
  await context.close();
});

test('removing the lead in the joined add sheet leaves the other file as a normal recording', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  await page.route('**/api/uploads**', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', ['One.m4a', 'Two.m4a'].map((name) => ({ name, mimeType: 'audio/mp4', buffer: Buffer.alloc(4096, 1) })));
  await page.waitForURL(/\/add\.html\?local=/);
  await page.getByRole('switch').check();
  await page.locator('#parts li').nth(1).waitFor();
  await page.locator('#parts').getByRole('button', { name: 'Remove One.m4a' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await page.locator('.sheet-row').getByRole('button', { name: 'Remove Two.m4a' }).waitFor();
  assert.equal(await page.locator('.sheet-row').count(), 1);
  const joins = await page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).map((r) => r.join));
  assert.deepEqual(joins, [null]);
  await context.close();
});
