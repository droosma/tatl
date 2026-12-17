// Run: npm run e2e --prefix web. The fairy reacts to done, needs-you and failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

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
  await page.goto(`${base}/recording.html?id=r1`);
  await page.waitForSelector('#fairyHost svg');
  const change = async (next, extra = {}) => { rec.current = { ...REC, state: next, ...extra }; ws.send(JSON.stringify({ type: 'state', id: 'r1', state: next })); };
  return { context, page, change };
};

test('a live change to Done hops down the steps, ticks in order and glows the Done chip', async () => {
  const { context, page, change } = await open('Finalizing');
  await change('Done', { artifacts: { output: true } });
  await page.waitForSelector('#fairyHost.land');
  const ticks = [];
  for (let i = 0; i < 5; i++) {
    await page.waitForFunction((n) => document.querySelectorAll('#steps li.tick').length > n, i);
    ticks.push(await page.evaluate(() => [...document.querySelectorAll('#steps li')].map((li) => li.classList.contains('tick'))));
  }
  assert.deepEqual(ticks[2], [true, true, true, false, false]);
  await page.waitForSelector('#state.glow');
  await context.close();
});

test('a page load of a Done recording does not replay the hop', async () => {
  const { context, page } = await open('Done');
  await sleep(800);
  assert.equal(await page.locator('#steps li.tick').count(), 0);
  assert.equal(await page.locator('#state.glow').count(), 0);
  await context.close();
});

test('a needs-you recording tugs every 6 s; the questions in view stop it', async () => {
  const a = await open('AwaitingType');
  assert.equal(await a.page.locator('#pipeline.needs-you').count(), 1);
  assert.equal(await a.page.locator('#pipeline').evaluate((e) => getComputedStyle(e).borderRadius), await a.page.locator('#questions').evaluate((e) => getComputedStyle(e).borderRadius), 'the status card keeps the card radius');
  await a.page.waitForSelector('#pipeline.tug', { timeout: 9000 });
  await a.context.close();
  const b = await open('AwaitingAnswers');
  await b.page.waitForSelector('#questions:not([hidden])');
  await sleep(7500);
  assert.equal(await b.page.locator('#pipeline.tug').count(), 0);
  await b.context.close();
});

test('Failed droops, shakes once and pulses only Retry; Retry perks her up', async () => {
  const { context, page, change } = await open('Transcribing');
  await change('Failed', { failureReason: 'internal' });
  await page.waitForSelector('#fairyHost.shake');
  assert.equal(await page.locator('#pipeline.droop').count(), 1);
  assert.equal(await page.locator('#retry.pulse').count(), 1);
  assert.equal(await page.locator('#accept.pulse').count(), 0);
  await change('Queued');
  await page.waitForSelector('#fairyHost.perk');
  assert.equal(await page.locator('#pipeline.droop').count(), 0);
  await context.close();
});

test('reduced motion shows the end states only', async () => {
  const { context, page, change } = await open('Finalizing', { reducedMotion: 'reduce' });
  await change('Done', { artifacts: { output: true } });
  await page.waitForFunction(() => document.querySelectorAll('#steps li.on').length === 5);
  assert.equal(await page.locator('#steps li.tick, #fairyHost.land, #state.glow').count(), 0);
  await change('Failed', { failureReason: 'internal' });
  await page.waitForSelector('#pipeline.droop');
  assert.equal(await page.locator('#fairyHost.shake').count(), 0);
  await context.close();
});

test('under reduced motion no reaction class runs an animation', async () => {
  const { context, page } = await open('AwaitingType', { reducedMotion: 'reduce' });
  const names = await page.evaluate(() => {
    const host = document.getElementById('fairyHost'), btn = document.getElementById('start'), state = document.getElementById('state');
    const out = {};
    for (const [key, el, cls] of [['land', host, 'land'], ['shake', host, 'shake'], ['perk', host, 'perk'], ['tugged', btn, 'tugged'], ['glow', state, 'glow']]) {
      el.classList.add(cls);
      out[key] = getComputedStyle(el).animationName;
      el.classList.remove(cls);
    }
    return out;
  });
  assert.deepEqual(Object.values(names), ['none', 'none', 'none', 'none', 'none']);
  await context.close();
});

// The fairy has no press action: a press on a control under her must reach the control.
test('presses go through the fairy to Start and the type select', async () => {
  const { context, page } = await open('AwaitingType');
  const patch = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().includes('/api/recordings/r1'));
  await page.route('**/api/recordings/r1', (route) => route.request().method() === 'PATCH' ? route.fulfill({ json: { ...REC, state: 'AwaitingType' } }) : route.fallback());
  for (const id of ['start', 'startType']) {
    const hit = await page.evaluate((sel) => {
      const el = document.getElementById(sel), r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const host = document.getElementById('fairyHost');
      const h = host.getBoundingClientRect();
      host.style.transform = `translate(${x - h.left - h.width / 2}px, ${y - h.top - h.height / 2}px)`;
      return document.elementFromPoint(x, y) === el;
    }, id);
    assert.equal(hit, true, `${id} is under the fairy`);
  }
  const box = await page.locator('#start').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  assert.ok(JSON.stringify((await patch).postDataJSON()).includes('"t"'));
  await context.close();
});
