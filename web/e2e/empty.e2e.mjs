// Run: node web/e2e/empty.e2e.mjs. The home page without rows: an empty list, a filter without a result, a failed and a slow load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, sleep, until } from './harness.mjs';

const SIZES = [[1440, 900], [390, 844]];
const RECORDS = [
  { id: 'a', title: 'Roadmap review', state: 'Done', uploadedAt: '2026-12-05T10:05:00Z', attendees: ['Mara'], tags: ['planning'] },
  { id: 'b', title: 'Supplier call', state: 'Failed', uploadedAt: '2026-12-04T10:05:00Z', attendees: ['Tess'], tags: [] },
];
const TITLE = 'Nothing to tattle yet.';

// `answer(route)` answers each list request.
const open = async ([width, height], answer, { search = '', ...options } = {}) => {
  const context = await browser.newContext({ viewport: { width, height }, ...(width < 700 && { hasTouch: true, isMobile: true }), ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 }));
  await page.route('**/api/recordings', answer);
  await page.goto(`${base}/${search}`);
  return { context, page };
};
const json = (records) => (route) => route.fulfill({ json: records });
const shot = async (page, name) => {
  if (!process.env.E2E_SHOTS) return;
  await sleep(1200); // she lands
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
};
const serious = async (page) => (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => v.id);
// The visible buttons of the page. The profile menu is a summary, not one of these.
const buttons = (page) => page.locator('button:visible, .btn:visible').allInnerTexts();
const seated = (page, id) => until(async () => assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().seat?.id), id));

