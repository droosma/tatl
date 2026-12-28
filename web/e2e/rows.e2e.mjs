// Run: node web/e2e/rows.e2e.mjs. The rows of the list (#629): a marker and one second line per state, select, mark and delete
// with mouse, touch and keyboard, long texts, axe and the proof pictures (E2E_SHOTS=<dir>).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, sleep } from './harness.mjs';

const at = (day) => `2026-12-${day}T10:05:00Z`;
// The day of the page, so that the groups and the dates of these rows stay the same. Time still runs from here.
const NOW = '2026-12-22T12:00:00Z';
const rec = (id, title, state, day, extra = {}) => ({ id, title, state, uploadedAt: at(day), processedAt: null, attendees: ['Mara', 'Bram'], tags: ['weekly'], ...extra });
const rows = () => [
  rec('ask', 'Release planning Q1', 'AwaitingAnswers', '20', { questionCount: 3 }),
  rec('who', 'Intake with Hendriks', 'AwaitingSpeakers', '19', { tags: ['client'] }),
  rec('type', 'Walk with Noor', 'AwaitingType', '18', { tags: [] }),
  rec('details', 'Voice memo', 'AwaitingDetails', '17'),
  rec('work', 'Architecture review', 'Transcribing', '16', { tags: ['tech'] }),
  rec('write', 'Budget 2027', 'Writing', '15', { tags: ['finance'] }),
  rec('done', 'Weekly sync', 'Done', '14'),
  rec('fail', 'Voice note on the train', 'Failed', '13', { failureReason: 'speech-auth', tags: [] }),
  rec('token', 'Design critique', 'BlockedAuth', '12', { failureReason: 'claude-auth' }),
  rec('quota', 'Retro sprint 48', 'BlockedQuota', '11', { failureReason: 'claude-quota' }),
];
const LONG = [
  rec('long', 'A very long meeting title about the quarterly supply chain budget review with every department', 'Failed', '21', { failureReason: 'speech-auth', tags: ['finance-and-planning-2027', 'suppliers-and-packaging', 'x'] }),
  rec('crowd', 'Crowd', 'Done', '10', { attendees: ['Maximiliaan van der Westhuizen-Jansen', 'Alexandra de Groot'], tags: ['finance-and-planning-2027'] }),
];

const open = async (options, data = rows(), search = '') => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const calls = [];
  await page.clock.install({ time: NOW });
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: data.filter((r) => !r.gone) }));
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => {
    const req = route.request();
    const r = data.find((x) => req.url().endsWith('/' + x.id));
    if (req.method() === 'GET') return route.fulfill({ json: { locales: 'en-US', ...r, artifacts: { raw: true, corrected: true, output: true } } });
    calls.push([req.method(), r.id]);
    if (req.method() === 'DELETE') { r.gone = true; return route.fulfill({ status: 204, body: '' }); }
    r.processedAt = req.postDataJSON().processed ? at('22') : null;
    return route.fulfill({ json: r });
  });
  await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: '<h3>Notes</h3><p>Go.</p>', contentType: 'text/html' }));
  await page.goto(`${base}/${search}`);
  await page.locator('#recordings li').first().waitFor();
  await sleep(700); // the live socket reloads the list once on open; let that redraw pass
  return { context, page, calls };
};
const row = (page, id) => page.locator(`li[data-id=${id}]`);
const opacity = (locator) => locator.evaluate((e) => getComputedStyle(e).opacity);
const focused = (page) => page.evaluate(() => [document.activeElement.closest('li')?.dataset.id, document.activeElement.className]);

