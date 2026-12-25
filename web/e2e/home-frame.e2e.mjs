// Run: npm run e2e --prefix web. The home frame: search in the top bar, the four pills, the filters, the layout at each width.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, until } from './harness.mjs';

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
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no picture of a real person in the shots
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
  await page.getByLabel('planning 2').check();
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
    if (width < 700) await done.page.locator('#searchButton').click();
    await done.page.getByPlaceholder('Find a title, a person or a tag').fill('zzz');
    assert.equal(await done.page.locator('#noMatch').isVisible(), true); // a search brings the Clear all button back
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


const MANY = Array.from({ length: 14 }, (_, i) => ({ id: `m${i}`, title: `Meeting ${i}`, state: i === 1 ? 'AwaitingSpeakers' : 'Done', uploadedAt: at(String(20 - i).padStart(2, '0')), attendees: ['Mara'], tags: ['planning'] }));

for (const [width, height] of [[390, 844], [360, 740]]) {
  test(`phone ${width}x${height}: the first row is in sight at once, and Add leaves the last row free`, async () => {
    const { context, page } = await open({ width, height }, '', MANY, { hasTouch: true, isMobile: true });
    await page.locator('#needsStrip').waitFor();
    const first = await page.locator('#recordings li').first().boundingBox();
    assert.ok(first.y <= 215, `first row at ${first.y}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sideways scroll');
    const [seat, text] = await Promise.all([page.locator('#startSeat').boundingBox(), page.locator('#startText').boundingBox()]);
    assert.ok(seat.x + seat.width <= text.x, 'her seat is the left end of the strip');
    const add = await page.locator('#add').boundingBox();
    assert.equal(add.height, 56);
    assert.ok(width - (add.x + add.width) <= 17 && height - (add.y + add.height) <= 17, `Add at the bottom right: ${JSON.stringify(add)}`);
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    const last = await page.locator('#recordings li').last().boundingBox();
    assert.ok(last.y + last.height <= add.y, `last row ends at ${last.y + last.height}, Add starts at ${add.y}`);
    await context.close();
  });

  test(`phone ${width}x${height}: search opens in the header, filters, stays with text and closes with Escape`, async () => {
    const { context, page } = await open({ width, height }, '', MANY, { hasTouch: true, isMobile: true });
    const q = page.locator('#q');
    const button = page.getByRole('button', { name: 'Search', exact: true });
    assert.equal(await q.isVisible(), false);
    await button.tap();
    assert.equal(await q.evaluate((e) => e === document.activeElement), true);
    assert.equal(await page.locator('.top .brand').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sideways scroll');
    await q.pressSequentially('Meeting 13');
    assert.deepEqual(await titles(page), ['Meeting 13']);
    await q.evaluate((e) => e.blur());
    assert.equal(await q.isVisible(), true, 'it stays while it has text');
    await q.focus();
    await page.keyboard.press('Escape');
    assert.equal(await q.isVisible(), false);
    assert.equal(await q.inputValue(), '');
    assert.equal((await titles(page)).length, MANY.length);
    assert.equal(await button.evaluate((e) => e === document.activeElement), true);
    await page.keyboard.press('Enter'); // the keyboard opens it too
    assert.equal(await q.isVisible(), true);
    await q.evaluate((e) => e.blur());
    assert.equal(await q.isVisible(), false, 'empty and left: it closes');
    await context.close();
  });

  test(`phone ${width}x${height}: Add opens the file picker by touch and keyboard, and hides while you select`, async () => {
    const { context, page } = await open({ width, height }, '', MANY, { hasTouch: true, isMobile: true });
    // Listen from the start: a listener added at the press can be too late for the browser.
    let pickers = 0;
    page.on('filechooser', () => { pickers += 1; });
    const opened = async (count) => { for (let i = 0; pickers < count; i++) { assert.ok(i < 100, `${pickers} pickers, not ${count}`); await page.waitForTimeout(50); } };
    await page.evaluate(() => 0);
    await page.locator('#add').tap();
    await opened(1);
    assert.equal(await page.locator('#pick').getAttribute('multiple'), '');
    await page.getByLabel('Add recordings').focus();
    await page.keyboard.press('Enter');
    await opened(2);
    await page.getByRole('button', { name: 'Select Meeting 0', exact: true }).focus();
    await page.keyboard.press('Space');
    await page.locator('#bulkBar').waitFor();
    assert.equal(await page.locator('#add').isVisible(), false);
    await page.locator('#bulkDone').tap();
    assert.equal(await page.locator('#add').isVisible(), true);
    await context.close();
  });
}

for (const width of [1024, 1440]) {
  test(`at ${width} px the search field and the work area share one left edge`, async () => {
    const { context, page } = await open({ width, height: 900 });
    const [search, pane] = await Promise.all([page.locator('.top .search').boundingBox(), page.locator('#pane').boundingBox()]);
    assert.ok(Math.abs(search.x - pane.x) <= 1, `search at ${search.x}, work area at ${pane.x}`);
    assert.equal(await page.locator('#searchButton').isVisible(), false);
    await context.close();
  });
}

test('Clear all keeps the search and the pill, and a reopened panel does not focus it', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await pill(page, 'All').click();
  await page.locator('#q').fill('planning');
  const both = ['Roadmap review', 'Budget check-in'];
  await page.waitForFunction(() => new URL(location.href).searchParams.get('q') === 'planning');
  assert.deepEqual(await titles(page), both);
  await page.locator('#filterButton').click();
  await page.getByRole('checkbox', { name: /^Ines/ }).check();
  assert.deepEqual(await titles(page), ['Budget check-in']);
  await page.keyboard.press('Escape');
  await page.locator('#filterButton').press('Enter');
  assert.equal(await focused(page), 'filtersClose');
  await page.getByRole('button', { name: 'Clear all' }).click();
  assert.deepEqual(await titles(page), both);
  assert.equal(filtersOf(page), '?status=all&q=planning');
  assert.equal(await page.locator('#q').inputValue(), 'planning');
  assert.equal(await pill(page, 'All').getAttribute('aria-pressed'), 'true');
  await context.close();
});

const TAGGED = RECORDS.map((r, i) => ({ ...r, tags: [...(r.tags ?? []), ...Array.from({ length: 12 }, (_, n) => `topic ${i}-${n}`)] }));
const focused = (page) => page.evaluate(() => document.activeElement.id || document.activeElement.value);
const inPanel = (page) => page.evaluate(() => document.getElementById('filters').contains(document.activeElement));
const showButton = (page) => page.locator('#filtersDone');
const axe = async (page) => (await new AxeBuilder({ page }).include('#filters').analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => v.id);
const still = (page) => page.evaluate(() => Promise.all(document.getElementById('filters').getAnimations().map((a) => a.finished)));
const shotOf = async (page, name) => { if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` }); };

for (const scheme of ['light', 'dark']) {
  test(`the filters stand beside the list on a desktop, and it changes while you choose (${scheme})`, async () => {
    const { context, page } = await open({ width: 1440, height: 900 }, '', RECORDS, { colorScheme: scheme });
    await page.locator('#filterButton').focus();
    await page.keyboard.press('Enter');
    assert.equal(await focused(page), 'filtersClose');
    await still(page);
    const [panel, list] = await Promise.all([page.locator('#filters').boundingBox(), page.locator('.home-list').boundingBox()]);
    assert.ok(panel.x >= list.x + list.width, `panel at ${panel.x}, list ends at ${list.x + list.width}`);
    assert.equal(await page.locator('#filtersBackdrop').isVisible(), false);
    assert.equal(await showButton(page).innerText(), 'Show 3 recordings');
    await page.getByRole('checkbox', { name: 'Mara Jansen 1' }).focus();
    await page.keyboard.press('Space');
    assert.deepEqual(await titles(page), ['Roadmap review']);
    assert.equal(await showButton(page).innerText(), 'Show 1 recording');
    await shotOf(page, `filters-1440-${scheme}`);
    assert.deepEqual(await axe(page), []);
    await page.getByRole('button', { name: 'Clear all' }).click();
    assert.equal((await titles(page)).length, 3);
    assert.equal(await showButton(page).innerText(), 'Show 3 recordings');
    assert.equal(await focused(page), 'filtersClose');
    await page.keyboard.press('Escape');
    await page.locator('#filters').waitFor({ state: 'hidden' });
    assert.equal(await focused(page), 'filterButton');
    // A press on nothing gives the focus back; a press on another control keeps it there.
    await page.locator('#filterButton').click();
    await page.mouse.click(1400, 880);
    await page.locator('#filters').waitFor({ state: 'hidden' });
    assert.equal(await focused(page), 'filterButton');
    await page.locator('#filterButton').click();
    await page.locator('#q').click();
    await page.locator('#filters').waitFor({ state: 'hidden' });
    assert.equal(await focused(page), 'q');
    await context.close();
  });

  test(`the filters are a sheet on a phone, and the focus stays in it (${scheme})`, async () => {
    const { context, page } = await open({ width: 390, height: 844 }, '', TAGGED, { colorScheme: scheme, hasTouch: true, isMobile: true });
    await page.locator('#filterButton').tap();
    await still(page);
    const panel = await page.locator('#filters').boundingBox();
    assert.ok(Math.abs(panel.height - 844 * 0.85) <= 1 && Math.abs(panel.y + panel.height - 844) <= 1 && panel.width === 390, JSON.stringify(panel));
    assert.equal(await page.locator('#filters').getAttribute('aria-modal'), 'true');
    assert.equal(await page.locator('#tagFacet input').count(), 8);
    await page.getByRole('button', { name: 'Show all' }).last().tap();
    assert.ok(await page.locator('#tagFacet input').count() > 40);
    assert.equal(await inPanel(page), true);
    // The long list scrolls inside the sheet: the foot stays in sight.
    assert.equal(await page.locator('#filtersBody').evaluate((e) => e.scrollHeight > e.clientHeight), true);
    const foot = await showButton(page).boundingBox();
    assert.ok(foot.y + foot.height <= 844, `foot ends at ${foot.y + foot.height}`);
    await showButton(page).focus();
    await page.keyboard.press('Tab');
    assert.equal(await focused(page), 'filtersClose');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(page), 'filtersDone');
    await page.locator('#filtersBody').evaluate((e) => { e.scrollTop = 0; });
    await shotOf(page, `filters-390-${scheme}`);
    assert.deepEqual(await axe(page), []);
    await showButton(page).tap();
    await page.locator('#filters').waitFor({ state: 'hidden' });
    assert.equal(await focused(page), 'filterButton');
    await context.close();
  });
}

