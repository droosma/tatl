// Run: npm run e2e --prefix web. The ground canvas: it draws once, moves nothing, follows the theme and does not print.
// E2E_SHOTS=<dir> saves home and Settings at two sizes in both themes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { base, browser, sleep } from './harness.mjs';

const at = (d) => `2026-12-${d}T10:00:00Z`;
const RECORDS = ['Weekly sync', 'Roadmap review', 'Supplier call'].map((title, i) => ({ id: `r${i}`, title, state: i === 2 ? 'AwaitingAnswers' : 'Done', uploadedAt: at(`0${3 - i}`), recordedAt: at(`0${3 - i}`), attendees: ['Ann', 'Bob'], tags: ['planning'] }));
const OUTPUT = `<h2>Summary</h2>${'<p>The team moved the release to Thursday. Ann sends the test data first, and Bob tells the team about it.</p>'.repeat(4)}`;

async function open(path, { viewport = { width: 1440, height: 900 }, colorScheme = 'dark', serviceWorkers = 'allow', delay = 0 } = {}) {
  const context = await browser.newContext({ viewport, colorScheme, serviceWorkers });
  const page = await context.newPage();
  // Count the animation frames that the module asks for, and the layout shifts that name the canvas.
  await page.addInitScript(() => {
    globalThis.frames_ = 0;
    globalThis.shifts = 0;
    const raf = requestAnimationFrame;
    globalThis.requestAnimationFrame = (f) => { if (new Error().stack.includes('backdrop.js')) frames_++; return raf(f); };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) shifts += e.sources.filter((s) => s.node?.classList?.contains('backdrop')).length;
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  if (delay) await page.route('**/api/**', async (route) => { await sleep(delay); await route.continue(); });
  await page.route(/api\/avatars/, (route) => route.abort()); // no photo of a real person in the shots
  await page.route('**/api/recordings', (route) => route.fulfill({ json: RECORDS }));
  await page.route('**/api/recordings/r0', (route) => route.fulfill({ json: { ...RECORDS[0], artifacts: { output: true } } }));
  await page.route('**/api/recordings/r0/output*', async (route) => { await sleep(600); await route.fulfill({ contentType: 'text/html', body: OUTPUT }); }); // the text comes late
  await page.goto(base + path);
  await page.locator(path === '/' ? '#recordings li' : path.startsWith('/recording') ? '#outputText h2' : ':is(#sections a, #cards > *):visible').first().waitFor();
  await page.waitForFunction(() => document.querySelector('canvas.backdrop')?.dataset.draws);
  await sleep(500);
  return { context, page };
}

const draws = (page) => page.evaluate(() => Number(document.querySelector('canvas.backdrop').dataset.draws));
const corner = (page) => page.evaluate(() => [...document.querySelector('canvas.backdrop').getContext('2d').getImageData(2, 2, 1, 1).data]);
const boxes = (page) => page.evaluate(() => [...document.querySelectorAll('body > :not(.backdrop)')].map((e) => JSON.stringify(e.getBoundingClientRect())));

// Settings reads its values after the first paint and draws again for them (#695), so its answers come late here.
for (const [path, delay, most] of [['/', 0, 2], ['/settings.html', 500, 4]]) {
  test(`${path}: the ground is behind the page, draws at rest without a frame and moves nothing`, async () => {
    const { context, page } = await open(path, { delay });
    await page.waitForLoadState('networkidle'); // the content is there: no request for 500 ms, and a draw follows one in 100 ms
    const look = await page.$eval('canvas.backdrop', (c) => [c.getAttribute('aria-hidden'), getComputedStyle(c).position, getComputedStyle(c).zIndex, c.width, c.height]);
    assert.deepEqual(look, ['true', 'fixed', '-1', await page.$eval('canvas.backdrop', (c) => c.clientWidth), 900]);
    const drawn = await draws(page); // once at the start, and again when content arrives
    assert.ok(drawn <= most, `draws ${drawn}`);
    await sleep(500);
    assert.equal(await draws(page), drawn);
    assert.deepEqual(await page.evaluate(() => [frames_, shifts]), [0, 0]);
    const before = await boxes(page);
    await page.$eval('canvas.backdrop', (c) => c.remove());
    assert.deepEqual(await boxes(page), before);
    await context.close();
  });
}

// The brightest red of the night sky in the boxes of the text and the controls, 20 px around each. A star is far lighter than the sky.
const brightest = (page) => page.evaluate(() => {
  const canvas = document.querySelector('canvas.backdrop'), g = canvas.getContext('2d');
  const rects = [], range = document.createRange();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) {
    if (!n.data.trim() || n.parentElement.closest('.vh, script, template') || !n.parentElement.checkVisibility({ visibilityProperty: true })) continue;
    range.selectNodeContents(n);
    rects.push(...range.getClientRects());
  }
  for (const e of document.querySelectorAll('a, button, input, select, textarea')) if (!e.closest('.vh') && e.checkVisibility({ visibilityProperty: true })) rects.push(e.getBoundingClientRect());
  let max = 0;
  for (const r of rects) {
    const x = Math.max(0, Math.floor(r.left - 20)), y = Math.max(0, Math.floor(r.top - 20));
    const w = Math.min(canvas.width, Math.ceil(r.right + 20)) - x, h = Math.min(canvas.height, Math.ceil(r.bottom + 20)) - y;
    if (!r.width || w <= 0 || h <= 0) continue;
    const { data } = g.getImageData(x, y, w, h);
    for (let i = 0; i < data.length; i += 4) max = Math.max(max, data[i]);
  }
  return { max, boxes: rects.length };
});