test('each state has its own marker and words; a failed row names the problem', async () => {
  const { context, page } = await open({ viewport: { width: 1440, height: 900 } });
  const seen = await page.locator('#recordings li').evaluateAll((lis) => lis.map((li) => [li.dataset.id, li.querySelector('.marker').dataset.mood, li.querySelector('.marker').dataset.shape, li.querySelector('.state').textContent]));
  assert.deepEqual(seen, [
    ['ask', 'ask', 'question', 'I have 3 questions'], ['who', 'ask', 'people', 'Tell me who is who'], ['type', 'ask', 'page', 'Choose a type'],
    ['details', 'ask', 'edit', 'Save the details'], ['work', 'listen', 'bars', 'Listening to every word'], ['write', 'think', 'pen', 'Writing it up'],
    ['done', 'done', 'check', ', Done'], ['fail', 'trouble', 'mark', 'Speech key rejected'], ['token', 'sleep', 'key', 'Needs a Claude token'],
    ['quota', 'sleep', 'moon', 'Paused, I try again soon'],
  ]);
  const line = await row(page, 'done').locator('.meta-text').evaluate((e) => [...e.childNodes].filter((n) => !n.classList?.contains('vh')).map((n) => n.textContent).join(''));
  assert.match(line, /^[^,]*\d[^·]* · Mara, Bram$/, 'the time and the people, no state word');
  assert.ok((await row(page, 'done').locator('.state').boundingBox()).width <= 1, 'the state is not on screen');
  assert.match(await row(page, 'done').locator('a.row').ariaSnapshot(), /, Done/, 'a screen reader hears it');
  assert.equal(await page.locator('#recordings li').evaluateAll((lis) => lis.some((li) => getComputedStyle(li.parentElement.parentElement, '::before').content !== 'none')), false, 'no trail');
  await context.close();
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]]) {
  test(`at ${width} px the second line stays on one line and the tags give way first`, async () => {
    // Rows of an earlier year have the longest date: the state must still show in full.
    const old = rows().map((r) => ({ ...r, id: `old-${r.id}`, uploadedAt: '2025-12-20T10:05:00Z' }));
    const { context, page } = await open({ viewport: { width, height } }, [...LONG, ...rows(), ...old]);
    const bad = await page.evaluate(() => [...document.querySelectorAll('#recordings li')].flatMap((li) => {
      const meta = li.querySelector('.row-meta');
      const text = meta.querySelector('.meta-text');
      const shown = [...meta.querySelectorAll('.tag')].filter((t) => t.offsetTop < meta.offsetTop + 10);
      const out = [];
      if (meta.getBoundingClientRect().height > 21 || text.getClientRects().length !== 1 || text.getBoundingClientRect().height > 21) out.push('wraps');
      if (text.scrollWidth > text.clientWidth && shown.length) out.push('the text is cut while a tag shows');
      if (shown.some((t) => t.getBoundingClientRect().right > meta.getBoundingClientRect().right + 0.5)) out.push('tag spills');
      if (li.dataset.id.startsWith('old-') && !li.querySelector('.state.vh') && li.querySelector('.state').getBoundingClientRect().right > text.getBoundingClientRect().right + 0.5) out.push('the state is cut');
      return out.map((o) => `${li.dataset.id} ${o}`);
    }));
    assert.deepEqual(bad, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
    await context.close();
  });
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`at ${width} px a finished row with two short names and a tag shows the tag`, async () => {
    const { context, page } = await open({ viewport: { width, height } });
    const seen = await row(page, 'done').evaluate((li) => {
      const meta = li.querySelector('.row-meta').getBoundingClientRect();
      const tag = li.querySelector('.tag').getBoundingClientRect();
      return tag.top < meta.top + 10 && tag.right <= meta.right + 0.5 && tag.width > 0;
    });
    assert.equal(seen, true);
    await context.close();
  });
}