test('"Any time" is the first choice of Period: chosen at the start, and it clears a period', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.locator('#filterButton').click();
  const pressed = () => page.locator('#periodSet .seg [aria-pressed=true]').allTextContents();
  assert.equal(await page.locator('#periodSet .seg button').first().textContent(), 'Any time');
  assert.deepEqual(await pressed(), ['Any time']);
  await page.locator('#periodSet [data-kind=month]').click();
  await page.locator('#periodInput').fill('2026-11');
  await page.locator('#periodChip').waitFor();
  assert.deepEqual(await pressed(), ['Month']);
  assert.match(filtersOf(page), /period=2026-m11/);
  await page.getByRole('button', { name: 'Any time' }).click();
  assert.deepEqual(await pressed(), ['Any time']);
  assert.equal(filtersOf(page), '');
  assert.equal(await page.locator('#periodInput').isHidden(), true);
  assert.equal(await page.locator('#periodChip').isHidden(), true);
  // The other ways to clear a period choose it too.
  await page.locator('#periodSet [data-kind=month]').click();
  await page.locator('#periodInput').fill('2026-11');
  await page.locator('#clearPeriod').click();
  assert.deepEqual(await pressed(), ['Any time']);
  await context.close();
});

for (const scheme of ['light', 'dark']) {
  test(`no pixel of the fairy is over the open filters (${scheme})`, async () => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      // One that needs the owner and nothing to open: she sits in the strip above the list.
      const { context, page } = await open(viewport, '?open=none', RECORDS, { colorScheme: scheme });
      await until(async () => assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().shown), true));
      await page.locator('#filterButton').click();
      await still(page);
      // Every drawn pixel of her canvases inside the panel, unless the canvas is not seen at all.
      await page.waitForFunction(() => {
        const panel = document.getElementById('filters').getBoundingClientRect();
        return [...document.querySelectorAll('canvas.light-body, canvas.light-glow')].every((c) => {
          if (getComputedStyle(c).opacity === '0' || getComputedStyle(c).visibility === 'hidden') return true;
          const k = c.width / c.clientWidth;
          const x = Math.max(panel.left, 0), y = Math.max(panel.top, 0), w = Math.min(panel.right, innerWidth) - x, h = Math.min(panel.bottom, innerHeight) - y;
          return c.getContext('2d').getImageData(x * k, y * k, w * k, h * k).data.every((v, i) => i % 4 !== 3 || v === 0);
        });
      }, null, { timeout: 10_000 });
      await context.close();
    }
  });
}

test('home with an open recording has one filled button', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Roadmap review/ }).click();
  await page.locator('#paneBody h3').first().waitFor();
  const filled = () => page.evaluate(() => [...document.querySelectorAll('button, .btn')].filter((b) => b.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && getComputedStyle(b).backgroundImage.includes('gradient')).map((b) => b.textContent.trim()));
  assert.equal((await filled()).length, 1, String(await filled()));
  assert.equal(await page.locator('#add .glyph').isVisible(), true, 'tonal, with a plus');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.deepEqual(await filled(), ['Add recordings'], 'the round Add of a phone stays filled');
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
    await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no picture of a real person in the shots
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
  for (const scheme of ['light', 'dark']) {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const { context, page } = await openMany({ width, height }, { colorScheme: scheme });
      await page.locator('#recordings li').first().waitFor();
      await shot(page, `list-${width}-${scheme}`);
      if (width < 700) await page.locator('#searchButton').click();
      await page.locator('#q').pressSequentially('planning');
      await shot(page, `search-${width}-${scheme}`);
      await context.close();
    }
  }
});
