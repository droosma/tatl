// Run: npm run e2e --prefix web. The work area next to the list on a wide screen shows the output of a finished recording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const at = '2026-12-01T10:05:00Z';
const RECORDS = [
  { id: 'd1', title: 'Weekly sync', state: 'Done', uploadedAt: at },
  { id: 'd2', title: 'Budget call', state: 'Done', uploadedAt: at },
  { id: 'q1', title: 'Waiting one', state: 'Queued', uploadedAt: at },
];
const HTML = {
  d1: '<h3>Decisions</h3><p>See <a href="https://example.org/plan">the plan</a> for the details of this long sentence.</p><table><tr><td>cell</td><td>b</td></tr></table>',
  d2: '<h3>Budget</h3>',
};

const open = async (viewport, options = {}, search = '') => {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: RECORDS }));
  // The work area mounts the recording view: it reads the one recording too.
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: { ...RECORDS.find((r) => route.request().url().endsWith('/' + r.id)), attendees: [], tags: [], locales: 'en-US', artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/*/output-view', async (route) => {
    const id = route.request().url().split('/').at(-2);
    if (id === 'd1' && globalThis.slowD1) await sleep(600);
    await route.fulfill({ body: HTML[id], contentType: 'text/html' });
  });
  await page.goto(`${base}/${search}`);
  await page.locator('#recordings li').first().waitFor();
  return { context, page };
};

test('a click shows the output, marks the row and keeps the choice in the URL across a reload', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  assert.match(await page.locator('.pane-empty').innerText(), /Pick a finished recording/);
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody h3').waitFor();
  assert.equal(await page.locator('#paneBody td').first().innerText(), 'cell');
  assert.equal(await page.locator('#paneTitle').innerText(), 'Weekly sync');
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(new URL(page.url()).searchParams.get('open'), 'd1');
  assert.equal(await page.locator('a.row[aria-current=true]').count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'paneTitle');
  await page.reload();
  await page.locator('#paneBody h3').waitFor();
  await context.close();
});

test('Ctrl click opens the recording page in a new tab and a Queued row opens in the work area', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: /Weekly sync/ }).click({ modifiers: ['Control'] });
  assert.match((await popup).url(), /recording\.html\?id=d1/);
  assert.equal(await page.locator('#paneTitle').innerText(), '');
  await page.getByRole('link', { name: /Waiting one/ }).click(); // #451: every state opens in the work area
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Waiting one');
  assert.equal(new URL(page.url()).pathname, '/');
  await context.close();
});

test('two fast clicks show the second output', async () => {
  globalThis.slowD1 = true;
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.getByRole('link', { name: /Budget call/ }).click();
  await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
  await sleep(900);
  assert.equal(await page.locator('#paneBody h3').innerText(), 'Budget');
  globalThis.slowD1 = false;
  await context.close();
});

test('Escape empties the pane and focuses the row', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody h3').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#paneBody').innerText(), '');
  assert.equal(new URL(page.url()).searchParams.has('open'), false);
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Weekly sync/);
  await context.close();
});

test('at 1000 px a click opens the recording page and there is no pane', async () => {
  const { context, page } = await open({ width: 1000, height: 900 });
  assert.equal(await page.locator('#pane').isVisible(), false);
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.waitForURL(/recording\.html\?id=d1/);
  await context.close();
});

test('a table cell and a link in the pane read as plain text', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody td').first().waitFor();
  const look = await page.evaluate(() => {
    const style = (e) => getComputedStyle(e);
    const p = document.querySelector('#paneBody .output-text p');
    const [td, td2] = document.querySelectorAll('#paneBody .output-text td');
    const a = document.querySelector('#paneBody .output-text a');
    return { p: style(p).fontFamily, td: style(td).fontFamily, space: style(td).whiteSpace, color: style(p).color, td2color: style(td2).color, size: style(p).fontSize, tdsize: style(td).fontSize, link: style(a).display };
  });
  assert.equal(look.td, look.p);
  assert.equal(look.space, 'normal');
  assert.equal(look.td2color, look.color);
  assert.equal(look.tdsize, look.size);
  assert.equal(look.link, 'inline');
  await context.close();
});
