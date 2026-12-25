// Run: npm run e2e --prefix web. What the fairy does on needs-you and failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until, holds } from './harness.mjs';

const REC = { id: 'r1', fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, state: 'Finalizing', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'en-US', artifacts: { output: false } };

// The route serves rec.current; a socket message makes the page fetch it again.
const open = async (state, options) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 740 }, ...options });
  const page = await context.newPage();
  const rec = { current: { ...REC, state } };
  let ws;
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: rec.current }));
  await page.route('**/api/recordings/r1/questions', (route) => route.fulfill({ json: { questions: [{ text: 'Who?', kind: 'term', lines: [], context: [] }] } }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't', name: 'Notes' }] }));
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: '<p>The text.</p>', contentType: 'text/html' }));
  await page.goto(`${base}/recording.html?id=r1`);
  await page.locator('#pipeline .say strong:not(:empty)').waitFor({ state: 'attached' });
  // The card has its words before the view shows: while the view loads, a wait for a hidden card passes at once.
  await page.locator('.rec-view:not(.loading)').waitFor();
  const change = async (next, extra = {}) => { rec.current = { ...REC, state: next, ...extra }; ws.send(JSON.stringify({ type: 'state', id: 'r1', state: next })); };
  return { context, page, change };
};

test('a live change to Done hides the status card and says that the text is ready', async () => {
  const { context, page, change } = await open('Finalizing');
  assert.equal(await page.locator('#pipeline').isVisible(), true);
  await change('Done', { artifacts: { output: true } });
  await page.locator('#pipeline').waitFor({ state: 'hidden' });
  await until(async () => assert.equal(await page.locator('#stageSay').textContent(), 'Done. The text is ready.'));
  await context.close();
});

const moodIs = (page, mood) => holds(page, async (mood) => (await import('/lib/light.js')).state().mood === mood, mood);

test('a needs-you recording seats her at the type picker; the questions take her over', async () => {
  const a = await open('AwaitingType');
  assert.equal(await a.page.locator('#pipeline.needs-you').count(), 1);
  assert.equal(await a.page.locator('#pipeline').evaluate((e) => getComputedStyle(e).borderRadius), await a.page.locator('#questions').evaluate((e) => getComputedStyle(e).borderRadius), 'the status card keeps the card radius');
  await holds(a.page, async () => (await import('/lib/light.js')).state().seat?.id === 'askSeat');
  await a.context.close();
  const b = await open('Writing');
  await moodIs(b.page, 'think');
  await b.change('AwaitingAnswers');
  await holds(b.page, async () => !!(await import('/lib/light.js')).state().seat?.closest('#questions'));
  await b.context.close();
});

test('Failed seats her in trouble in the notice with no pulse; Try again puts her back on the line', async () => {
  const { context, page, change } = await open('Transcribing');
  await change('Failed', { failureReason: 'internal' });
  await page.waitForSelector('#pipeline.halted #notice[data-mood="trouble"]');
  await until(async () => assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().mood), 'trouble'));
  assert.equal(await page.locator('#pipeline .pulse').count(), 0);
  await change('Queued');
  await page.waitForSelector('#pipeline.work');
  await holds(page, async () => !!(await import('/lib/light.js')).state().seat?.closest('.step-seat'));
  assert.equal(await page.locator('#pipeline.halted').count(), 0);
  await context.close();
});

test('reduced motion shows the end states only', async () => {
  const { context, page, change } = await open('Finalizing', { reducedMotion: 'reduce' });
  await change('Failed', { failureReason: 'internal' });
  await page.waitForSelector('#pipeline.halted');
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await context.close();
});

// The fairy has no press action: a press on a control under her must reach the control.
test('presses go through the fairy to Start and the type select', async () => {
  const { context, page } = await open('AwaitingType');
  const patch = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/api/recordings/r1'));
  await page.route('**/api/recordings/r1', (route) => route.request().method() === 'PATCH' ? route.fulfill({ json: { ...REC, state: 'AwaitingType' } }) : route.fallback());
  await holds(page, async () => (await import('/lib/light.js')).state().seat?.id === 'askSeat');
  assert.equal(await page.evaluate(() => {
    const el = document.getElementById('start'), r = el.getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el && [...document.querySelectorAll('canvas[class^="light-"]')].every((c) => getComputedStyle(c).pointerEvents === 'none');
  }), true);
  await page.locator('#start:enabled').waitFor(); // the types come after her seat: a press on a disabled Start sends nothing
  const box = await page.locator('#start').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.ok(JSON.stringify((await patch).postDataJSON()).includes('"t"'));
  await context.close();
});
