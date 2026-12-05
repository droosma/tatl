// Run: npm run e2e --prefix web. Needs docker (postgres) and a Debug build of Tatl.Host.
// E2E_SHOTS=<dir> saves a screenshot per step. E2E_VIDEO=<dir> records a video per test. E2E_PG=<connection string> reuses a database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

async function newPage() {
  const context = await browser.newContext({ recordVideo: process.env.E2E_VIDEO ? { dir: process.env.E2E_VIDEO } : undefined });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { type: 'module' }).then(() => navigator.serviceWorker.ready));
  await page.reload(); // the service worker now controls the page
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller));
  return { context, page };
}

// A multipart POST to /share, as the Android share sheet does it.
async function share(page, name, bytes) {
  await page.evaluate(({ name, bytes }) => {
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share', enctype: 'multipart/form-data' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'audio' });
    const data = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 65536) crypto.getRandomValues(data.subarray(i, Math.min(i + 65536, bytes)));
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], name, { type: 'audio/mp4' }));
    input.files = transfer.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, { name, bytes });
  await page.waitForURL(/\/add\.html\?local=/);
}

const MB = 1024 * 1024;
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });

test('a multipart POST to /share uploads the file and lists the recording', async () => {
  const { context, page } = await newPage();
  await share(page, 'Weekly 2026-12-01 10-00.m4a', 12 * MB);
  await page.getByText('Weekly 2026-12-01 10-00.m4a').waitFor();
  assert.equal(await page.locator('#title').inputValue(), 'Weekly 2026-12-01 10-00');
  // 100% is the last byte sent, not the server's answer: leaving the page now aborts the final request and the home page uploads the file again.
  // The outbox file is cleared only when the upload is complete.
  await page.waitForFunction(() => new Promise((resolve) => {
    const open = indexedDB.open('tatl');
    open.onsuccess = () => {
      const all = open.result.transaction('outbox').objectStore('outbox').getAll();
      all.onsuccess = () => { open.result.close(); resolve(all.result.length > 0 && all.result.every((r) => r.recordingId && !r.file)); };
    };
  }), null, { timeout: 60000, polling: 500 });
  await page.goto(`${base}/`);
  await page.waitForSelector('#recordings li a');
  assert.ok((await page.locator('#recordings li').count()) >= 1);
  await context.close();
});

test('the upload resumes after offline/online and metadata typed meanwhile is saved', async () => {
  const { context, page } = await newPage();
  // Slow each chunk so the upload is still running when the connection drops.
  await context.route('**/api/uploads/*', async (route) => { await sleep(1000); await route.continue(); });
  await share(page, 'Offsite 2026-12-02 09-30.m4a', 12 * MB);
  await page.waitForFunction(() => Number(document.getElementById('progress').value) > 0, null, { timeout: 30000 });
  await shot(page, '1-share-progress');
  await page.fill('#title', 'Typed during upload');
  await page.click('#form button[type=submit]');
  await page.waitForURL(/\/recording\.html\?local=/);
  await context.setOffline(true);
  await sleep(2000);
  await shot(page, '2-offline-paused');
  assert.ok(Number(await page.locator('#progress').getAttribute('value')) < 100);
  await context.setOffline(false);
  await page.waitForFunction(() => document.getElementById('title').value === 'Typed during upload', null, { timeout: 90000 });
  await shot(page, '3-resumed-saved');
  assert.equal(await page.locator('#title').inputValue(), 'Typed during upload');
  const list = await page.evaluate(() => fetch('/api/recordings').then((r) => r.json()));
  assert.ok(list.some((r) => r.title === 'Typed during upload'));
  await context.close();
});
