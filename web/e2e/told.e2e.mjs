// Run: node web/e2e/told.e2e.mjs. The show when a recording gets ready while it is open. E2E_SHOTS=<dir> saves the proof images (invented data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until, holds } from './harness.mjs';

const REC = { id: 'r1', fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, state: 'Finalizing', title: 'Weekly sync', recordedAt: '2026-12-17T09:00:00Z', uploadedAt: '2026-12-17T09:00:00Z', attendees: ['Mara', 'Bram'], tags: [], locales: 'en-US', artifacts: { raw: true, output: false } };
const DONE = { state: 'Done', artifacts: { raw: true, corrected: true, output: true }, outputVersion: 'v1' };
const OUTPUT = '<p>The team is on track for the January release.</p><h2>Decisions</h2><ul><li>The first region goes live on 12 January.</li><li>Bram has the export ready by Thursday.</li></ul>';
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const READY = 'Done. The text is ready.';

// Two recordings. finish(...ids) makes them Done and says so over the socket, in one turn.
async function open({ viewport = SIZES[0], path = '/recording.html?id=r1', state = {}, failedViews = 0, ...options } = {}) {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  const recs = { r1: { ...REC, ...state }, r2: { ...REC, id: 'r2', title: 'Budget call', ...state } };
  let ws;
  if (process.env.E2E_SHOTS) await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no face in a proof image
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: Object.values(recs) }));
  for (const id of Object.keys(recs)) {
    await page.route(`**/api/recordings/${id}`, (route) => route.fulfill({ json: recs[id] }));
    await page.route(`**/api/recordings/${id}/**`, (route) => route.fulfill({ json: { attendees: [], asking: null, labels: [], questions: [], changes: [], doubts: [], skipped: [] } }));
    await page.route(`**/api/recordings/${id}/output-view`, async (route) => {
      await sleep(300); // a slow text: it must still be there in the first frame of the fold
      if (failedViews-- > 0) return route.fulfill({ status: 500, body: '' });
      await route.fulfill({ body: OUTPUT, contentType: 'text/html' });
    });
    await page.route(`**/api/recordings/${id}/artifacts/**`, (route) => route.fulfill({ contentType: 'text/plain', body: 'Mara: Good morning.\n' }));
  }
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  // What the page showed and said: every write of the live region, and the text in the first frame of the fold.
  await page.addInitScript(() => {
    window.__heard = [];
    window.__shows = 0;
    let told = false, say = '';
    new MutationObserver(() => {
      const now = document.getElementById('stageSay')?.textContent ?? '';
      if (now !== say) window.__heard.push(say = now);
      const next = !!document.querySelector('.told-say');
      if (next && !told) {
        window.__shows++;
        requestAnimationFrame(() => { window.__first = { text: document.getElementById('outputText').innerText, top: document.getElementById('outputText').getBoundingClientRect().top }; });
      }
      told = next;
    }).observe(document, { childList: true, subtree: true, characterData: true });
  });
  await page.goto(`${base}${path}`);
  await page.locator('.rec-view:not(.loading) #pipeline .say strong:not(:empty)').waitFor({ state: 'attached' });
  await until(async () => assert.ok(ws));
  const finish = (...ids) => ids.forEach((id) => { Object.assign(recs[id], DONE); ws.send(JSON.stringify({ type: 'state', id, state: 'Done' })); });
  return { context, page, finish };
}

const light = (page) => page.evaluate(async () => { const s = (await import('/lib/light.js')).state(); return { mood: s.mood, told: !!s.seat?.closest('.told-perch') }; });
const sheSitsAtTheTitle = (page) => holds(page, async () => { const s = (await import('/lib/light.js')).state(); return s.mood === 'done' && !!s.seat?.closest('.told-perch'); });
const still = async (page) => {
  assert.equal(await page.locator('.told-say, .told-perch, .telling, .status.told').count(), 0);
  assert.equal(await page.locator('#pipeline').isVisible(), false);
};

for (const [where, path, title] of [['its own page', '/recording.html?id=r1', '#heading'], ['the work area', '/?open=r1', '#paneTitle']]) {
  test(`Done by a live event on ${where}: mint steps, a fold, "All told." beside the title for 4 s, then home`, async () => {
    const { context, page, finish } = await open({ path });
    finish('r1');
    await page.locator('.told-say').waitFor();
    const start = Date.now();
    assert.equal(await page.locator('.told-say').textContent(), 'All told.');
    assert.equal(await page.locator(`${title} .told-perch`).count(), 1);
    assert.equal(await page.locator('#pipeline').getAttribute('data-mood'), 'done');
    assert.equal(await page.locator('#steps li.past').count(), 5);
    await sheSitsAtTheTitle(page);
    await page.locator('#pipeline').waitFor({ state: 'hidden', timeout: 2000 });
    // The text was there in the first frame, and only its place moved.
    const first = await page.evaluate(() => window.__first);
    assert.match(first.text, /on track for the January release/);
    const moved = first.top - (await page.locator('#outputText').boundingBox()).y;
    assert.ok(moved >= 0 && moved <= 20.5, `the text moved ${moved} px`);
    await page.locator('.told-say').waitFor({ state: 'detached', timeout: 8000 });
    assert.ok(Date.now() - start > 3000, 'she stayed');
    await still(page);
    await holds(page, async () => !(await import('/lib/light.js')).state().seat?.closest('.told-perch'));
    assert.deepEqual((await page.evaluate(() => window.__heard)).filter((s) => s.startsWith('Done')), [READY]);
    await context.close();
  });
}