for (const [path, width, height] of [['/', 390, 844], ['/', 1440, 900], ['/settings.html', 390, 844], ['/settings.html', 1440, 900], ['/recording.html?id=r0', 1440, 900], ['/recording.html?id=r0', 390, 844]]) {
  test(`${path} at ${width} px: no star lies near text or a control`, async () => {
    const { context, page } = await open(path, { viewport: { width, height } });
    const { max, boxes } = await brightest(page);
    assert.ok(boxes > 3 && max < 110, `red ${max} in ${boxes} boxes`);
    await context.close();
  });
}

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`at ${width} px: no star lies near the text of another Settings section`, async () => {
    const { context, page } = await open('/settings.html', { viewport: { width, height } });
    await page.locator('#sections a[href$="#connections"]').click();
    await page.locator('#cards > :visible').first().waitFor();
    await sleep(500);
    const { max, boxes } = await brightest(page);
    assert.ok(boxes > 3 && max < 110, `red ${max} in ${boxes} boxes`);
    await context.close();
  });
}

for (const [path, grow] of [['/', '#recordings'], ['/recording.html?id=r0', '#outputText']]) {
  test(`${path}: no star lies near content that comes later`, async () => {
    const { context, page } = await open(path, { viewport: { width: 390, height: 844 } });
    await page.$eval(grow, (e) => { for (let i = 0; i < 40; i++) e.append(Object.assign(document.createElement('p'), { textContent: 'A line that comes later and fills the whole width of the phone.' })); });
    await sleep(500);
    const { max, boxes } = await brightest(page);
    assert.ok(boxes > 40 && max < 110, `red ${max} in ${boxes} boxes`);
    await context.close();
  });
}

