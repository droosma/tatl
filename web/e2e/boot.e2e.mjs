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
const shown = (page) => page.evaluate(() => !document.body.hidden && document.body.dataset.view !== 'wait' && !document.body.classList.contains('booting'));
const LOST = 'The page did not load.';

for (const [path, module] of [
  ['/', '/lib/index-page.js'],
  ['/recording.html?id=none', '/lib/session.js'],
  ['/recording.html?id=none', '/lib/recording-view.js'],
  ['/add.html?local=none', '/lib/session.js'],
  ['/settings.html', '/lib/settings-page.js'],
  ['/users.html', '/lib/session.js'],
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

test('a part that does not load after the person used the page does not reload it', async () => {
  const { context, page, loads } = await open();
  await page.goto(`${base}/settings.html`);
  await until(async () => assert.equal(await shown(page), true));
  await page.keyboard.press('Tab');
  await lose(page, '/lib/nothing.js', () => true);
  await page.evaluate(() => { import('/lib/nothing.js'); });
  await sleep(1500);
  assert.equal(loads(), 1);
  assert.equal(await page.getByText(LOST).count(), 0);
  await context.close();
});
