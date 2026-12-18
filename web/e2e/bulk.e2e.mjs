// Run: npm run e2e --prefix web. The selection panel: people, tag, processed and delete for many recordings (#460).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const signedIn = async (options) => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  return { context, page };
};
const at = (day) => `2026-12-${day}T10:05:00Z`;
const rec = (id, title, day, extra = {}) => ({ id, title, state: 'Done', uploadedAt: at(day), processedAt: null, attendees: [], tags: [], artifacts: { raw: true, corrected: true, output: true }, ...extra });
const rows = () => [
  rec('a', 'Alpha', '01', { attendees: ['Mila'], tags: ['finance'] }),
  rec('b', 'Beta', '02', { attendees: ['Sam'] }),
  rec('c', 'Gamma', '03'),
  rec('w', 'Working one', '04', { state: 'Writing' }),
];
// A small fake server. calls holds every PATCH and DELETE: [method, id, body].
const wire = async (page, data, { failDelete = [] } = {}) => {
  const calls = [];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: data.filter((r) => !r.gone) }));
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => {
    const req = route.request();
    const id = req.url().split('/').pop();
    const r = data.find((x) => x.id === id);
    if (req.method() === 'POST') return route.fulfill({ json: { count: 0 } }); // speakers-unknown
    if (req.method() === 'GET') return route.fulfill({ json: r ?? {} });
    if (req.method() === 'DELETE') {
      calls.push(['DELETE', id]);
      if (failDelete.includes(id)) return route.fulfill({ status: 500, body: '' });
      r.gone = true;
      return route.fulfill({ status: 204, body: '' });
    }
    const body = req.postDataJSON();
    calls.push(['PATCH', id, body]);
    if ('processed' in body) r.processedAt = body.processed ? at('10') : null;
    Object.assign(r, { ...body, processed: undefined });
    return route.fulfill({ json: r });
  });
  await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [{ value: 'finance', count: 4 }, { value: 'plan', count: 1 }] } }));
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [{ value: 'Mara', count: 5 }, { value: 'Bram', count: 2 }] } }));
  await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: '<h3>Notes</h3>', contentType: 'text/html' }));
  return calls;
};
const open = async (viewport, data = rows(), options, scheme = 'light') => {
  const { context, page } = await signedIn({ viewport, colorScheme: scheme });
  const calls = await wire(page, data, options);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  return { context, page, calls, data };
};
const select = async (page, ...titles) => { for (const t of titles) await page.getByRole('button', { name: `Select ${t}` }).click(); };
const until = async (fn) => { for (let i = 0; i < 120 && !fn(); i++) await sleep(100); assert.ok(fn(), 'the request did not come in time'); };
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const patches = (calls) => calls.filter((c) => c[0] === 'PATCH');
const deletes = (calls) => calls.filter((c) => c[0] === 'DELETE');

test('People: two names, Add; nothing goes out before the time, then three PATCH calls add to the old names', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  await select(page, 'Alpha', 'Beta', 'Gamma');
  await page.locator('#bulkPeople').click();
  assert.equal(await page.locator('#bulkPeople').getAttribute('aria-expanded'), 'true');
  await page.getByText('Who was there? I add them to every selected recording.').waitFor();
  await page.getByRole('button', { name: 'Mara' }).click();
  await page.getByRole('button', { name: 'Add Mara to 3 recordings' }).waitFor();
  await page.getByRole('textbox', { name: 'Name' }).fill('Noor');
  await page.keyboard.press('Enter'); // a name that Tatl does not know yet is chosen at once
  await page.getByRole('button', { name: 'Add 2 people to 3 recordings' }).click();
  await page.locator('#status').getByText('2 people added to 3 recordings.').waitFor();
  assert.equal(await page.locator('#bulkBar').isHidden(), true, 'the selection is empty');
  assert.equal(await page.locator('li[data-id=b] .meta-text').innerText().then((t) => t.includes('Sam, Mara, Noor')), true, 'the list shows it at once');
  assert.equal(calls.length, 0, 'nothing is sent while Undo is possible');
  await until(() => patches(calls).length === 3);
  const byId = Object.fromEntries(patches(calls).map(([, id, body]) => [id, body]));
  assert.deepEqual(byId.a.attendees, ['Mila', 'Mara', 'Noor']);
  assert.deepEqual(byId.b.attendees, ['Sam', 'Mara', 'Noor']);
  assert.deepEqual(byId.c.attendees, ['Mara', 'Noor']);
  await context.close();
});

