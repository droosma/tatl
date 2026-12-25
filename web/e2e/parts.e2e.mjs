// Run: node web/e2e/parts.e2e.mjs. The shared controls (css/parts.css): one meaning each, 44 px targets, a focus ring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

const rec = (id, state, title) => ({
  id, state, title, fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z',
  attendees: ['Mara', 'Bram'], tags: ['budget'], locales: 'en-US', failureReason: null, failureDetail: null, artifacts: { raw: true, corrected: true, output: true },
});
const DONE = rec('d1', 'Done', 'Weekly sync');
const json = (body) => (route) => route.fulfill({ json: body });
const PAGES = [
  ['home', '/', '#recordings li'],
  ['recording', '/recording.html?id=d1', '#outputText h3'],
  ['add', '/add.html?local=none', '#sheet h1'],
  ['settings', '/settings.html', '#sections a'],
  ['settings-people', '/settings.html#people', '#people .set-chip'],
  ['users', '/users.html', '#user-list .user'],
];

async function open(path, ready, { scheme = 'light', width = 390 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, colorScheme: scheme, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/avatars/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#3A33A8"/></svg>' }));
  await page.route('**/api/recordings', json([DONE, rec('a1', 'AwaitingAnswers', 'Supplier call'), rec('w1', 'Writing', 'Planning')]));
  await page.route('**/api/recordings/d1', json(DONE));
  await page.route('**/api/recordings/d1/output-view', (route) => route.fulfill({ contentType: 'text/html', body: '<h3>Decided</h3><p>It moves to Thursday.</p>' }));
  await page.route('**/api/settings/speech', json({ endpoint: 'https://x.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' }));
  await page.route('**/api/settings/claude', json({ tokenLast4: '9876', expiresAbout: new Date(Date.now() + 60 * 864e5).toISOString() }));
  await page.route('**/api/settings/steps', json([{ step: 'correct', label: 'Fix obvious mistakes', enabled: true, model: 'sonnet', canSwitchOff: true }]));
  await page.route('**/api/attendees', json({ attendees: [{ value: 'Mara', count: 8 }, { value: 'Bram', count: 2 }] }));
  await page.route('**/api/tags', json({ tags: [{ value: 'budget', count: 7 }] }));
  await page.route('**/api/types', json([{ id: 't1', name: 'Meeting', instructions: 'A short summary first.', statusLine: '' }]));
  await page.route('**/api/types/try', (route) => route.fulfill({ status: 404 }));
  await page.route(/\/api\/users$/, json([{ provider: 'github', id: '2', login: 'uma', name: 'Uma User', role: 'User', status: 'active', isMe: false }]));
  await page.goto(base + path);
  await page.locator(ready).first().waitFor();
  return { context, page };
}

// The colors of a filled thing: the plain color under its image, if it has one.
const fill = (locator) => locator.first().evaluate((e) => getComputedStyle(e).backgroundColor);

for (const scheme of ['light', 'dark']) {
  test(`a pressed chip and a selected tab never have the fill of the primary button, ${scheme}`, async () => {
    const home = await open('/', '#recordings li', { scheme, width: 1440 });
    await home.page.locator('#pills [data-pill="all"]').click();
    // Home has no filled button on a wide screen (Add is tonal there): a fresh one takes the same rules.
    await home.page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<button type="button" class="primary" id="probe">Go</button>'));
    const primary = await fill(home.page.locator('#probe'));
    assert.notEqual(primary, 'rgba(0, 0, 0, 0)', 'the primary button is filled');
    assert.notEqual(await fill(home.page.locator('#pills [aria-pressed="true"]')), primary);
    await home.page.locator('#recordings .pick').first().click(); // a selected row: a tint on the row, its own color in the checkbox
    for (const part of ['.swipe.picked .rowx', '.pick[aria-pressed="true"] .box']) {
      const color = await fill(home.page.locator(part));
      assert.notEqual(color, 'rgba(0, 0, 0, 0)', `${part}: selected has a color`);
      assert.notEqual(color, primary, part);
    }
    await home.context.close();

    const settings = await open('/settings.html#people', '#people .set-chip', { scheme, width: 1440 });
    await settings.page.locator('#people .set-chip').first().click();
    const chip = await fill(settings.page.locator('#people .set-chip[aria-pressed="true"]'));
    assert.notEqual(chip, primary);
    assert.notEqual(await settings.page.locator('#people .set-chip[aria-pressed="true"]').evaluate((e) => getComputedStyle(e, '::before').maskImage), 'none', 'a selected chip has a check');
    await settings.page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'How carefully I work' }).click();
    assert.notEqual(await fill(settings.page.locator('.seg-group [aria-pressed="true"]')), primary);
    await settings.context.close();

    const done = await open('/recording.html?id=d1', '#outputText h3', { scheme });
    const tab = done.page.getByRole('tab', { selected: true });
    assert.notEqual(await fill(tab), primary);
    assert.deepEqual(await tab.evaluate((e) => [getComputedStyle(e).borderBottomWidth, getComputedStyle(e).borderBottomStyle]), ['3px', 'solid']);
    await done.context.close();
  });

  test(`the other selected controls never have the fill of the primary button, ${scheme}`, async () => {
    // Some of these need a long path to show. A fresh copy on the page that has the style sheet takes the same rules.
    for (const [path, ready, parents] of [
      ['/', '#recordings li', [['seg', '']]],
      ['/recording.html?id=d1', '#outputText h3', [['who-names', 'who-name'], ['wl-filters', '']]],
    ]) {
      const { context, page } = await open(path, ready, { scheme, width: 1440 });
      const fills = await page.evaluate((list) => {
        const add = (parent, cls, attrs = {}) => { const e = Object.assign(document.createElement(cls[0]), { className: cls[1] }); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); parent.append(e); return e; };
        const color = (e) => getComputedStyle(e).backgroundColor;
        const primary = color(add(document.body, ['button', 'primary']));
        return { primary, selected: list.map(([box, cls]) => [box, color(add(add(document.body, ['div', box]), ['button', cls], { 'aria-pressed': 'true' }))]) };
      }, parents);
      assert.notEqual(fills.primary, 'rgba(0, 0, 0, 0)', 'the primary button is filled');
      for (const [box, color] of fills.selected) {
        assert.notEqual(color, 'rgba(0, 0, 0, 0)', `${box}: selected has a tint`);
        assert.notEqual(color, fills.primary, box);
      }
      await context.close();
    }
  });

  test(`a suggested chip shows the focus ring, and a field answers hover and focus, ${scheme}`, async () => {
    const { context, page } = await open('/settings.html#people', '#people .set-chip', { scheme, width: 1440 });
    await page.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<button type="button" class="chip-btn suggested">Mo</button><input id="probe" aria-label="probe">'));
    const chip = page.locator('.chip-btn.suggested');
    await page.keyboard.press('Tab');
    await chip.focus();
    assert.deepEqual(await chip.evaluate((e) => [e.matches(':focus-visible'), getComputedStyle(e).outlineStyle, getComputedStyle(e).outlineWidth, getComputedStyle(e).borderTopStyle]), [true, 'solid', '3px', 'dashed']);
    const field = page.locator('#probe');
    const border = () => field.evaluate((e) => getComputedStyle(e).borderTopColor);
    const rest = await border();
    await field.hover();
    const hover = await border();
    await field.focus();
    assert.equal(new Set([rest, hover, await border()]).size, 3);
    await context.close();
  });

  for (const [name, path, ready] of PAGES) {
    test(`${name} passes axe, ${scheme}`, async () => {
      const { context, page } = await open(path, ready, { scheme });
      const bad = (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      assert.deepEqual(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), []);
      await context.close();
    });

    test(`${name}: each control that takes focus shows a ring of at least 3:1, ${scheme}`, async () => {
      const { context, page } = await open(path, ready, { scheme, width: 1440 });
      const weak = [];
      let seen = 0;
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        const result = await page.evaluate(() => {
          const rgba = (c) => { const n = c.match(/[\d.]+/g).map(Number); return c.startsWith('color(') ? [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1] : [n[0], n[1], n[2], n[3] ?? 1]; };
          const luminance = (rgb) => rgb.slice(0, 3).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((s, c, i) => s + c * [0.2126, 0.7152, 0.0722][i], 0);
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          // The ring is on the control, on its label (a hidden file field) or on the box around it (the search field).
          let ring = [el, el.nextElementSibling, el.closest('label')].find((e) => e && getComputedStyle(e).outlineStyle !== 'none' && parseFloat(getComputedStyle(e).outlineWidth) >= 2);
          const name = `${el.tagName} ${el.id || el.className || el.textContent.trim().slice(0, 30)}`;
          if (!ring) return { name, ratio: 0 };
          const under = [];
          for (let e = ring.parentElement; e; e = e.parentElement) under.unshift(rgba(getComputedStyle(e).backgroundColor));
          const root = getComputedStyle(document.documentElement).getPropertyValue('--ground').trim();
          const ground = under.reduce((low, [r, g, b, a]) => [r, g, b].map((c, i) => c * a + low[i] * (1 - a)), [1, 3, 5].map((i) => parseInt(root.slice(i, i + 2), 16)));
          const [a, b] = [luminance(rgba(getComputedStyle(ring).outlineColor)), luminance(ground)];
          return { name, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
        });
        if (!result) continue;
        seen++;
        if (result.ratio < 3) weak.push(`${result.name} ${result.ratio.toFixed(2)}`);
      }
      assert.ok(seen > 0, 'Tab reached controls');
      assert.deepEqual([...new Set(weak)], []);
      await context.close();
    });
  }
}

