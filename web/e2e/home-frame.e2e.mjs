// Run: npm run e2e --prefix web. The home frame: search in the top bar, the four pills, the filter drawer, the layout at each width.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const at = (day) => `2026-12-${day}T10:05:00Z`;
const RECORDS = [
  { id: 'a', title: 'Roadmap review', state: 'Done', uploadedAt: at('05'), attendees: ['Mara Jansen', 'Bram'], tags: ['planning'] },
  { id: 'b', title: 'Supplier call', state: 'Failed', uploadedAt: at('04'), attendees: ['Tess'], tags: ['Packaging'] },
  { id: 'c', title: 'Needs a name', state: 'AwaitingSpeakers', uploadedAt: at('03'), attendees: ['Olaf'] },
  { id: 'd', title: 'Budget check-in', state: 'Done', processedAt: at('06'), uploadedAt: at('02'), attendees: ['Ines'], tags: ['planning'] },
];

const open = async (viewport, search = '', records = RECORDS, options = {}, empty = false) => {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: records }));
  // The work area mounts the recording view: it reads the one recording too.
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: { attendees: [], tags: [], locales: 'en-US', ...records.find((r) => route.request().url().endsWith('/' + r.id)), artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: '<h3>Decisions</h3><p>Go.</p>', contentType: 'text/html' }));
  await page.goto(`${base}/${search}`);
  if (!empty) await page.locator('#recordings li').first().waitFor();
  else await page.locator('#allTold').waitFor({ state: 'visible' });
  return { context, page };
};
// The filter part of the address: `open=` names the recording in the work area, which opens by itself on a wide screen.
const filtersOf = (page) => { const url = new URL(page.url()); url.searchParams.delete('open'); return url.search; };
const titles = (page) => page.locator('.row-title').allInnerTexts();
const pill = (page, name) => page.locator('#pills').getByRole('button', { name, exact: true });

test('Open is the default: processed rows are hidden and failed rows stay', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  assert.deepEqual((await titles(page)).sort(), ['Needs a name', 'Roadmap review', 'Supplier call']);
  assert.equal(await pill(page, 'Open').getAttribute('aria-pressed'), 'true');
  await context.close();
});

test('each pill gives its rows and writes the URL; More filters works together with a pill', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await pill(page, 'Needs you').click();
  assert.deepEqual(await titles(page), ['Needs a name']);
  assert.equal(filtersOf(page), '?status=needs');
  await pill(page, 'Processed').click();
  assert.deepEqual(await titles(page), ['Budget check-in']);
  await pill(page, 'All').click();
  assert.equal((await titles(page)).length, 4);
  assert.equal(filtersOf(page), '?status=all');
  await pill(page, 'Open').click();
  assert.equal(filtersOf(page), '');
  await page.locator('#filterButton').click();
  await page.getByLabel('planning (2)').check();
  assert.deepEqual(await titles(page), ['Roadmap review']);
  await page.keyboard.press('Escape');
  assert.match(await page.locator('#filterButton').innerText(), /More filters\s*1/);
  await pill(page, 'All').click();
  assert.deepEqual((await titles(page)).sort(), ['Budget check-in', 'Roadmap review']);
  await context.close();
});

test('the search filters while typing, without case or accents, on title, person and tag, and a reload keeps it', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  const q = page.getByPlaceholder('Find a title, a person or a tag');
  await q.pressSequentially('mara');
  assert.deepEqual(await titles(page), ['Roadmap review']);
  assert.equal(filtersOf(page), '?q=mara');
  await q.fill('PACKAGING');
  assert.deepEqual(await titles(page), ['Supplier call']);
  await q.fill('olaf');
  assert.deepEqual(await titles(page), ['Needs a name']);
  await q.fill('budget'); // processed: hidden by Open
  await page.locator('#noMatch').waitFor({ state: 'visible' });
  await pill(page, 'All').click();
  assert.deepEqual(await titles(page), ['Budget check-in']);
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await q.inputValue(), 'budget');
  assert.deepEqual(await titles(page), ['Budget check-in']);
  await context.close();
});