test('Undo: no request at all, the old names are back and the three rows are selected again', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  await select(page, 'Alpha', 'Beta', 'Gamma');
  await page.locator('#bulkPeople').click();
  await page.getByRole('button', { name: 'Bram' }).click();
  await page.getByRole('button', { name: 'Add Bram to 3 recordings' }).click();
  await page.locator('#status').getByRole('button', { name: 'Undo' }).click();
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected');
  assert.equal(await page.locator('li[data-id=b] .meta-text').innerText().then((t) => t.includes('Bram')), false);
  await sleep(6800);
  assert.equal(calls.length, 0);
  await context.close();
});

test('Tag: a typed tag is chosen, one in other letters is not made twice', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  await select(page, 'Beta', 'Gamma');
  await page.locator('#bulkTag').click();
  await page.getByText('Pick a tag, or make a new one.').waitFor();
  const field = page.getByRole('textbox', { name: 'New tag' });
  await field.fill('Finance');
  await field.press('Enter');
  assert.equal(await page.locator('.bulk-part .chip-btn', { hasText: /^finance$/i }).count(), 1, 'one chip');
  await field.fill('Q1 plan');
  await field.press('Enter');
  await page.getByRole('button', { name: 'Tag 2 recordings with 2 tags' }).waitFor();
  await page.locator('.bulk-part .chip-btn[aria-pressed=true]', { hasText: 'q1 plan' }).waitFor();
  await page.getByRole('button', { name: 'q1 plan' }).click(); // a second press chooses it away
  await page.getByRole('button', { name: 'Tag 2 recordings with finance' }).click();
  await page.locator('#status').getByText('Tagged 2 recordings.').waitFor();
  await until(() => patches(calls).length === 2);
  assert.deepEqual(patches(calls).map((c) => c[2]), [{ tags: ['finance'] }, { tags: ['finance'] }]);
  await context.close();
});

test('Delete: the question, the rows go, the open recording leaves the work area; DELETE after the time', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Beta/ }).click(); // opens in the work area
  await page.locator('#paneBody h3').waitFor();
  await select(page, 'Beta', 'Gamma');
  await page.locator('#bulkDelete').click();
  await page.getByText('Delete these 2 recordings?').waitFor();
  await page.getByText('The audio, the transcript and the write-up go too.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Keep them' }).isVisible(), true);
  await page.getByRole('button', { name: 'Delete 2' }).click();
  await page.locator('#status').getByText('2 recordings deleted.').waitFor();
  assert.equal(await page.locator('li[data-id=b], li[data-id=c]').count(), 0);
  assert.equal(await page.locator('#pane[data-open]').count(), 0, 'the work area is empty');
  assert.equal(calls.length, 0);
  await until(() => deletes(calls).length === 2);
  assert.deepEqual(deletes(calls).map((c) => c[1]).sort(), ['b', 'c']);
  await context.close();
});

test('Delete with Undo: no request, the rows are back', async () => {
  const { context, page, calls } = await open({ width: 390, height: 800 }, rows(), {}, 'dark');
  await select(page, 'Alpha');
  await page.locator('#bulkDelete').click();
  await page.getByText('Delete this recording?').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Delete it' }).isVisible(), true);
  await shot(page, 'bulk-delete-390-dark');
  await page.getByRole('button', { name: 'Keep it' }).click();
  assert.equal(await page.locator('#bulkPart').isHidden(), true);
  await page.locator('#bulkDelete').click();
  await page.getByRole('button', { name: 'Delete it' }).click();
  assert.equal(await page.locator('li[data-id=a]').count(), 0);
  await page.locator('#status').getByRole('button', { name: 'Undo' }).click();
  await page.locator('li[data-id=a]').waitFor();
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await sleep(6800);
  assert.equal(calls.length, 0);
  await context.close();
});

test('a reload during the wait does not bring a waiting delete back', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  await select(page, 'Gamma');
  await page.locator('#bulkDelete').click();
  await page.getByRole('button', { name: 'Delete it' }).click();
  await page.evaluate(() => dispatchEvent(new Event('tatl-uploaded'))); // reloads the list
  await sleep(500);
  assert.equal(await page.locator('li[data-id=c]').count(), 0);
  await until(() => deletes(calls).length === 1);
  await context.close();
});

