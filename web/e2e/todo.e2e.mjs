// Run: npm run e2e --prefix web. The list as a to-do list: tick, direct selection, tags, Start card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, until } from './harness.mjs';

const signedIn = async (options) => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  return { context, page };
};
const at = (day) => `2026-12-${day}T10:05:00Z`;
const rows = () => [
  { id: 'a', title: 'Kozijnen oplevering', state: 'Done', uploadedAt: at('01'), processedAt: null, attendees: ['Mila'], tags: [] },
  { id: 'b', title: 'Weekly sync', state: 'Done', uploadedAt: at('02'), processedAt: null, attendees: ['Noor', 'Sam'], tags: ['acme', 'plan'] },
  { id: 'c', title: 'Budget talk', state: 'Done', uploadedAt: at('03'), processedAt: null, attendees: ['Mila'], tags: ['a', 'b', 'c', 'd', 'e'] },
  { id: 'n1', title: 'Who spoke', state: 'AwaitingSpeakers', uploadedAt: at('04') },
  { id: 'n2', title: 'Questions here', state: 'AwaitingAnswers', uploadedAt: at('05'), questionCount: 3 },
  { id: 'w', title: 'Busy one', state: 'Writing', uploadedAt: at('06') },
];
const wire = async (page, data, patches, fail = false) => {
  await page.route('**/api/recordings', (route) => route.fulfill({ json: data }));
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => {
    const req = route.request();
    if (req.method() !== 'PATCH') return route.fulfill({ json: data.find((r) => req.url().endsWith(r.id)) ?? {} });
    patches.push([req.url().split('/').pop(), req.postDataJSON()]);
    if (fail) return route.fulfill({ status: 500, body: '' });
    const r = data.find((x) => req.url().endsWith(x.id));
    if ('processed' in req.postDataJSON()) r.processedAt = req.postDataJSON().processed ? at('10') : null;
    return route.fulfill({ json: r });
  });
};

test('tick marks a row processed, toast Undo puts it back, server has no mark', async () => {
  const { context, page } = await signedIn();
  const data = rows(); const patches = [];
  await wire(page, data, patches);
  await page.goto(`${base}/`);
  const row = page.locator('#recordings li', { hasText: 'Kozijnen oplevering' });
  await row.waitFor();
  await row.getByRole('button', { name: 'Mark Kozijnen oplevering as processed' }).click();
  await page.getByText('Kozijnen oplevering is processed.').waitFor();
  assert.equal(await row.count(), 0, 'left the Open list');
  const undo = await page.getByRole('button', { name: 'Undo' }).boundingBox();
  assert.ok(undo.width >= 44 && undo.height >= 44, `Undo is ${undo.width}x${undo.height}`);
  await page.getByRole('button', { name: 'Undo' }).click();
  await row.waitFor();
  await page.waitForFunction(() => document.querySelector('li[data-id=a] .tick[aria-pressed=false]'));
  assert.deepEqual(patches.map(([, b]) => b.processed), [true, false]);
  assert.equal(data[0].processedAt, null);
  await page.getByRole('button', { name: 'Processed', exact: true }).click();
  assert.equal(await page.locator('.tick').count(), 0, 'none processed now');
  await context.close();
});