test('an old status link keeps working', async () => {
  const { context, page } = await open({ width: 1440, height: 900 }, '?status=failed&status=needs');
  assert.deepEqual((await titles(page)).sort(), ['Needs a name', 'Supplier call']);
  await context.close();
});

test('everything processed: the work area says All told', async () => {
  const before = await open({ width: 1440, height: 900 });
  assert.match(await before.page.locator('#paneEmpty').innerText(), /Pick a finished recording/);
  await before.context.close();
  const again = await open({ width: 1440, height: 900 }, '?status=all', [RECORDS[3]]);
  await again.page.locator('#paneEmpty').waitFor();
  assert.equal(await again.page.locator('#paneEmpty').innerText(), 'All told. Nothing left to read.');
  assert.equal(await again.page.locator('#allTold').isVisible(), false); // All lists the row
  await again.context.close();
  for (const width of [1440, 390]) {
    const done = await open({ width, height: 900 }, '', [RECORDS[3]], {}, true);
    assert.equal(await done.page.locator('#allTold').innerText(), 'All told. Nothing left to read.');
    assert.equal(await done.page.locator('#noMatch').isVisible(), false);
    await done.page.getByPlaceholder('Find a title, a person or a tag').fill('zzz');
    assert.equal(await done.page.locator('#noMatch').isVisible(), true); // a search brings the Clear filters link back
    await done.context.close();
  }
});

for (const [width, wide] of [[1440, true], [1024, true], [1023, false], [390, false]]) {
  test(`at ${width} px nothing scrolls sideways and the work area ${wide ? 'shows' : 'is absent'}`, async () => {
    const { context, page } = await open({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('#pane').isVisible(), wide);
    assert.equal(await page.locator('#filters').isVisible(), false);
    if (wide) {
      const [list, pane] = await Promise.all([page.locator('.home-list').boundingBox(), page.locator('#pane').boundingBox()]);
      assert.ok(pane.x >= list.x + list.width && Math.abs(list.width - 400) < 2, `list ${list.width}, pane at ${pane.x}`);
    }
    await context.close();
  });
}

test('the open recording is marked in the list; the list head has no box of its own', async () => {
  const { context, page } = await open({ width: 1440, height: 900 }, '', RECORDS, { colorScheme: 'dark' });
  await page.getByRole('link', { name: /Roadmap review/ }).click();
  await page.locator('#paneBody h3').waitFor();
  const bg = (sel) => page.locator(sel).first().evaluate((e) => getComputedStyle(e).backgroundColor);
  const current = await bg('.rowx:has(.row[aria-current="true"])'); // the mark sits on the whole line since #449
  assert.notEqual(current, await bg('.rowx:not(:has(.row[aria-current="true"]))'));
  assert.equal(await page.locator('.rowx:has(.row[aria-current="true"])').evaluate((e) => getComputedStyle(e).borderRadius), '14px');
  const head = await page.locator('.list-head').evaluate((e) => { const c = getComputedStyle(e); return [c.marginLeft, c.marginRight, c.backgroundColor, getComputedStyle(document.body).backgroundColor]; });
  assert.deepEqual(head.slice(0, 2), ['0px', '0px']);
  assert.equal(head[2], 'rgba(0, 0, 0, 0)'); // at rest: clear, so the ground shows without a box
  assert.equal(await bg('.day-head'), 'rgba(0, 0, 0, 0)');
  await page.locator('.home-list').evaluate((e) => { e.style.height = '200px'; e.scrollTop = 40; });
  await page.waitForFunction(() => document.querySelector('.home-list').hasAttribute('data-scrolled'));
  assert.equal(await bg('.list-head'), head[3]); // scrolled: opaque, the page color, nothing shows at the edge
  assert.notEqual(await bg('.day-head'), 'rgba(0, 0, 0, 0)'); // and the day heads fill, so rows do not show through
  await context.close();
});

test('a finished recording opens in the work area', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Roadmap review/ }).click();
  await page.locator('#paneBody h3').waitFor();
  assert.equal(await page.locator('#paneTitle').innerText(), 'Roadmap review');
  await context.close();
});


