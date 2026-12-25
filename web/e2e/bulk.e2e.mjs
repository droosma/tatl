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

test('Processed with none to mark: the action is off and says why', async () => {
  const { context, page, calls } = await open({ width: 1024, height: 800 });
  await select(page, 'Working one');
  assert.equal(await page.locator('#bulkProcessed').isDisabled(), true);
  assert.equal(await page.locator('#bulkProcessed').getAttribute('title'), 'None of these is finished and still to be processed');
  await select(page, 'Alpha');
  assert.equal(await page.locator('#bulkProcessed').isEnabled(), true);
  assert.equal(await page.locator('#bulkProcessed').getAttribute('title'), '');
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

for (const [w, h, scheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [390, 844, 'light'], [390, 844, 'dark'], [360, 700, 'light']]) {
  test(`at ${w} px ${scheme}: three selected, the head, the bar with its numbers, a part with the rows in sight, close`, async () => {
    const data = [...rows(), ...Array.from({ length: 8 }, (_, i) => rec(`x${i}`, `Older ${i}`, `0${i + 1}`, { uploadedAt: `2026-11-0${i + 1}T10:05:00Z` }))];
    const { context, page } = await open({ width: w, height: h }, data, {}, scheme);
    const pills = page.locator('#pills');
    await select(page, 'Alpha', 'Beta', 'Working one');
    assert.equal(await page.locator('.list-head #bulkCount').innerText(), '3 selected');
    assert.equal(await page.locator('.list-head #bulkAll').innerText(), 'Select all 12');
    assert.equal(await pills.isVisible(), false, 'the head of the list is the selection');
    const acts = page.locator('.bulk-acts button');
    assert.deepEqual(await acts.locator('.l').allInnerTexts(), ['People', 'Tag', 'Processed', 'Join', 'Download', 'Delete']);
    const tops = await acts.evaluateAll((bs) => [...new Set(bs.map((b) => Math.round(b.getBoundingClientRect().top)))]);
    assert.equal(tops.length, 1, 'one bar');
    assert.ok(await acts.locator('.l').evaluateAll((ls) => ls.every((l) => l.getClientRects()[0].height < 20 && l.offsetWidth <= l.parentElement.clientWidth)), 'each word is one line inside its action');
    assert.ok(await page.locator('.bulk-acts').evaluate((e) => e.scrollWidth <= e.clientWidth), 'the bar fits');
    assert.deepEqual(await page.locator('.bulk-acts .of:visible').allInnerTexts(), ['2', '2'], 'Processed and Download work for 2 of the 3');
    await page.getByRole('button', { name: 'Processed, 2 of 3' }).waitFor();
    await page.getByRole('button', { name: 'Download, 2 of 3' }).waitFor();
    await sleep(300);
    const barBottom = await page.locator('.bulk-acts').evaluate((e) => e.getBoundingClientRect().bottom);
    assert.ok(h - barBottom <= 24, `the bar is at the bottom, ${h - barBottom} px above it`);
    await shot(page, `selected-${w}-${scheme}`);
    await page.locator('#bulkPeople').click();
    await page.locator('#bulkPart').waitFor();
    const box = await page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { part: r('#bulkPart'), bar: r('.bulk-acts'), head: r('.list-head'), rows: [...document.querySelectorAll('li.picked')].map((li) => li.getBoundingClientRect()) };
    });
    assert.ok(box.part.bottom <= box.bar.top, 'the part is above the bar');
    assert.ok(box.part.height <= h * 0.6 + 1, `the part is ${box.part.height} px`);
    assert.equal(box.rows.length, 3);
    for (const row of box.rows) assert.ok(row.top >= box.head.bottom - 1 && row.bottom <= box.part.top + 1, `a selected row at ${row.top} to ${row.bottom}, free from ${box.head.bottom} to ${box.part.top}`);
    await shot(page, `people-${w}-${scheme}`);
    await page.getByRole('button', { name: 'Stop selecting' }).click();
    assert.equal(await page.locator('#bulkBar').isHidden(), true);
    assert.equal(await page.locator('#bulkHead').isHidden(), true);
    assert.equal(await pills.isVisible(), true);
    await context.close();
  });
}

test('the open row has only the line; a selected row has the tint', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Beta/ }).click();
  await page.locator('#paneBody h3').waitFor();
  await select(page, 'Alpha');
  await page.mouse.move(1000, 800);
  const look = (id) => page.locator(`li[data-id=${id}] .rowx`).evaluate((e) => ({ fill: getComputedStyle(e).backgroundColor, line: getComputedStyle(e, '::before').width }));
  const clear = 'rgba(0, 0, 0, 0)';
  assert.deepEqual(await look('b'), { fill: clear, line: '3px' });
  const picked = await look('a');
  assert.notEqual(picked.fill, clear);
  assert.notEqual(picked.line, '3px');
  await context.close();
});

