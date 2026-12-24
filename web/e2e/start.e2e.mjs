// Run: node web/e2e/start.e2e.mjs (also in npm run e2e). Start on the home page always leads to something to do (#538).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const rec = (id, title, state, day) => ({ id, title, state, uploadedAt: `2026-12-${day}T10:05:00Z`, recordedAt: `2026-12-${day}T10:05:00Z`, attendees: [], tags: [], locales: 'en-US', artifacts: { raw: true } });

const home = async (records) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: records }));
  await page.route(/\/api\/recordings\/[^/?]+(\/.*)?$/, (route) => {
    const [, id, rest] = new URL(route.request().url()).pathname.match(/\/api\/recordings\/([^/]+)(\/.*)?$/);
    if (!rest) return route.fulfill({ json: records.find((r) => r.id === id) });
    if (rest === '/speakers') return route.fulfill({ json: { attendees: [], asking: null, labels: [] } });
    return route.fulfill({ body: 'Guest-1: hello\n', contentType: 'text/plain' });
  });
  await page.goto(`${base}/`);
  await page.locator('#startWalk').waitFor();
  return { context, page };
};
const title = (page, text) => page.waitForFunction((t) => document.getElementById('paneTitle').textContent === t, text);
const focused = (page) => page.evaluate(() => document.activeElement.id);

test('Start moves on from the open recording, also after a reload, and shows the Details form', async () => {
  const { context, page } = await home([rec('a', 'Alpha call', 'AwaitingDetails', '05'), rec('b', 'Bravo call', 'AwaitingSpeakers', '04')]);
  await page.locator('#startWalk').click();
  await title(page, 'Alpha call');
  await page.locator('#form').waitFor();
  assert.equal(await page.locator('#tab-details').getAttribute('aria-selected'), 'true');
  await shot(page, 'start-first-press');
  await page.locator('#startWalk').click();
  await title(page, 'Bravo call');
  await page.locator('#speakers').waitFor();
  await shot(page, 'start-second-press');

  await page.reload();
  await title(page, 'Bravo call');
  await page.locator('#startWalk').click();
  await title(page, 'Alpha call');
  await page.locator('#form').waitFor();
  // The pane title and the empty form show before the record is loaded: the first fill would overwrite what is typed.
  await page.waitForFunction(() => document.getElementById('title').value === 'Alpha call');

  await page.locator('#title').fill('Typed, not saved');
  const asked = [];
  page.once('dialog', (d) => { asked.push(d.message()); d.dismiss(); });
  await page.locator('#startWalk').click();
  assert.equal(asked.length, 1);
  assert.equal(await page.locator('#paneTitle').innerText(), 'Alpha call');
  assert.equal(await page.locator('#title').inputValue(), 'Typed, not saved');
  await context.close();
});

test('with only the open recording left, Start shows and focuses its form; its own page shows the form too', async () => {
  const { context, page } = await home([rec('a', 'Alpha call', 'AwaitingDetails', '05')]);
  await page.locator('#startWalk').click();
  await title(page, 'Alpha call');
  await page.locator('#form').waitFor();
  await shot(page, 'start-awaiting-details');
  await page.locator('#tab-words').click();
  await page.locator('#startWalk').click();
  assert.equal(await page.evaluate(() => document.activeElement.closest('#form') !== null && document.activeElement.matches('input, select, textarea')), true);
  assert.equal(await page.locator('#form').isVisible(), true);
  await page.goto(`${base}/recording.html?id=a`);
  await page.locator('#form').waitFor();
  await shot(page, 'start-own-page');
  await context.close();
});

test('the first press of Start goes into the recording that opened by itself, the next press walks on', async () => {
  const { context, page } = await home([rec('a', 'Alpha call', 'AwaitingDetails', '05'), rec('b', 'Bravo call', 'AwaitingSpeakers', '04')]);
  await title(page, 'Alpha call');
  await page.waitForFunction(() => document.getElementById('title').value === 'Alpha call');
  await page.locator('#startWalk').click();
  assert.equal(await page.locator('#paneTitle').innerText(), 'Alpha call');
  assert.equal(await page.evaluate(() => document.activeElement.closest('#form') !== null && document.activeElement.matches('input, select, textarea')), true);
  await page.locator('#startWalk').click();
  await title(page, 'Bravo call');
  await context.close();
});
