// Run: npm run e2e --prefix web. The shell is precached, so the home page renders offline after one visit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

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