test('the text cannot be read first: no show, the plain Done label and a still page', async () => {
  const { context, page, finish } = await open({ failedViews: 1 });
  finish('r1');
  await page.locator('#outputText h2').waitFor();
  await sleep(500);
  await still(page);
  assert.equal(await page.evaluate(() => window.__shows), 0);
  assert.equal((await light(page)).told, false);
  assert.equal(await page.locator('#stageSay').textContent(), 'Done');
  assert.equal((await page.evaluate(() => window.__heard)).includes(READY), false);
  await context.close();
});

test('a page that was scrolled past the card: the fold moves the scroll, and the show goes on', async () => {
  const { context, page, finish } = await open({ viewport: { width: 390, height: 320 } });
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  assert.ok(await page.evaluate(() => scrollY) > 0, 'the page scrolls');
  finish('r1');
  await page.locator('.told-say').waitFor();
  await page.locator('#pipeline').waitFor({ state: 'hidden', timeout: 2000 });
  await sleep(300);
  assert.equal(await page.locator('.told-say').count(), 1);
  await page.evaluate(() => scrollBy(0, scrollY ? -40 : 40)); // a scroll after the fold still skips
  await page.locator('.told-say').waitFor({ state: 'detached', timeout: 1000 });
  await context.close();
});

test('a title that fills its line: she sits at the end of her own words, inside the window', async () => {
  const { context, page, finish } = await open({ viewport: SIZES[1], state: { title: 'Quarterly planning with the whole regional sales and support organisation' } });
  // Fonts differ by machine: the title grows until a seat at its end does not fit in its line.
  await page.locator('#heading').evaluate((h1) => {
    const probe = document.createElement('span');
    probe.className = 'told-perch';
    probe.innerHTML = '<span class="perch"></span>';
    h1.append(probe);
    const fits = () => probe.firstChild.getBoundingClientRect().right <= h1.getBoundingClientRect().right;
    for (let i = 0; i < 200 && fits(); i++) h1.firstChild.data += 'i';
    probe.remove();
  });
  finish('r1');
  await sheSitsAtTheTitle(page);
  assert.equal(await page.locator('.told-say .told-perch').count(), 1);
  const seat = await page.locator('.told-perch > .perch').boundingBox();
  assert.ok(seat.x >= 0 && seat.x + seat.width <= SIZES[1].width, `the seat is at ${seat.x}`);
  await context.close();
});

test('Done at the load is a still page', async () => {
  const { context, page } = await open({ state: DONE });
  await page.locator('#outputText h2').waitFor();
  await sleep(500);
  await still(page);
  assert.equal(await page.evaluate(() => window.__shows), 0);
  assert.equal((await light(page)).told, false);
  assert.equal(await page.locator('#stageSay').textContent(), '');
  await context.close();
});

for (const [input, act] of [
  ['a scroll', (page) => page.mouse.wheel(0, 200)],
  ['a key', (page) => page.keyboard.press('Shift')],
  ['a press', (page) => page.mouse.click(5, 600)],
]) {
  test(`${input} in the first 300 ms skips the show at once`, async () => {
    const { context, page, finish } = await open();
    finish('r1');
    await page.locator('.told-say').waitFor();
    const start = Date.now();
    await act(page);
    await page.locator('.told-say').waitFor({ state: 'detached', timeout: 1000 });
    assert.ok(Date.now() - start < 1500);
    await still(page);
    await holds(page, async () => { const s = (await import('/lib/light.js')).state(); return !s.seat?.closest('.told-perch') && s.mood !== 'done'; });
    assert.match(await page.locator('#outputText').innerText(), /January/);
    await context.close();
  });
}

test('reduced motion: no fold, the line and her seat without motion', async () => {
  const { context, page, finish } = await open({ reducedMotion: 'reduce' });
  finish('r1');
  await page.locator('.told-say').waitFor();
  assert.equal(await page.locator('#pipeline').isVisible(), false);
  await sheSitsAtTheTitle(page);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await context.close();
});

test('two recordings that finish together: one show, for the open one; the other is a still page', async () => {
  const { context, page, finish } = await open({ path: '/?open=r1' });
  finish('r1', 'r2');
  await page.locator('.told-say').waitFor();
  await page.locator('.told-say').waitFor({ state: 'detached', timeout: 8000 });
  await page.getByRole('link', { name: /Budget call/ }).click();
  await page.locator('#paneTitle', { hasText: 'Budget call' }).waitFor();
  await page.locator('#paneBody #outputText h2').waitFor();
  await sleep(500);
  await still(page);
  assert.equal(await page.evaluate(() => window.__shows), 1);
  await context.close();
});

test('proof images', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const viewport of SIZES) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page, finish } = await open({ viewport, colorScheme });
      finish('r1');
      await sheSitsAtTheTitle(page);
      await sleep(1600); // she has landed
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/told-${viewport.width}-${colorScheme}.png` });
      await context.close();
    }
  }
});