test('proof shots', { skip: !process.env.E2E_SHOTS }, async () => {
  const people = [['Mara Jansen', 'Bram de Vries'], ['Tess Koning'], ['Olaf Visser', 'Ines Mulder'], ['Ines Mulder'], ['Bram de Vries', 'Tess Koning', 'Mara Jansen']];
  const names = ['Roadmap review for the second quarter', 'Supplier call about the new packaging and pallet sizes', 'Warehouse planning with the night shift leads', 'Budget check-in with finance', 'Interview with a candidate for the planner role', 'Customer visit: feedback on the delivery windows', 'Weekly sync of the small projects team', 'Kick-off for the autumn campaign with the shop owners'];
  const many = names.map((title, i) => ({ id: `r${i}`, title, state: i === 2 ? 'AwaitingSpeakers' : i === 1 ? 'Failed' : 'Done', uploadedAt: at(String(14 - i).padStart(2, '0')), attendees: people[i % people.length], tags: i % 2 ? ['packaging', 'suppliers'] : ['planning'] }));
  const para = (n) => `<p>${'We went through the plan for the quarter and checked each step against the numbers from last month. Mara explained why the pallet sizes changed, and Bram asked what that means for the trucks that leave on Friday. '.repeat(2)}(${n})</p>`;
  const output = '<h3>Decisions</h3><ul><li>Keep the current pallet size until the end of January.</li><li>Move the Friday pickup to Thursday afternoon for the two biggest shops.</li><li>Tess asks the supplier for a written offer before the next call.</li></ul><h3>Summary</h3>' + [1, 2, 3, 4].map(para).join('') + '<h3>Open points</h3><table><tr><th>Who</th><th>What</th><th>When</th></tr><tr><td>Tess Koning</td><td>Ask the supplier for a written offer</td><td>Next week</td></tr><tr><td>Bram de Vries</td><td>Check the truck plan for Thursday</td><td>Monday</td></tr></table>';
  const shot = async (page, name) => { await new Promise((r) => setTimeout(r, 600)); await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` }); };
  const openMany = async (viewport, options, search = '') => {
    const context = await browser.newContext({ viewport, ...options });
    const page = await context.newPage();
    await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
    await page.route('**/api/recordings', (route) => route.fulfill({ json: many }));
    // The work area mounts the recording view: it reads the one recording too.
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: { attendees: [], tags: [], locales: 'en-US', ...many.find((r) => route.request().url().endsWith('/' + r.id)), artifacts: { raw: true, corrected: true, output: true } } }));
    await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: output, contentType: 'text/html' }));
    await page.goto(`${base}/${search}`);
    await page.locator('#recordings li').first().waitFor();
    return { context, page };
  };
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await openMany({ width: 1440, height: 900 }, { colorScheme: scheme });
    await page.getByRole('link', { name: /Kick-off for the autumn/ }).click();
    await page.locator('#paneBody h3').first().waitFor();
    await page.mouse.move(0, 0);
    await shot(page, `home-1440-${scheme}`);
    if (scheme === 'light') {
      await page.locator('#filterButton').click();
      await page.locator('#filtersBody').waitFor({ state: 'visible' });
      await new Promise((r) => setTimeout(r, 400));
      await shot(page, 'drawer-1440');
    }
    await context.close();
  }
  const { context, page } = await openMany({ width: 390, height: 844 }, { colorScheme: 'dark' });
  await shot(page, 'home-390-dark');
  await context.close();
});