test('the titles of the recording, Settings and Users pages are serif, 27 px on a phone', async () => {
  for (const [width, size] of [[1440, '33px'], [390, '27px']]) {
    const { context, page } = await open('/settings.html', { viewport: { width, height: 844 }, serviceWorkers: 'block' });
    await page.route('**/api/recordings/r0', (route) => route.fulfill({ json: { ...RECORDS[0], artifacts: { output: true } } }));
    for (const path of ['/recording.html?id=r0', '/settings.html', '/users.html']) {
      await page.goto(base + path);
      const h1 = page.locator('h1:visible').filter({ hasText: /./ });
      await h1.waitFor();
      const [family, fontSize] = await h1.evaluate((e) => [getComputedStyle(e).fontFamily, getComputedStyle(e).fontSize]);
      assert.ok(family.startsWith('"Palatino Linotype"'), `${path}: ${family}`);
      assert.equal(fontSize, size, path);
      if (!path.startsWith('/recording')) continue;
      const heading = await page.locator('#outputText h2').evaluate((e) => getComputedStyle(e).fontFamily);
      assert.ok(heading.startsWith('"Palatino Linotype"'), `a heading of the text: ${heading}`);
    }
    await context.close();
  }
});

// Headless Chromium hides its scroll bars. This browser keeps them, so that a page has the width of a desktop browser.
for (const colorScheme of ['dark', 'light']) {
  test(`the ground reaches the right edge of a short and a long page in ${colorScheme} mode`, async () => {
    const desktop = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
      const context = await desktop.newContext({ viewport: { width: 1440, height: 900 }, colorScheme, serviceWorkers: 'block' });
      const page = await context.newPage();
      await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/users.html`);
      await page.locator('#user-list li').first().waitFor();
      await page.waitForFunction(() => document.querySelector('canvas.backdrop')?.dataset.draws);
      await sleep(500);
      const profile = () => page.locator('.top .profile > summary').boundingBox();
      const short = await profile();
      const shot = (await page.screenshot()).toString('base64');
      const off = await page.evaluate(async (png) => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' })); // the CSP refuses a data: picture
        const g = new OffscreenCanvas(image.width, image.height).getContext('2d');
        g.drawImage(image, 0, 0);
        const ground = document.querySelector('canvas.backdrop').getContext('2d');
        return [100, 300, 500, 700, 890].map((y) => {
          const seen = g.getImageData(1439, y, 1, 1).data, drawn = ground.getImageData(1439, y, 1, 1).data;
          return Math.max(...[0, 1, 2].map((i) => Math.abs(seen[i] - drawn[i])));
        });
      }, shot);
      assert.ok(Math.max(...off) <= 2, `the edge differs from the ground by ${off}`);
      await page.evaluate(() => { document.body.style.minHeight = '2000px'; });
      assert.deepEqual(await profile(), short, 'the header keeps its right edge');
    } finally {
      await desktop.close();
    }
  });
}

test('a change of theme and a resize draw again; printing hides the canvas', async () => {
  const { context, page } = await open('/');
  const night = await corner(page);
  assert.ok(night[2] < 60, `night ${night}`);
  let last = await draws(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForFunction((n) => Number(document.querySelector('canvas.backdrop').dataset.draws) > n, last);
  const paper = await corner(page);
  assert.ok(paper[0] > 220, `paper ${paper}`);
  last = await draws(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction((n) => Number(document.querySelector('canvas.backdrop').dataset.draws) > n, last);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('canvas.backdrop').isVisible(), false);
  await context.close();
});

test('the header of Settings is clear at rest and filled when the page scrolls under it', async () => {
  const { context, page } = await open('/settings.html#connections', { viewport: { width: 390, height: 500 } });
  const bg = () => page.$eval('header.top', (e) => getComputedStyle(e).backgroundColor);
  assert.equal(await bg(), 'rgba(0, 0, 0, 0)');
  await page.evaluate(() => scrollTo(0, 100));
  await page.waitForFunction(() => document.body.hasAttribute('data-scrolled'));
  assert.equal(await bg(), 'rgb(17, 15, 40)');
  await context.close();
});

test('proof shots', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const [name, path] of [['home', '/'], ['settings', '/settings.html']]) {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      for (const colorScheme of ['light', 'dark']) {
        const { context, page } = await open(path, { viewport: { width, height }, colorScheme, serviceWorkers: 'block' }); // so that the route sees the picture request
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${width}-${colorScheme}.png` });
        await context.close();
      }
    }
  }
});
