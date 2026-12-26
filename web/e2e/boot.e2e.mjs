import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until } from './harness.mjs';

const open = async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => sessionStorage.clear());
  let loads = 0;
  page.on('request', (r) => { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loads++; });
  return { context, page, loads: () => loads };
};
const lose = (page, module, when) => page.route(`**${module}`, (route) => (when() ? route.abort('failed') : route.continue()));
const shown = (page) => page.evaluate(() => !document.body.hidden && !document.body.classList.contains('booting')
  && !document.querySelector('[data-view="wait"]:not([hidden]), #settings[hidden], #sheet:empty'));
const LOST = 'The page did not load.';

for (const [path, module] of [
  ['/', '/lib/index-page.js'],
  ['/recording.html?id=none', '/lib/session.js'],
  ['/recording.html?id=none', '/lib/recording-view.js'],
  ['/add.html?local=none', '/lib/session.js'],
  ['/settings.html', '/lib/settings-page.js'],
  ['/add.html?local=none', '/lib/add-run.js'],
  ['/users.html', '/lib/session.js'],
  ['/users.html', '/lib/settings-page.js'],
  ['/setup.html', '/lib/setup-page.js'],
]) {
  test(`${path} loads again by itself when ${module} is cut off once`, async () => {
    const { context, page, loads } = await open();
    await lose(page, module, () => loads() === 1);
    await page.goto(`${base}${path}`);
    await until(async () => {
      assert.equal(loads(), 2);
      assert.equal(await shown(page), true);
    });
    assert.equal(await page.getByText(LOST).count(), 0);
    await context.close();
  });
}

test('a module that stays lost ends in a message after one reload, and Reload brings the page back', async () => {
  const { context, page, loads } = await open();
  let lost = true;
  await lose(page, '/lib/session.js', () => lost);
  await page.goto(`${base}/recording.html?id=none`);
  await page.getByText(LOST).waitFor();
  await sleep(1500);
  assert.equal(loads(), 2);
  lost = false;
  await page.getByRole('button', { name: 'Reload' }).click();
  await until(async () => assert.equal(await shown(page), true));
  assert.equal(await page.getByText(LOST).count(), 0);
  await context.close();
});

test('a key press on a page that is still blank does not stop the reload of a boot module', async () => {
  const { context, page, loads } = await open();
  let cut;
  const asked = new Promise((resolve) => { cut = resolve; });
  await page.route('**/lib/profile-menu.js', (route) => (loads() === 1 ? cut(route) : route.continue()));
  await page.goto(`${base}/settings.html`, { waitUntil: 'commit' });
  const held = await asked;
  assert.equal(await page.evaluate(() => document.body.hidden), true);
  await page.keyboard.press('Tab');
  await held.abort('failed');
  await until(async () => {
    assert.equal(loads(), 2);
    assert.equal(await shown(page), true);
  });
  await context.close();
});

test('a part that does not load on a shown page does not reload or replace it', async () => {
  const { context, page, loads } = await open();
  await page.goto(`${base}/settings.html`);
  await until(async () => assert.equal(await shown(page), true));
  await lose(page, '/lib/nothing.js', () => true);
  await page.evaluate(() => { import('/lib/nothing.js'); });
  await sleep(1500);
  assert.equal(loads(), 1);
  assert.equal(await page.getByText(LOST).count(), 0);
  assert.equal(await shown(page), true);
  await context.close();
});