test('leaving the page one second after Delete still sends the requests (keepalive)', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  // Playwright cannot see a request of a page that goes away, so the page notes what it sends.
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = (url, init) => { if (init?.method === 'DELETE') sessionStorage.setItem('sent', `${sessionStorage.getItem('sent') ?? ''}${url} ${init.keepalive};`); return send(url, init); };
  });
  await select(page, 'Beta', 'Gamma');
  await page.locator('#bulkDelete').click();
  await page.getByRole('button', { name: 'Delete 2' }).click();
  await sleep(1000);
  assert.equal(calls.length, 0);
  await page.goto(`${base}/settings.html`);
  const sent = (await page.evaluate(() => sessionStorage.getItem('sent'))).split(';').filter(Boolean).sort();
  assert.deepEqual(sent.map((x) => x.replace(/^.*\//, '')), ['b true', 'c true']);
  await context.close();
});

test('one of three deletes fails: that row returns, selected, and the toast says so', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 }, rows(), { failDelete: ['b'] });
  await select(page, 'Alpha', 'Beta', 'Gamma');
  await page.locator('#bulkDelete').click();
  await page.getByRole('button', { name: 'Delete 3' }).click();
  await page.locator('#status').getByText('1 of 3 recordings failed.').waitFor({ timeout: 10000 });
  assert.equal(deletes(calls).length, 3);
  await page.locator('li[data-id=b]').waitFor();
  assert.equal(await page.locator('li[data-id=b] .pick').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  assert.equal(await page.locator('li[data-id=a], li[data-id=c]').count(), 0);
  await context.close();
});

test('Processed: two finished and one working recording; the toast counts, Undo sends the opposite for those two', async () => {
  const { context, page, calls } = await open({ width: 1024, height: 800 });
  await select(page, 'Alpha', 'Beta', 'Working one');
  await page.locator('#bulkProcessed').click();
  await page.locator('#status').getByText('2 recordings processed.').waitFor();
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
  await until(() => patches(calls).length === 2);
  assert.deepEqual(patches(calls).map((c) => c[2]), [{ processed: true }, { processed: true }]);
  await page.locator('#status').getByRole('button', { name: 'Undo' }).click();
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected');
  await until(() => patches(calls).length === 4);
  assert.deepEqual(patches(calls).slice(2).map((c) => [c[1], c[2]]).sort(), [['a', { processed: false }], ['b', { processed: false }]]);
  await context.close();
});

test('Processed with none finished: the toast says so and the selection stays', async () => {
  const { context, page, calls } = await open({ width: 1024, height: 800 });
  await select(page, 'Working one');
  await page.locator('#bulkProcessed').click();
  await page.locator('#status').getByText('None of these are finished yet.').waitFor();
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  assert.equal(calls.length, 0);
  await context.close();
});

test('Select all takes only the shown rows and hides when all are selected', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.locator('#q').fill('a'); // Alpha, Beta, Gamma match; Working one does not... and a search narrows the rest
  await page.locator('#q').fill('Beta');
  await page.locator('#recordings li').first().waitFor();
  await select(page, 'Beta');
  assert.equal(await page.locator('#bulkAll').isHidden(), true, 'all shown rows are selected');
  await page.locator('#q').fill('');
  await page.locator('#recordings li').nth(3).waitFor();
  await select(page, 'Alpha');
  await page.locator('#q').fill('a');
  await page.locator('#bulkAll').waitFor();
  const shown = await page.locator('#recordings li').count();
  assert.equal(await page.locator('#bulkAll').innerText(), `Select all ${shown}`);
  await page.locator('#bulkAll').click();
  assert.equal(await page.locator('#bulkCount').innerText(), `${shown} selected`);
  assert.equal(await page.locator('#bulkAll').isHidden(), true);
  await context.close();
});