test('keyboard: Enter on People goes into the part, Escape goes back, the close button ends the selection', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.locator('li[data-id=b] .pick').focus();
  await page.keyboard.press('Space');
  await page.locator('#bulkPeople').focus();
  await page.keyboard.press('Enter');
  await page.locator('#bulkPart :focus').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'bulkPeople');
  await page.getByRole('button', { name: 'Stop selecting' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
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
  assert.match(await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).innerText(), /^Peter 2\s*×$/);
  await shot(page, 'selection-comma-1440');
  await page.getByRole('button', { name: 'Take Peter off 2 recordings' }).click();
  await page.locator('#status').getByRole('button', { name: 'Undo' }).click();
  await sleep(1000);
  assert.equal(calls.length, 0, 'Undo: nothing is sent');
  await page.locator('#bulkPeople').click(); // Undo keeps the two rows selected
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

const many = () => Array.from({ length: 14 }, (_, i) => rec(`r${i}`, `Row ${i}`, String(i + 1).padStart(2, '0')));
const pick = (page, n) => page.locator('#recordings li').nth(n).locator('.pick').click();
// Where the selected rows are, against the head of the list and the panel.
const sight = (page) => page.evaluate(() => {
  const r = (e) => e.getBoundingClientRect();
  return {
    head: r(document.querySelector('.list-head')).bottom,
    panel: r(document.getElementById('bulkBar')).top,
    rows: [...document.querySelectorAll('li.picked')].map((li) => ({ top: r(li).top, bottom: r(li).bottom })),
    scroll: [scrollY, document.querySelector('.home-list').scrollTop],
  };
});

for (const [w, h] of [[1440, 900], [390, 844]]) {
  test(`at ${w} px a preview line that comes late leaves the selected rows in sight`, async () => {
    const { context, page } = await open({ width: w, height: h }, many());
    let answer;
    const held = new Promise((resolve) => { answer = resolve; });
    await page.route('**/api/recordings/speakers-unknown', async (route) => { await held; await route.fulfill({ json: { count: 1 } }); });
    await pick(page, 6);
    await pick(page, 7);
    await page.locator('#bulkPeople').click();
    await page.locator('#bulkPart').waitFor();
    const before = await sight(page);
    assert.ok(Math.abs(before.rows[1].bottom - before.panel) <= 20, `the last selected row is just above the part: ${before.rows[1].bottom} and ${before.panel}`);
    answer();
    await page.locator('#bulkPart .bulk-ask').waitFor();
    await sleep(300);
    const after = await sight(page);
    assert.ok(after.panel < before.panel, 'the part grew');
    for (const row of after.rows) assert.ok(row.top >= after.head - 1 && row.bottom <= after.panel + 1, `a selected row at ${row.top} to ${row.bottom}, free from ${after.head} to ${after.panel}`);
    await context.close();
  });
}

test('Delete open: one more selected row does not move the list back to the first one', async () => {
  const { context, page } = await open({ width: 1440, height: 900 }, many());
  await pick(page, 0);
  await page.locator('#bulkDelete').click();
  await page.getByText('Delete this recording?').waitFor();
  await page.evaluate(() => { document.querySelector('.home-list').scrollTop = 250; });
  await sleep(300);
  const before = await sight(page);
  assert.ok(before.rows[0].top < before.head, 'the first selected row is above the head');
  await pick(page, 5);
  await page.getByText('Delete these 2 recordings?').waitFor();
  await sleep(300);
  const after = await sight(page);
  assert.deepEqual(after.scroll, before.scroll);
  assert.ok(after.rows[1].top >= after.head - 1 && after.rows[1].bottom <= after.panel + 1, 'the row just selected is in sight');
  await context.close();
});

for (const [name, hold] of [
  ['the pointer', (page) => page.locator('#status').hover()],
  ['the focus', (page) => page.locator('#status').getByRole('button', { name: 'Undo' }).focus()],
]) {
  test(`a waiting change that loses its toast while it has ${name} is still sent`, async () => {
    const { context, page, calls } = await open({ width: 1440, height: 900 });
    let fail;
    const failed = new Promise((resolve) => { fail = resolve; });
    await page.route('**/api/recordings/a', async (route) => {
      if (route.request().method() !== 'PATCH' || !('processed' in route.request().postDataJSON())) return route.fallback();
      await failed; // the answer comes when another toast shows
      return route.fulfill({ status: 500 });
    });
    await page.clock.install();
    await page.getByRole('button', { name: 'Mark Alpha as processed' }).click();
    await select(page, 'Beta', 'Gamma');
    await page.locator('#bulkTag').click();
    await page.getByRole('button', { name: 'plan' }).click();
    await page.getByRole('button', { name: 'Tag 2 recordings with plan' }).click();
    await hold(page);
    await page.clock.fastForward(10000);
    assert.equal(calls.length, 0, 'the toast is held: nothing is sent');
    fail();
    await page.locator('#status', { hasText: 'Update failed.' }).waitFor();
    await page.clock.fastForward(10000);
    await until(() => patches(calls).length === 2);
    await context.close();
  });
}