for (const [name, path, ready] of PAGES) {
  test(`${name}: every control has a target of at least 44 px`, async () => {
    const { context, page } = await open(path, ready);
    const small = await page.evaluate(() => {
      const out = [];
      for (const el of document.querySelectorAll('button, a[href], input, select, textarea, summary, label.btn')) {
        if (!el.checkVisibility({ visibilityProperty: true }) || el.closest('.vh, p') || el.matches('.vh')) continue;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        // A smaller look counts when a press 22 px to each side of the middle still reaches it or its label.
        const probes = [...(r.width < 43.5 ? [[-21.5, 0], [21.5, 0]] : []), ...(r.height < 43.5 ? [[0, -21.5], [0, 21.5]] : [])];
        const hits = probes.every(([dx, dy]) => {
          const hit = document.elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2 + dy);
          return hit && (el.contains(hit) || [...(el.labels ?? [])].some((l) => l.contains(hit)) || el.closest('label')?.contains(hit));
        });
        if (!hits) out.push(`${el.tagName} ${el.id || el.className || el.textContent.trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      return out;
    });
    assert.deepEqual(small, []);
    await context.close();
  });
}

for (const scheme of ['light', 'dark']) {
  test(`the filters and Details pass axe, and a chip in a field has a ground, ${scheme}`, async () => {
    const axe = async (page) => assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), []);
    const home = await open('/', '#recordings li', { scheme });
    await home.page.locator('#filterButton').click();
    await axe(home.page);
    await home.context.close();

    const done = await open('/recording.html?id=d1', '#outputText h3', { scheme });
    await done.page.getByRole('tab', { name: 'Details' }).click();
    const chip = done.page.locator('.chip-editor .chip-btn').first();
    await chip.waitFor();
    // On paper the tone is a wash of ink: the lighter paper of the ground does not show in a field.
    assert.equal(await fill(chip), scheme === 'light' ? 'rgba(66, 50, 170, 0.07)' : 'rgba(190, 182, 255, 0.1)');
    await axe(done.page);
    await done.context.close();
  });
}
