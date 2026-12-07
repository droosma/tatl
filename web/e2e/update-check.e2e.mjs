// Run: node e2e/update-check.e2e.mjs. The app asks for a new sw.js when it comes back to the screen.
// The harness cannot swap the served version, so a spy on reg.update() stands in for a new deploy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

test('visibility, focus and online ask the browser to update at most once a minute', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The next load has a controller. Spy on update() before boot.
  await page.addInitScript(() => {
    window.__updates = 0;
    const real = ServiceWorkerRegistration.prototype.update;
    ServiceWorkerRegistration.prototype.update = function () { window.__updates++; return real.call(this); };
  });
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const visible = () => page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    return window.__updates;
  });
  // The listeners are wired after register() resolves: poll until the first update() is seen.
  await page.waitForFunction(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    return window.__updates > 0;
  });
  assert.equal(await page.evaluate(() => window.__updates), 1);
  await visible(); // inside the 60 s gap: no second update
  assert.equal(await page.evaluate(() => window.__updates), 1);
  await page.evaluate(() => { dispatchEvent(new Event('focus')); dispatchEvent(new Event('online')); });
  assert.equal(await page.evaluate(() => window.__updates), 1);
  assert.equal(await page.locator('.update-bar').count(), 0);
  await context.close();
});