for (const size of SIZES) {
  const [width, height] = size;
  for (const scheme of ['light', 'dark']) {
    test(`${width} ${scheme}: an empty list shows one button and no filters`, async () => {
      const { context, page } = await open(size, json([]), { colorScheme: scheme });
      await page.getByText(TITLE).waitFor();
      await page.getByText('Bring me a recording. I listen, then I tell you who said what.').waitFor();
      assert.deepEqual((await buttons(page)).map((t) => t.trim()), ['Add recordings']);
      for (const hidden of ['#q', '#searchButton', '#pills', '#filterButton', '#pane', '#needsStrip', '#calmLine']) assert.equal(await page.locator(hidden).isVisible(), false, hidden);
      assert.equal(await page.getByText(width < 700 ? 'm4a, mp3, wav or aac' : 'or drop audio files anywhere: m4a, mp3, wav, aac').isVisible(), true);
      const [seat, block, add] = await Promise.all(['#emptySeat', '#empty', '#add'].map((s) => page.locator(s).boundingBox()));
      assert.equal(seat.height, 88);
      assert.ok(Math.abs(block.x + block.width / 2 - width / 2) <= 2, `the block is in the middle: ${JSON.stringify(block)}`);
      if (width < 700) assert.ok(height - (add.y + add.height) <= 17 && add.width >= width - 33, `the button lies at the bottom: ${JSON.stringify(add)}`);
      else assert.ok(add.y > seat.y && add.y + add.height < height, `the button is in the block: ${JSON.stringify(add)}`);
      await seated(page, 'emptySeat');
      assert.deepEqual(await serious(page), []);
      await shot(page, `empty-${width}-${scheme}`);
      // The keyboard stops on the file field, and the button shows the ring.
      for (let i = 0; i < 8 && await page.evaluate(() => document.activeElement.id) !== 'pick'; i++) await page.keyboard.press('Tab');
      assert.equal(await page.locator('#add').evaluate((e) => getComputedStyle(e).outlineStyle), 'solid');
      // The one button opens the file picker.
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#add').click();
      await chooser;
      await context.close();
    });

    test(`${width} ${scheme}: a failed load offers Try now and recovers by itself`, async () => {
      let down = true;
      let calls = 0;
      const { context, page } = await open(size, (route) => { calls++; return down ? route.fulfill({ status: 500 }) : route.fulfill({ json: RECORDS }); }, { colorScheme: scheme });
      await page.getByText('The recordings did not load, and I try again.').waitFor();
      assert.equal(await page.locator('#empty').isVisible(), false);
      await seated(page, 'errorSeat');
      assert.deepEqual(await serious(page), []);
      await shot(page, `failed-${width}-${scheme}`);
      // A press that fails again keeps the block.
      const before = calls;
      await page.getByRole('button', { name: 'Try now' }).click();
      await until(() => assert.equal(calls, before + 1));
      assert.equal(await page.locator('#loadError').isVisible(), true);
      down = false;
      await page.locator('#recordings li').first().waitFor({ timeout: 20000 }); // no press
      assert.equal(await page.locator('#loadError').isVisible(), false);
      await context.close();
    });
  }

  test(`${width}: Try now loads the list at once`, async () => {
    let down = true;
    const { context, page } = await open(size, (route) => (down ? route.abort() : route.fulfill({ json: [] })));
    await page.getByText('No connection, I try again.').waitFor();
    down = false;
    const pressed = Date.now();
    await page.getByRole('button', { name: 'Try now' }).click();
    await page.getByText(TITLE).waitFor();
    assert.ok(Date.now() - pressed < 5000, 'the press does not wait for the timer');
    assert.equal(await page.locator('#loadError').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'pick'); // the button is gone, the focus is not lost
    await context.close();
  });

  test(`${width}: an answer with an invalid body is a failed load, and Try now keeps the focus on the page`, async () => {
    let down = true;
    const { context, page } = await open(size, (route) => (down ? route.fulfill({ contentType: 'application/json', body: '[{"id":' }) : route.fulfill({ json: RECORDS })));
    await page.getByText('The recordings did not load, and I try again.').waitFor();
    down = false;
    await page.getByRole('button', { name: 'Try now' }).press('Enter');
    await page.locator('#recordings li').first().waitFor();
    assert.equal(await page.locator('#loadError').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.pill), 'open');
    await context.close();
  });

  test(`${width}: a slow load shows no empty block before the answer`, async () => {
    let release;
    const answered = new Promise((r) => { release = r; });
    const { context, page } = await open(size, async (route) => { await answered; await route.fulfill({ json: [] }); });
    await page.locator('#slow').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#empty').isVisible(), false);
    release();
    await page.getByText(TITLE).waitFor();
    await context.close();
  });

  test(`${width}: a filter without a result says so and offers Clear all`, async () => {
    const { context, page } = await open(size, json(RECORDS), { search: '?status=processed' });
    await page.getByText('No recordings match these filters.').waitFor();
    assert.equal(await page.locator('#empty').isVisible(), false);
    assert.equal(await page.locator('#pills').isVisible(), true);
    await page.locator('#noMatch').getByRole('button', { name: 'Clear all' }).click();
    assert.equal(await page.locator('#recordings li').count(), 2);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.pill), 'open');
    if (width < 700) await page.locator('#searchButton').click();
    await page.locator('#q').fill('zzz');
    await page.getByText('Nothing with “zzz”.').waitFor();
    await context.close();
  });
}

test('the first upload of an empty list opens its sheet, and the header gets Add back with the first row', async () => {
  let records = [];
  const { context, page } = await open([1440, 900], (route) => route.fulfill({ json: records }));
  await page.getByText(TITLE).waitFor();
  await page.route('**/api/uploads**', (route) => route.abort()); // the file stays on this device
  await page.locator('#pick').setInputFiles({ name: 'First.m4a', mimeType: 'audio/mp4', buffer: Buffer.from('x') });
  await page.locator('.sheet-row').waitFor();
  assert.equal(await page.locator('#pane').isVisible(), true);
  const filled = (selector) => page.locator(selector).evaluate((e) => getComputedStyle(e).backgroundImage !== 'none');
  assert.equal(await filled('#pane .sheet-actions .start'), true);
  assert.equal(await filled('.empty-add #add'), false, 'Start is the one filled button');
  records = RECORDS;
  await page.evaluate(() => dispatchEvent(new Event('tatl-uploaded')));
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.locator('header.top #add').isVisible(), true);
  assert.equal(await page.locator('#pills').isVisible(), true);
  assert.equal(await page.locator('#empty').isVisible(), false);
  await context.close();
});