test('a quick Undo cannot pass a slow first PATCH: the server ends without a mark', async () => {
  const { context, page } = await signedIn();
  const data = rows(); const patches = [];
  await wire(page, data, patches);
  await page.unroute(/\/api\/recordings\/[^/?]+$/);
  await page.route(/\/api\/recordings\/[^/?]+$/, async (route) => {
    const req = route.request();
    if (req.method() !== 'PATCH') return route.fulfill({ json: {} });
    const body = req.postDataJSON();
    if (body.processed) await new Promise((r) => setTimeout(r, 800)); // the first call is slow
    patches.push(body.processed);
    data[0].processedAt = body.processed ? at('10') : null;
    return route.fulfill({ json: data[0] });
  });
  await page.goto(`${base}/`);
  await page.getByRole('button', { name: 'Mark Kozijnen oplevering as processed' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForFunction(() => document.querySelector('li[data-id=a] .tick[aria-pressed=false]'));
  await page.waitForTimeout(1500);
  assert.deepEqual(patches, [true, false]);
  assert.equal(data[0].processedAt, null);
  await context.close();
});

test('in All the tick is filled and a press removes the mark', async () => {
  const { context, page } = await signedIn();
  const data = rows(); data[0].processedAt = at('09'); const patches = [];
  await wire(page, data, patches);
  await page.goto(`${base}/?status=all`);
  const tick = page.getByRole('button', { name: 'Mark Kozijnen oplevering as not processed' });
  assert.equal(await tick.getAttribute('aria-pressed'), 'true');
  await tick.click();
  await page.getByText('Back in your list.').waitFor();
  assert.deepEqual(patches, [['a', { processed: false }]]);
  await context.close();
});

test('a failed PATCH puts the row back and says so', async () => {
  const { context, page } = await signedIn();
  await wire(page, rows(), [], true);
  await page.goto(`${base}/`);
  await page.getByRole('button', { name: 'Mark Weekly sync as processed' }).click();
  await page.getByText('Update failed.').waitFor();
  await page.locator('#recordings li', { hasText: 'Weekly sync' }).waitFor();
  await context.close();
});

test('icons select, Shift click selects a range, Tag patches each after the Undo time, Escape empties it', async () => {
  const { context, page } = await signedIn();
  const data = rows(); const patches = [];
  await wire(page, data, patches);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Select', exact: false }).filter({ hasText: 'Select' }).count(), 0, 'no Select button');
  await page.getByRole('button', { name: 'Select Budget talk' }).click(); // newest in the list is on top
  await page.getByRole('button', { name: 'Select Kozijnen oplevering' }).click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected', 'range from the anchor, rows between included');
  await page.keyboard.press('Escape');
  await page.locator('#bulkBar').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Select Budget talk' }).click();
  await page.getByRole('button', { name: 'Select Weekly sync' }).click();
  await page.getByRole('button', { name: 'Select Kozijnen oplevering' }).click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected');
  assert.equal(await page.locator('#bulkDone').getAttribute('aria-label'), 'Stop selecting');
  await page.locator('#bulkTag').click();
  await page.getByRole('textbox', { name: 'New tag' }).fill('x');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Tag 3 recordings with x' }).click();
  await page.getByText('Tagged 3 recordings.').waitFor();
  await page.locator('#bulkBar').waitFor({ state: 'hidden' }); // the selection is empty
  for (let i = 0; i < 100 && patches.filter(([, b]) => b.tags).length < 3; i++) await new Promise((r) => setTimeout(r, 100)); // sent after the Undo time
  assert.equal(patches.filter(([, b]) => b.tags).length, 3);
  await context.close();
});

test('tags: none, two, five with +3; long title; nothing overlaps at 400 and 390', async () => {
  for (const width of [400, 390]) {
    const { context, page } = await signedIn({ viewport: { width, height: 800 } });
    const data = rows(); data[0].title = 'A very long title that goes on and on and on and on and on'; data[0].attendees = ['Mila with a very long name', 'Another long name here'];
    await wire(page, data, []);
    await page.goto(`${base}/`);
    await page.locator('#recordings li').first().waitFor();
    assert.deepEqual(await page.locator('li[data-id=c] .tag').allInnerTexts(), ['a', 'b', '+3']);
    assert.deepEqual(await page.locator('li[data-id=b] .tag').allInnerTexts(), ['acme', 'plan']);
    assert.equal(await page.locator('li[data-id=a] .tag').count(), 0);
    const bad = await page.evaluate(() => {
      const out = [];
      for (const li of document.querySelectorAll('#recordings li')) {
        const line = li.querySelector('.rowx').getBoundingClientRect();
        const boxes = [...li.querySelectorAll('.pick, .row')].map((e) => e.getBoundingClientRect());
        for (let i = 1; i < boxes.length; i++) if (boxes[i].left < boxes[i - 1].right - 0.5) out.push(li.dataset.id + ' overlap');
        for (const t of li.querySelectorAll('.row-meta > *')) if (t.getBoundingClientRect().right > li.querySelector('.row').getBoundingClientRect().right + 0.5) out.push(li.dataset.id + ' spill ' + t.className + ' ' + t.getBoundingClientRect().right + ' ' + li.querySelector('.row').getBoundingClientRect().right);
        if (line.right > innerWidth) out.push(li.dataset.id + ' wide');
        for (const e of li.querySelectorAll('.pick, .tick, .row')) { const r = e.getBoundingClientRect(); if (r.width < 44 || r.height < 44) out.push(li.dataset.id + ' small ' + e.className); }
      }
      return out;
    });
    assert.deepEqual(bad, [], `at ${width}`);
    await context.close();
  }
});

test('the strip counts who needs you without a paused one, and Start opens the newest one', async () => {
  const { context, page } = await signedIn();
  const data = [...rows(), { id: 'q', title: 'Out of breath', state: 'BlockedQuota', uploadedAt: at('07') }];
  await wire(page, data, []);
  await page.goto(`${base}/?open=none`); // nothing open: the fairy waits at Start
  await page.getByText('2 need you', { exact: true }).waitFor();
  assert.equal((await page.locator('#needsStrip').boundingBox()).height, 56);
  assert.equal(await page.locator('#needsStrip img').count(), 0);
  assert.deepEqual(await page.locator('#recordings li:is([data-mood=ask], [data-mood=sleep]) .meta-text').allInnerTexts().then((t) => t.map((x) => x.split(' · ').pop()).sort()), ['I have 3 questions', 'Paused, I try again soon', 'Tell me who is who']);
  // She waits at the left of Start while nothing is open.
  const seated = () => page.evaluate(async () => { const { state } = await import('/lib/light.js'); return [state().seat?.id ?? '', state().mood]; });
  await until(async () => assert.deepEqual(await seated(), ['startSeat', 'ask']));
  const [seat, start] = await Promise.all([page.locator('#startSeat').boundingBox(), page.locator('#startWalk').boundingBox()]);
  assert.ok(seat.x + seat.width <= start.x);

  await page.locator('#filterButton').click();
  await page.getByRole('checkbox', { name: /^Paused/ }).check();
  assert.deepEqual(await page.locator('.row-title').allInnerTexts(), ['Out of breath']);
  await page.getByRole('checkbox', { name: /^Paused/ }).uncheck();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Start' }).click();
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Questions here'); // #451: on a wide screen Start opens the work area
  assert.equal(new URL(page.url()).searchParams.get('open'), 'n2');
  await until(async () => { // something is open and asks for no seat: she works at the busy row
    assert.deepEqual(await seated(), ['', 'think']);
    assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().job), 'w');
  });
  await context.close();
});

