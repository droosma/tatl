// Run: node web/e2e/export.e2e.mjs. Export and import: the line of the profile menu, the section and the download of the real host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const axe = async (page) => assert.deepEqual((await new AxeBuilder({ page }).include('header.top').include('#settings').analyze()).violations.map((v) => v.id), []);
const fits = async (page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');

async function open(path, { width = 1440, height = 900, scheme = 'light' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?userId=1&post_login_redirect_uri=/manifest.webmanifest`);
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${base}${path}`);
  await page.locator('details.profile .who strong').filter({ hasText: /./ }).waitFor({ state: 'attached' });
  return { context, page };
}
const summary = (page) => page.locator('details.profile > summary');
const line = (page) => page.locator('details.profile').getByRole('link', { name: 'Export and import' });
const button = (page) => page.getByRole('button', { name: 'Export everything' });
const NAME = /^Tatl export \d{4}-\d{2}-\d{2}\.zip$/;

test('each page with a profile menu has the line between Settings and Sign out', async () => {
  const { context, page } = await open('/');
  for (const path of ['/', '/add.html', '/recording.html?id=none', '/settings.html', '/users.html']) {
    await page.goto(`${base}${path}`);
    const lines = await page.locator('details.profile .menu > :is(a, form)').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(lines, ['Users', 'Settings', 'Export and import', 'Sign out'], path);
    assert.equal(await page.locator('details.profile .menu > a', { hasText: 'Export and import' }).getAttribute('href'), '/settings.html#data', path);
  }
  await context.close();
});

for (const [width, height] of [[390, 844], [1440, 900]]) {
  for (const scheme of ['light', 'dark']) {
    test(`${width} px ${scheme}: menu, section, press, download name and axe`, async () => {
      const { context, page } = await open('/', { width, height, scheme });
      await summary(page).click();
      await shot(page, `export-menu-${width}-${scheme}`);
      await axe(page);
      await line(page).click();
      await page.locator('#export-amount').getByText('You have no recordings yet.').waitFor();
      assert.equal(new URL(page.url()).hash, '#data');
      assert.match(await page.locator('#export').innerText(), /Your Speech key and Claude token are not in it\./);
      await fits(page);
      await shot(page, `export-section-${width}-${scheme}`);
      await axe(page);
      const [download] = await Promise.all([page.waitForEvent('download'), button(page).click()]);
      assert.match(download.suggestedFilename(), NAME);
      assert.equal(await download.failure(), null);
      await page.getByText('The download runs in your browser.').waitFor();
      await page.waitForTimeout(500); // a download must not load the frame
      assert.equal(await page.locator('#export-error').textContent(), '');
      assert.equal(new URL(page.url()).pathname, '/settings.html');
      await shot(page, `export-pressed-${width}-${scheme}`);
      await axe(page);
      await context.close();
    });
  }

  test(`${width} px: keyboard only, from the menu to the download, also from Settings itself`, async () => {
    for (const path of ['/', '/settings.html#tags']) {
      const { context, page } = await open(path, { width, height });
      await summary(page).focus();
      await page.keyboard.press('Enter');
      for (let i = 0; i < 12 && !await line(page).evaluate((e) => e === document.activeElement); i++) await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await button(page).waitFor();
      assert.equal(await page.locator('details.profile').evaluate((e) => e.open), false, path);
      for (let i = 0; i < 20 && !await button(page).evaluate((e) => e === document.activeElement); i++) await page.keyboard.press('Tab');
      const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
      assert.match(download.suggestedFilename(), NAME);
      await context.close();
    }
  });
}

for (const [status, json, text] of [[409, { reason: 'export-running' }, 'An export of yours is still running.'], [500, undefined, 'The export did not start.']]) {
  test(`a ${status} shows in the card with the way on, and the page stays`, async () => {
    const { context, page } = await open('/settings.html#data');
    await page.route('**/api/export', (route) => route.fulfill({ status, json, headers: { 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'" } }));
    await button(page).click();
    await page.locator('#export-error').getByText(text).waitFor();
    assert.equal(new URL(page.url()).pathname, '/settings.html');
    await shot(page, `export-${status}`);
    await axe(page);
    await context.close();
  });
}

test('at 320 px the menu and the section fit', async () => {
  const { context, page } = await open('/settings.html#data', { width: 320, height: 640 });
  await summary(page).click();
  const box = await page.locator('details.profile .menu').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320, JSON.stringify(box));
  const one = await line(page).boundingBox();
  assert.ok(one.height <= 48, `the line stays one line: ${one.height}`);
  await fits(page);
  await shot(page, 'export-menu-320');
  await context.close();
});