test('keyboard only: select, tag, Undo; the focus goes to Undo and then back to the panel', async () => {
  const { context, page, calls } = await open({ width: 1440, height: 900 });
  await page.locator('li[data-id=b] .pick').focus();
  await page.keyboard.press('Space');
  await page.locator('#bulkTag').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'plan' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Tag 1 recording with plan' }).focus();
  await page.keyboard.press('Enter');
  await page.locator('#status').getByRole('button', { name: 'Undo' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Undo');
  await sleep(6800); // the focus stops the clock
  assert.equal(calls.length, 0);
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'bulkPeople');
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await sleep(6800);
  assert.equal(calls.length, 0);
  await context.close();
});

for (const [w, h] of [[1440, 900], [1024, 768], [390, 760], [360, 700]]) {
  test(`at ${w} px the panel covers no row that cannot be scrolled into view`, async () => {
    const data = Array.from({ length: 14 }, (_, i) => rec(`r${i}`, `Row ${i}`, String(i + 1).padStart(2, '0')));
    const { context, page } = await open({ width: w, height: h }, data);
    await page.locator('#bulkBar').waitFor({ state: 'hidden' });
    await select(page, 'Row 0');
    await page.locator('#bulkAll').click();
    await page.locator('#bulkTag').click();
    await page.locator('#bulkPart').waitFor();
    if (w === 1440) await shot(page, 'bulk-tag-1440');
    await page.evaluate(() => { scrollTo(0, document.body.scrollHeight); const l = document.querySelector('.home-list'); l.scrollTop = l.scrollHeight; }); // wide screens: the list column scrolls, not the page
    const { rowBottom, panelTop, panelRight, panelWidth } = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('#recordings li')];
      const p = document.getElementById('bulkBar').getBoundingClientRect();
      return { rowBottom: rows.at(-1).getBoundingClientRect().bottom, panelTop: p.top, panelRight: p.right, panelWidth: innerWidth };
    });
    assert.ok(rowBottom <= panelTop + 1, 'the last row ends above the panel');
    assert.ok(panelRight <= panelWidth, 'the panel fits the width');
    const small = await page.locator('#bulkBar button').evaluateAll((bs) => bs.filter((b) => b.offsetParent && (b.getBoundingClientRect().height < 44 || b.getBoundingClientRect().width < 44)).map((b) => b.textContent));
    assert.deepEqual(small, [], 'touch targets of 44 px');
    await context.close();
  });
}

test('People: a comma makes a chip; Take Peter off sends a PATCH for the two that have him; Undo sends nothing', async () => {
  const data = [rec('a', 'Alpha', '01', { attendees: ['Peter', 'Mila'] }), rec('b', 'Beta', '02', { attendees: ['Peter'] }), rec('c', 'Gamma', '03', { attendees: ['Sam'] })];
  const { context, page, calls } = await open({ width: 1440, height: 900 }, data);
  await select(page, 'Alpha', 'Beta', 'Gamma');
  await page.locator('#bulkPeople').click();
  await page.getByRole('textbox', { name: 'Name' }).pressSequentially('Ines, Bram,');
  await page.getByRole('button', { name: 'Add 2 people to 3 recordings' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Name' }).inputValue(), '');
  await page.getByText('On the selected recordings').waitFor();
  await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).innerText(), 'Peter 2');
  await shot(page, 'selection-comma-1440');
  await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).click();
  await page.locator('#status').getByRole('button', { name: 'Undo' }).click();
  await sleep(1000);
  assert.equal(calls.length, 0, 'Undo: nothing is sent');
  await select(page, 'Alpha', 'Beta', 'Gamma');
  await page.locator('#bulkPeople').click();
  await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).click();
  await until(() => patches(calls).length === 2);
  const byId = Object.fromEntries(patches(calls).map(([, id, body]) => [id, body]));
  assert.deepEqual(byId.a.attendees, ['Mila']);
  assert.deepEqual(byId.b.attendees, []);
  assert.equal(byId.c, undefined);
  await context.close();
});

test('People: the comma chips and the "On the selected recordings" line fit at 390 px', async () => {
  const data = [rec('a', 'Alpha', '01', { attendees: ['Peter', 'Mila'] }), rec('b', 'Beta', '02', { attendees: ['Peter'] })];
  const { context, page } = await open({ width: 390, height: 800 }, data);
  await select(page, 'Alpha', 'Beta');
  await page.locator('#bulkPeople').click();
  await page.getByRole('textbox', { name: 'Name' }).pressSequentially('Ines, Bram,');
  await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
  await shot(page, 'selection-comma-390');
  await context.close();
});