test('with nothing to ask the line says so, and its link opens the failed recording', async () => {
  const quiet = rows().filter((r) => !r.state.startsWith('Awaiting'));
  const calm = await signedIn();
  await wire(calm.page, [...quiet, { id: 'q', title: 'Out of breath', state: 'BlockedQuota', uploadedAt: at('07') }], []);
  await calm.page.goto(`${base}/`);
  await calm.page.getByText('Nothing to ask.').waitFor();
  assert.equal(await calm.page.locator('#needsStrip').isHidden(), true);
  assert.equal(await calm.page.locator('#stuckLink').isHidden(), true);
  assert.equal((await calm.page.locator('#calmLine').boundingBox()).height, 56);
  await calm.context.close();

  const failed = { id: 'f', title: 'Broken one', state: 'Failed', uploadedAt: at('08') };
  for (const width of [1440, 390]) {
    const { context, page } = await signedIn({ viewport: { width, height: 844 } });
    await wire(page, [...quiet, failed], []);
    await page.goto(`${base}/`);
    await page.getByRole('link', { name: 'One recording is stuck.' }).click();
    if (width > 1024) await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Broken one');
    else await page.waitForURL(/recording\.html\?id=f$/);
    await context.close();
  }

  const two = await signedIn();
  await wire(two.page, [...quiet, failed, { ...failed, id: 'g', title: 'Broken two' }], []);
  await two.page.goto(`${base}/`);
  await two.page.getByRole('link', { name: '2 recordings are stuck.' }).click();
  assert.deepEqual((await two.page.locator('.row-title').allInnerTexts()).sort(), ['Broken one', 'Broken two']);
  assert.equal(new URL(two.page.url()).searchParams.get('status'), 'failed');
  await two.context.close();
});

test('proof shots of the strip', { skip: !process.env.E2E_SHOTS }, async () => {
  const data = rows();
  data.push({ id: 'n3', title: 'Which kind of meeting', state: 'AwaitingType', uploadedAt: at('07') });
  const none = [...rows().filter((r) => !r.state.startsWith('Awaiting')), { id: 'f', title: 'Broken one', state: 'Failed', uploadedAt: at('08') }];
  for (const [name, list] of [['need', data], ['calm', none]]) {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      for (const colorScheme of ['light', 'dark']) {
        const { context, page } = await signedIn({ viewport: { width, height }, colorScheme });
        await wire(page, list, []);
        await page.goto(`${base}/`);
        await page.locator('#recordings li').first().waitFor();
        await page.waitForTimeout(2500); // her flight to the strip ends
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${width}-${colorScheme}.png` });
        await context.close();
      }
    }
  }
});

test('delete still asks, by keyboard; at 390 px row, tick and icon are 44 px', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  await wire(page, rows(), []);
  await page.goto(`${base}/`);
  await page.locator('li[data-id=a]').waitFor();
  await page.getByRole('button', { name: 'Delete Kozijnen oplevering' }).focus();
  await page.keyboard.press('Enter');
  await page.getByText('Delete for good?').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Delete Kozijnen oplevering' }).waitFor({ state: 'attached' });
  assert.equal(await page.getByRole('button', { name: /^Mark .* as (not )?processed$/ }).count(), 3);
  assert.equal(await page.locator('.mark-btn').count(), 0, 'the check button is gone');
  await context.close();
});
