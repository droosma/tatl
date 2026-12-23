// Run: npm run e2e --prefix web. The list column and the work area never scroll sideways (#480),
// and the row orbs sit right of the column edge so overflow-x: hidden clips nothing (#487).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const LONG = 'A very long meeting title about the quarterly supply chain budget review with every department';
const rows = () => Array.from({ length: 30 }, (_, i) => ({
  id: `r${i}`, title: i % 3 ? `Meeting ${i}` : `${LONG} ${i}`, state: i === 1 ? 'Failed' : 'Done', uploadedAt: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T10:05:00Z`, processedAt: null,
  attendees: i === 2 ? [] : i % 2 ? ['Maximiliaan van der Westhuizen-Jansen', 'Bram'] : ['Mara'], tags: i === 2 ? [] : ['finance-and-planning-2027', 'weekly', 'x'], // row 2: title and date are both short
  artifacts: { raw: true, corrected: true, output: true }, locales: 'en-US',
}));

const fit = (page, sel) => page.locator(sel).evaluate((e) => [e.scrollWidth, e.clientWidth]);

for (const [width, height] of [[1920, 1080], [1440, 900], [1024, 768]]) {
  test(`the rows line up, the page fills the height and nothing scrolls sideways at ${width}x${height}`, async () => {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
    const data = rows();
    await page.route('**/api/recordings', (route) => route.fulfill({ json: data }));
    await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: { ...data.find((r) => route.request().url().endsWith('/' + r.id)) } }));
    await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: '<h3>Notes</h3><p>Go.</p>', contentType: 'text/html' }));
    await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [] } }));
    await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [] } }));
    await page.goto(`${base}/`);
    await page.locator('#recordings li').first().waitFor();
    await page.locator('#pills').getByRole('button', { name: 'All', exact: true }).click();
    // #539: the date line sits below the title, at the same left edge, for short and long titles.
    const lines = await page.locator('.rowx .row-main').evaluateAll((els) => els.map((e) => {
      const [t, m] = ['.row-title', '.row-meta'].map((s) => e.querySelector(s).getBoundingClientRect());
      return { left: m.left - t.left, gap: m.top - t.bottom };
    }));
    assert.equal(lines.length, data.length);
    assert.ok(lines.every((l) => Math.abs(l.left) < 0.5 && l.gap > -0.5), `title and date line: ${JSON.stringify(lines.slice(0, 4))}`);
    // #539: the work area and the list reach the bottom of the window, and the page does not scroll.
    await page.locator('#user').waitFor({ state: 'hidden' });
    for (const sel of ['#pane', '.home-list']) {
      const box = await page.locator(sel).boundingBox();
      const below = height - (box.y + box.height);
      assert.ok(below >= 0 && below <= 16, `${sel} ends ${below} px above the window bottom`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'the page scrolls');
    await page.locator('#recordings li').nth(4).hover();
    // #487: every orb, with its 4 px ring, is at or right of the left edge of the list column.
    const bleed = await page.locator('.rowx .pick').evaluateAll((els) => {
      const box = document.querySelector('.home-list').getBoundingClientRect();
      return els.map((e) => +(e.getBoundingClientRect().left - box.left).toFixed(2));
    });
    assert.ok(bleed.length > 0, 'no row orbs found');
    assert.ok(bleed.every((d) => d >= 3.5), `orb left edge, less its 4 px ring, bleeds left of the column: ${bleed.slice(0, 5)}`);
    const [w, c] = await fit(page, '.home-list');
    const wide = await page.locator('.home-list *').evaluateAll((els) => { const box = document.querySelector('.home-list').getBoundingClientRect(); return els.filter((e) => e.getBoundingClientRect().right > box.right + 0.5).slice(0, 5).map((e) => e.className || e.tagName); });
    assert.equal(w, c, `hovered: list scrollWidth ${w} > ${c}; wide: ${wide}`);
    await page.getByRole('button', { name: /^Select Meeting 2$/ }).click();
    await page.locator('#bulkBar').waitFor();
    await page.locator('#bulkPeople').click();
    const [w2, c2] = await fit(page, '.home-list');
    assert.equal(w2, c2, `selection mode: list scrollWidth ${w2} > ${c2}`);
    const [pw, pc] = await fit(page, '#pane');
    assert.equal(pw, pc, `pane scrollWidth ${pw} > ${pc}`);
    await context.close();
  });
}
