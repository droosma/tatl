// Run: npm run e2e --prefix web. The recording page fairy flies while a step runs.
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
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: WORKING }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/recording.html?id=w1`);
  await page.waitForSelector('#fairyHost svg');
  return { context, page };
};
const transform = (page) => page.evaluate(() => document.querySelector('#fairyHost svg').style.transform);

test('on a busy recording the fairy transform changes over 500 ms and dust is drawn', async () => {
  const { context, page } = await open();
  await page.waitForSelector('#fairyHost svg.flying');
  const before = await transform(page);
  await sleep(500);
  assert.notEqual(await transform(page), before);
  assert.equal(await page.locator('#pipeline canvas.dust').count(), 1);
  await context.close();
});

test('with reduced motion the fairy does not move', async () => {
  const { context, page } = await open({ reducedMotion: 'reduce' });
  await sleep(500);
  assert.equal(await transform(page), '');
  assert.equal(await page.locator('#pipeline canvas.dust').count(), 0);
  await context.close();
});

test('no frames run while the page is hidden', async () => {
  const { context, page } = await open();
  await page.waitForSelector('#fairyHost svg.flying');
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
