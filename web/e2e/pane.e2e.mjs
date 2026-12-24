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

test('at 1440x900 the page does not scroll; the list and the work area scroll on their own; the side is narrow', async () => {
  for (let i = 0; i < 30; i++) RECORDS.push({ id: `x${i}`, title: `Invented ${i}`, state: 'Done', uploadedAt: at });
  HTML.d1 = '<h3>Long</h3>' + '<p>A long invented sentence for the work area.</p>'.repeat(80);
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody h3').waitFor();
  const m = await page.evaluate(() => {
    const se = document.scrollingElement, list = document.querySelector('.home-list'), pane = document.getElementById('pane');
    const text = document.querySelector('#paneBody .output-text'), side = document.querySelector('#paneBody .read-side');
    list.scrollTop = 50; pane.scrollTop = 50;
    return { page: se.scrollHeight - se.clientHeight, list: [list.scrollHeight > list.clientHeight, list.scrollTop], pane: [pane.scrollHeight > pane.clientHeight, pane.scrollTop], text: text.getBoundingClientRect().width, side: side && getComputedStyle(side).display !== 'none' ? side.getBoundingClientRect().width : 0 };
  });
  assert.equal(m.page, 0);
  assert.deepEqual(m.list, [true, 50]);
  assert.deepEqual(m.pane, [true, 50]);
  assert.ok(m.side <= 240 && m.text > m.side, JSON.stringify(m));
  const shot = (name, full) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: full });
  await page.evaluate(() => { document.querySelector('.home-list').scrollTop = 0; document.getElementById('pane').scrollTop = 0; });
  await shot('work-1440');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await shot('work-1920');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/recording.html?id=d1`);
  await page.locator('.output-text h3').waitFor();
  const w = await page.evaluate(() => { const t = document.querySelector('.output-text').getBoundingClientRect(), d = document.querySelector('.read-side').getBoundingClientRect(); return { sideLeft: d.left, textRight: t.right, side: d.width, top: Math.abs(d.top - t.top) }; });
  assert.ok(w.sideLeft >= w.textRight && w.side <= 240 && w.top < 200, JSON.stringify(w));
  await shot('recording-1440');
  await context.close();
});

// #560: every API answer of the recording takes 300 ms. Each animation frame after the click is sampled.
async function watchSelection(page, name) {
  await page.evaluate(() => {
    window.__frames = [];
    const shown = (s) => !!document.querySelector('#paneBody ' + s)?.checkVisibility();
    const sample = () => {
      const view = document.querySelector('#paneBody .rec-view');
      window.__frames.push({
        form: shown('#form'), emptyStatus: shown('#pipeline') && !document.querySelector('#paneBody #state').textContent,
        status: shown('#pipeline'), waiting: !!view?.classList.contains('loading'),
        placeholder: view ? getComputedStyle(view, '::after').opacity === '1' : false,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.getByRole('link', { name }).click();
}
const slow = (page) => page.route(/\/api\/recordings\/d[12](\/output-view)?$/, async (route) => { await sleep(300); await route.fallback(); });

test('selecting another recording never shows the empty details form or status card', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await slow(page);
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody .output-text h3').first().waitFor();
  await watchSelection(page, /Budget call/);
  await sleep(250);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/selection-wait.png` });
  await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
  await sleep(100);
  const frames = await page.evaluate(() => window.__frames);
  assert.ok(frames.some((f) => f.waiting && f.placeholder), 'the placeholder showed during the wait');
  assert.deepEqual(frames.filter((f) => f.form || f.emptyStatus || (f.waiting && f.status)), []);
  console.log(`frames sampled: ${frames.length}, while loading: ${frames.filter((f) => f.waiting).length}, with form or empty status: 0`);
  await context.close();
});

test('a failed load in the work area shows its message and no empty parts', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.route(/\/api\/recordings\/d2$/, async (route) => { await sleep(300); await route.fulfill({ status: 500, json: {} }); });
  await watchSelection(page, /Budget call/);
  await page.locator('#paneBody #recStatus', { hasText: 'did not load (HTTP 500)' }).waitFor();
  await sleep(100);
  assert.deepEqual(await page.evaluate(() => window.__frames.filter((f) => f.form || f.status)), []);
  await context.close();
});

// The first answer fails; the live push brings a later one.
for (const [how, fail, message] of [
  ['an HTTP 500', (route) => route.fulfill({ status: 500, json: {} }), 'did not load (HTTP 500)'],
  ['a rejected request', (route) => route.abort(), 'The recording did not load. Try again later.'],
]) {
  test(`a later answer after ${how} shows the form and the text and clears the message`, async () => {
    const { context, page } = await open({ width: 1440, height: 900 });
    let live, failing = true;
    await page.routeWebSocket('**/api/live', (ws) => { live = ws; });
    await page.route(/\/api\/recordings\/d2$/, (route) => (failing ? fail(route) : route.fallback()));
    await page.reload(); // the socket route applies to new connections
    await page.getByRole('link', { name: /Budget call/ }).click();
    const status = page.locator('#paneBody #recStatus');
    await status.filter({ hasText: message }).waitFor();
    assert.equal(await page.locator('#paneBody #form').isVisible(), false);
    failing = false;
    live.send(JSON.stringify({ type: 'state', id: 'd2' }));
    await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
    await page.locator('#paneBody').getByRole('tab', { name: 'Details' }).click();
    assert.equal(await page.locator('#paneBody #form').isVisible(), true);
    assert.equal(await page.locator('#paneBody #pipeline').isVisible(), false); // finished: no status card
    assert.equal(await page.locator('#paneBody #title').isEnabled(), true);
    assert.equal(await page.locator('#paneBody #form button[type=submit]').isEnabled(), true);
    assert.equal(await status.textContent(), '');
    await context.close();
  });
}