test('mouse: the marker becomes a checkbox, the actions take their own space, the trash is red only under the pointer', async () => {
  const { context, page, calls } = await open({ viewport: { width: 1440, height: 900 } });
  const li = row(page, 'done');
  const trash = li.getByRole('button', { name: 'Delete Weekly sync' });
  assert.equal(await opacity(li.locator('.actions')), '0');
  assert.equal(await opacity(li.locator('.marker')), '1');
  await li.locator('a.row').hover();
  await sleep(400);
  assert.equal(await opacity(li.locator('.actions')), '1');
  assert.equal(await opacity(li.locator('.marker')), '0');
  assert.equal(await opacity(li.locator('.pick .box')), '1');
  const [link, tick] = await Promise.all([li.locator('a.row').boundingBox(), li.locator('.tick').boundingBox()]);
  assert.ok(link.x + link.width <= tick.x + 0.5, 'the actions cover no text');
  const color = () => trash.evaluate((e) => getComputedStyle(e).color);
  const grey = await color();
  await trash.hover();
  await sleep(100);
  assert.notEqual(await color(), grey);
  await li.getByRole('button', { name: 'Select Weekly sync' }).click();
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  assert.equal(await opacity(row(page, 'who').locator('.pick .box')), '1', 'while you select, each row has its checkbox');
  await page.locator('#bulkDone').click();
  await li.locator('a.row').hover();
  await li.getByRole('button', { name: 'Mark Weekly sync as processed' }).click();
  await page.getByText('Weekly sync is processed.').waitFor();
  await row(page, 'who').locator('a.row').hover();
  await row(page, 'who').getByRole('button', { name: 'Delete Intake with Hendriks' }).click();
  await page.getByText('Delete for good?').waitFor();
  await sleep(450);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Deleted "Intake with Hendriks".').waitFor();
  assert.deepEqual(calls, [['PATCH', 'done'], ['DELETE', 'who']]);
  await context.close();
});

test('touch: tap the marker to select, swipe to reach Mark processed and Delete', async () => {
  const { context, page, calls } = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await row(page, 'done').getByRole('button', { name: 'Select Weekly sync' }).tap();
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await page.locator('#bulkDone').tap();
  const swipe = (id) => row(page, id).locator('.track').evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  await swipe('done');
  await sleep(300);
  await row(page, 'done').getByRole('button', { name: 'Mark Weekly sync as processed' }).tap();
  await page.getByText('Weekly sync is processed.').waitFor();
  await swipe('who');
  await sleep(300);
  await row(page, 'who').getByRole('button', { name: 'Delete Intake with Hendriks' }).tap();
  await sleep(450);
  await page.getByRole('button', { name: 'Delete', exact: true }).tap();
  await page.getByText('Deleted "Intake with Hendriks".').waitFor();
  assert.deepEqual(calls, [['PATCH', 'done'], ['DELETE', 'who']]);
  await context.close();
});

test('keyboard: the list is one Tab stop with arrows; select, mark processed and delete; the skip link', async () => {
  const { context, page, calls } = await open({ viewport: { width: 1440, height: 900 } }, rows(), '?open=none');
  assert.equal(await page.locator('#skip').isHidden(), true, 'nothing is open yet');
  assert.equal(await page.locator('#recordings [tabindex="0"]').count(), 3, 'marker, link and trash of the first row');
  await row(page, 'ask').locator('a.row').focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
  assert.deepEqual(await focused(page), ['done', 'row']);
  await page.keyboard.press('Shift+Tab');
  assert.deepEqual(await focused(page), ['done', 'pick']);
  await sleep(400);
  assert.equal(await opacity(row(page, 'done').locator('.marker')), '0');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await page.keyboard.press('Space');
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.deepEqual(await focused(page), ['done', 'tick']);
  await sleep(400);
  assert.equal(await opacity(row(page, 'done').locator('.actions')), '1');
  await page.keyboard.press('Tab');
  assert.deepEqual(await focused(page), ['done', 'del']);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => !!document.activeElement.closest('#recordings')), false, 'one stop: Tab leaves the list');
  await row(page, 'done').locator('.tick').focus();
  await page.keyboard.press('Enter');
  await page.getByText('Weekly sync is processed.').waitFor();
  assert.deepEqual(await focused(page), ['fail', 'pick'], 'the row that left gives the focus to the next one');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.deepEqual(await focused(page), ['fail', 'del']);
  await page.keyboard.press('Enter');
  await page.getByText('Delete for good?').waitFor();
  await sleep(450);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.getByText('Deleted "Voice note on the train".').waitFor();
  assert.deepEqual(calls, [['PATCH', 'done'], ['DELETE', 'fail']]);

  await row(page, 'ask').locator('a.row').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Release planning Q1');
  await page.locator('#skip').focus();
  assert.ok((await page.locator('#skip').boundingBox()).height >= 44, 'in sight with focus');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'paneTitle');
  await context.close();
});

