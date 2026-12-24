// Run: npm run e2e --prefix web. The ground canvas: it draws once, moves nothing, follows the theme and does not print.
// E2E_SHOTS=<dir> saves home and Settings at two sizes in both themes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const at = (d) => `2026-12-${d}T10:00:00Z`;
const RECORDS = ['Weekly sync', 'Roadmap review', 'Supplier call'].map((title, i) => ({ id: `r${i}`, title, state: i === 2 ? 'AwaitingAnswers' : 'Done', uploadedAt: at(`0${3 - i}`), recordedAt: at(`0${3 - i}`), attendees: ['Ann', 'Bob'], tags: ['planning'] }));

async function open(path, { viewport = { width: 1440, height: 900 }, colorScheme = 'dark', serviceWorkers = 'allow' } = {}) {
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
  await page.route(/api\/avatars/, (route) => route.abort()); // no photo of a real person in the shots
  await page.route('**/api/recordings', (route) => route.fulfill({ json: RECORDS }));
  await page.goto(base + path);
  await page.locator(path === '/' ? '#recordings li' : ':is(#sections a, #cards > *):visible').first().waitFor();
  await page.waitForFunction(() => document.querySelector('canvas.backdrop')?.dataset.draws);
  await sleep(500);
  return { context, page };
}

const draws = (page) => page.evaluate(() => Number(document.querySelector('canvas.backdrop').dataset.draws));
const corner = (page) => page.evaluate(() => [...document.querySelector('canvas.backdrop').getContext('2d').getImageData(2, 2, 1, 1).data]);
const boxes = (page) => page.evaluate(() => [...document.querySelectorAll('body > :not(.backdrop)')].map((e) => JSON.stringify(e.getBoundingClientRect())));

for (const path of ['/', '/settings.html']) {
  test(`${path}: the ground is behind the page, draws at rest without a frame and moves nothing`, async () => {
    const { context, page } = await open(path);
    const look = await page.$eval('canvas.backdrop', (c) => [c.getAttribute('aria-hidden'), getComputedStyle(c).position, getComputedStyle(c).zIndex, c.width, c.height]);
    assert.deepEqual(look, ['true', 'fixed', '-1', await page.$eval('canvas.backdrop', (c) => c.clientWidth), 900]);
    assert.equal(await draws(page), 1); // open() waited past the late content of the header
    assert.deepEqual(await page.evaluate(() => [frames_, shifts]), [0, 0]);
    const before = await boxes(page);
    await page.$eval('canvas.backdrop', (c) => c.remove());
    assert.deepEqual(await boxes(page), before);
    await context.close();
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
