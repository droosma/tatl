// Run: npm run e2e --prefix web. The shell is precached, so the home page renders offline after one visit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

test('the home page renders offline after one visit', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  console.log('installabilityErrors:', JSON.stringify(installabilityErrors));
  assert.deepEqual(installabilityErrors, []);
  const { url, errors } = await cdp.send('Page.getAppManifest');
  console.log('manifest:', url, 'errors:', JSON.stringify(errors));
  const title = await page.title();
  await context.setOffline(true);
  await page.reload();
  assert.equal(await page.title(), title);
  assert.ok(await page.locator('h1').first().isVisible());
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/offline-home.png` });
  await context.close();
});

// E2E_SHOTS=<dir> saves the screenshots used as PR proof.
test('a file saved offline reaches the server through the service worker, with no page uploading', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { type: 'module' }).then(() => navigator.serviceWorker.ready));
  await page.reload();
  await context.setOffline(true);
  await page.evaluate(() => {
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share', enctype: 'multipart/form-data' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'audio' });
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(300000)], 'Train 2026-12-03 08-15.m4a', { type: 'audio/mp4' }));
    input.files = transfer.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  });
  await page.waitForURL(/\/add\.html\?local=/);
  await page.waitForFunction(() => document.getElementById('title').value !== ''); // the default title is in
  await page.fill('#title', 'Saved on the train');
  await page.click('#form button[type=submit]');
  await page.waitForURL(/\/recording\.html\?local=/);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/offline-1-saved-offline.png` });
  await page.close(); // no page is left to upload
  await context.setOffline(false);

  const next = await context.newPage();
  await next.goto(`${base}/settings.html`);
  await next.evaluate(() => navigator.serviceWorker.ready.then((r) => r.active.postMessage({ type: 'sync' })));
  let list = [];
  for (let i = 0; i < 60 && !list.some((r) => r.title === 'Saved on the train'); i++) {
    await sleep(500);
    list = await next.evaluate(() => fetch('/api/recordings').then((r) => r.json()));
  }
  assert.ok(list.some((r) => r.title === 'Saved on the train'), 'the worker uploaded the recording: ' + JSON.stringify(list));
  await next.goto(`${base}/`);
  await next.getByText('Saved on the train').first().waitFor();
  if (process.env.E2E_SHOTS) await next.screenshot({ path: `${process.env.E2E_SHOTS}/offline-2-home-after-reconnect.png` });
  await context.close();
});