test('keyboard: the arrows go into and past a row that asks to delete, in both directions', async () => {
  const { context, page } = await open({ viewport: { width: 1440, height: 900 } });
  await row(page, 'who').locator('.del').focus();
  await page.keyboard.press('Enter');
  await page.getByText('Delete for good?').waitFor();
  const at = () => page.evaluate(() => [document.activeElement.closest('li')?.dataset.id, document.activeElement.textContent]);
  const press = async (key) => { await page.keyboard.press(key); return at(); };
  assert.equal((await press('ArrowDown'))[0], 'type');
  assert.deepEqual(await press('ArrowUp'), ['who', 'Keep'], 'from below');
  assert.equal((await press('ArrowUp'))[0], 'ask');
  assert.deepEqual(await press('ArrowDown'), ['who', 'Keep'], 'from above');
  assert.equal((await press('ArrowDown'))[0], 'type');
  await context.close();
});

for (const [width, height] of [[1440, 600], [390, 600]]) {
  test(`at ${width} px ArrowUp in a scrolled list keeps the focused control clear of the sticky heads`, async () => {
    const many = Array.from({ length: 30 }, (_, i) => rec(`m${i}`, `Meeting ${i}`, 'Done', '14', { uploadedAt: `2026-12-14T10:${String(59 - i).padStart(2, '0')}:00Z` }));
    const { context, page } = await open({ viewport: { width, height } }, many);
    for (const control of ['.pick', 'a.row', '.tick', '.del']) {
      await row(page, 'm15').locator(control).evaluate((e) => e.focus({ preventScroll: true }));
      await row(page, 'm14').evaluate((e) => e.scrollIntoView({ block: 'start' })); // under the heads
      await page.keyboard.press('ArrowUp');
      await sleep(400); // the actions slide in
      const seen = await page.evaluate(() => {
        const e = document.activeElement;
        const box = e.getBoundingClientRect();
        const head = document.querySelector('.day-head').getBoundingClientRect();
        return [e.closest('li').dataset.id, box.top >= head.bottom - 0.5];
      });
      assert.deepEqual(seen, ['m14', true], control);
    }
    await context.close();
  });
}

test('Keep after a click that gave the trash no focus leaves the row as the one Tab stop', async () => {
  const { context, page } = await open({ viewport: { width: 1440, height: 900 } });
  await row(page, 'who').locator('.del').evaluate((e) => e.click()); // Safari does not focus a clicked button
  await row(page, 'who').getByRole('button', { name: 'Keep' }).click();
  const stops = await page.locator('#recordings [tabindex="0"]').evaluateAll((all) => all.map((e) => e.closest('li').dataset.id));
  assert.deepEqual(stops, ['who', 'who', 'who']); // marker, link and trash
  await context.close();
});

test('a live failure names the problem', async () => {
  const data = rows();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  let live;
  await page.clock.install({ time: NOW });
  await page.routeWebSocket('**/api/live', (ws) => { live = ws; });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: data }));
  await page.route(/\/api\/recordings\/work$/, (route) => route.fulfill({ json: { ...data[4], state: 'Failed', failureReason: 'speech-empty' } }));
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  for (let i = 0; i < 100 && !live; i++) await sleep(100);
  await sleep(700); // the list reloads once when the socket opens
  live.send(JSON.stringify({ type: 'state', id: 'work', state: 'Failed', step: 1 }));
  await row(page, 'work').getByText('No speech found').waitFor();
  await context.close();
});

for (const colorScheme of ['light', 'dark']) {
  test(`axe finds nothing in the list, ${colorScheme}`, async () => {
    const { context, page } = await open({ viewport: { width: 1440, height: 900 }, colorScheme });
    const check = async () => assert.deepEqual((await new AxeBuilder({ page }).include('.home-list').analyze()).violations.map((v) => `${v.id} ${v.nodes[0].html}`), []);
    await check();
    await row(page, 'done').locator('a.row').hover();
    await sleep(400);
    await check();
    await context.close();
  });
}

test('proof shots', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page } = await open({ viewport: { width, height }, colorScheme });
      await page.waitForTimeout(2500); // her flight to the strip ends
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/list-${width}-${colorScheme}.png` });
      await row(page, 'done').locator('a.row').hover();
      await row(page, 'done').locator('.del').hover();
      await sleep(400);
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/hover-${width}-${colorScheme}.png` });
      await context.close();
    }
  }
});
