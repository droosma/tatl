// Run: npm run e2e --prefix web. The one fairy of the recording page moves to the present step and then rests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const WORKING = { id: 'w1', fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, state: 'Transcribing', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'en-US' };

const open = async (options) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 740 }, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  // Count the frames the page asks for.
  await page.addInitScript(() => {
    window.__frames = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => { window.__frames++; return raf(cb); };
  });
  let current = WORKING, ws;
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/recording.html?id=w1`);
  await page.locator('#pipeline.work').waitFor();
  await page.waitForFunction(async () => (await import('/lib/light.js')).state().seat?.closest('.step-seat'));
  const change = (state) => { current = { ...WORKING, state }; ws.send(JSON.stringify({ type: 'state', id: 'w1', state })); };
  return { context, page, change };
};
const her = (page) => page.evaluate(async () => { const { x, y, frames, mood, resting } = (await import('/lib/light.js')).state(); return { x, y, frames, mood, resting }; });

test('on a busy recording she sits on the present step and flies on to the next one', async () => {
  const { context, page, change } = await open();
  await page.waitForFunction(async () => (await import('/lib/light.js')).state().resting);
  const before = await her(page);
  assert.equal(before.mood, 'listen');
  change('Correcting');
  await page.waitForFunction(async ({ x, frames }) => { const s = (await import('/lib/light.js')).state(); return s.mood === 'think' && s.x > x + 20 && s.frames > frames + 10; }, before);
  assert.equal(await page.locator('canvas.light-body').evaluate((c) => getComputedStyle(c).pointerEvents), 'none');
  await context.close();
});

test('with reduced motion the fairy does not move', async () => {
  const { context, page } = await open({ reducedMotion: 'reduce' });
  await sleep(300);
  const before = await her(page);
  await sleep(500);
  assert.deepEqual(await her(page), before);
  assert.equal(before.resting, true);
  await context.close();
});

test('no frames run while the page is hidden', async () => {
  const { context, page } = await open();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await sleep(100);
  const frames = await page.evaluate(() => window.__frames);
  await sleep(500);
  assert.equal(await page.evaluate(() => window.__frames), frames);
  await context.close();
});
