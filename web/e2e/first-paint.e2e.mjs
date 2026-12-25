// Run: npm run e2e --prefix web. The recording page shows the head at once, the sections in one step, and no part pops in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const REC = { fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, failureReason: null, title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann', 'Bob'], tags: ['weekly'], locales: 'en-US' };
const DONE = { ...REC, id: 'd1', state: 'Done', artifacts: { raw: true, corrected: true, output: true } };
const ASKING = { ...REC, id: 'a1', state: 'AwaitingAnswers', artifacts: { raw: true, corrected: true, output: false } };
const SPEAKING = { ...REC, id: 'p1', state: 'AwaitingSpeakers', artifacts: { raw: true, corrected: true, output: false } };
const CORRECTIONS = { changes: [1, 2, 3, 4].map((line) => ({ line, before: 'Tatle', after: 'Tatl', claudeAfter: 'Tatl', edit: null })), skipped: [] };
const QUESTIONS = { questions: [{ text: 'Who owns the task?', context: [] }, { text: 'What is the budget?', context: [] }] };
const SPEAKERS = { attendees: ['Ann', 'Bob'], asking: null, labels: [{ label: 'Guest-1', proposal: null, saved: null, hasMore: false, excerpts: [{ label: 'Guest-1', line: 2, context: [{ line: 2, label: 'Guest-1', text: 'hello all' }] }] }] };
const RECORDS = { d1: DONE, a1: ASKING, p1: SPEAKING };
const PARTS = { d1: { corrections: CORRECTIONS, 'artifacts/transcript.corrected.txt': 'Ann: Tatl one\nBob: Tatl two\nAnn: Tatl three\nBob: Tatl four\n' }, a1: { questions: QUESTIONS, 'artifacts/transcript.corrected.txt': 'Ann: hello\nBob: world\n' }, p1: { speakers: SPEAKERS } };

// Every API answer is delayed by its own time between 50 and 400 ms. `delays` sets one part to another time, or to a
// promise that holds its answer.
async function open(id, { delays = {}, log = [] } = {}) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } }); // below the 1024 px work area: a click goes to the recording page
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.addInitScript(() => {
    window.__shift = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  const answer = (name, ms, body) => page.route(`**/api/recordings/${id}${name ? '/' + name : ''}`, async (route) => {
    log.push([`start ${name || 'recording'}`, Date.now()]);
    const delay = delays[name] ?? ms;
    await (typeof delay === 'number' ? sleep(delay) : delay);
    log.push([`end ${name || 'recording'}`, Date.now()]);
    await route.fulfill(typeof body === 'string' ? { body } : { json: body });
  });
  await answer('', 400, RECORDS[id]);
  let ms = 60;
  for (const [name, body] of Object.entries(PARTS[id])) await answer(name, (ms += 90), body);
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  await page.route('**/.auth/me', async (route) => { log.push(['start me', Date.now()]); await sleep(delays.me ?? 250); log.push(['end me', Date.now()]); await route.continue(); });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [RECORDS[id]] }));
  return { page, context };
}

const SECTIONS = { d1: '#read', a1: '#questions', p1: '#speakers' };

for (const id of ['d1', 'a1', 'p1']) {
  test(`${id}: the sections show in one step and the layout moves at most 0.02`, async () => {
    const { page, context } = await open(id);
    await page.goto(base + '/');
    await page.locator('a.row').first().click();
    await page.locator('#heading', { hasText: 'Weekly sync' }).waitFor();
    // The head is there before the recording request ends (300 ms).
    assert.notEqual(await page.textContent('#when'), '', 'date from the list');
    await page.locator(SECTIONS[id]).waitFor({ state: 'visible' });
    const seen = await page.evaluate((sel) => ({ pipeline: getComputedStyle(document.getElementById('pipeline')).display !== 'none', section: !document.querySelector(sel).hidden, pending: !!document.querySelector('.card.pending, #speakers.pending') }), SECTIONS[id]);
    assert.deepEqual(seen, { pipeline: false, section: true, pending: false }, 'the part and its status show together, with its data'); // a finished recording, the voices and the questions have no status card
    await sleep(300);
    const shift = await page.evaluate(() => window.__shift);
    console.log(`layout-shift ${id}: ${shift.toFixed(4)}`);
    assert.ok(shift <= 0.02, `layout shift ${shift}`);
    await context.close();
  });
}

test('the title shows before the recording request ends, and a direct link shows the placeholder', async () => {
  const log = [];
  const { page, context } = await open('d1', { log, delays: { '': 1200 } });
  await page.goto(base + '/');
  await sleep(500); // /.auth/me has named the user: only then does the list keep anything
  await page.locator('a.row').first().click();
  await page.locator('#heading', { hasText: 'Weekly sync' }).waitFor();
  if (process.env.E2E_SHOTS) { await sleep(200); await page.screenshot({ path: `${process.env.E2E_SHOTS}/click-wait-1280.png` }); }
  assert.ok(!log.some(([n]) => n === 'end recording'), 'the recording request is still open');
  await page.goto(base + '/recording.html?id=d1'); // direct: no peek
  assert.equal(await page.textContent('#heading'), 'Recording');
  await page.locator('.skeleton').waitFor({ state: 'visible' });
  await page.locator('#heading', { hasText: 'Weekly sync' }).waitFor();
  await page.reload();
  await page.locator('#heading', { hasText: 'Weekly sync' }).waitFor();
  await context.close();
});

test('the recording request starts before the sign-in answer', async () => {
  const log = [];
  const { page, context } = await open('d1', { log });
  await page.goto(base + '/recording.html?id=d1');
  await page.locator('#heading', { hasText: 'Weekly sync' }).waitFor();
  const at = (n) => log.find(([x]) => x === n)[1];
  assert.ok(at('start recording') <= at('end me'), 'recording request before the answer of /.auth/me');
  await context.close();
});

// The time from the navigation until the sections of d1 show.
async function timeToRead(page) {
  const t0 = Date.now();
  await page.goto(base + '/recording.html?id=d1');
  await page.locator('#read').waitFor({ state: 'visible', timeout: 15000 });
  return Date.now() - t0;
}

test('one late part: the rest shows without it and the late part moves nothing above it', async () => {
  const plain = await open('d1');
  const usual = await timeToRead(plain.page);
  await plain.context.close();

  // The late part gets its answer only after the rest shows: a page that waits for it never shows the rest.
  let answerLatePart;
  const held = new Promise((r) => { answerLatePart = r; });
  const log = [];
  const { page, context } = await open('d1', { log, delays: { corrections: held } });
  const time = await timeToRead(page);
  assert.ok(log.some(([n]) => n === 'start corrections') && !log.some(([n]) => n === 'end corrections'), 'the rest shows while the late part is out');
  // The first paint waits at most 800 ms for a part. The page without the delay gives the speed of this machine.
  assert.ok(time - usual < 1500, `the late part costs ${time - usual} ms (${time} ms, without the delay ${usual} ms)`);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  const top = () => page.evaluate(() => ['heading', 'read', 'corrections'].map((i) => document.getElementById(i).getBoundingClientRect().top));
  const before = await top();
  answerLatePart();
  await page.waitForFunction(() => document.querySelector('#lines .wline'), null, { timeout: 15000 });
  const after = await top();
  assert.deepEqual(after, before, 'nothing above the late part moved');
  await context.close();
});

test('a 404 shows its message and a 401 goes to sign-in', async () => {
  const { page, context } = await open('d1');
  await page.route('**/api/recordings/gone', (route) => route.fulfill({ status: 404, json: {} }));
  await page.goto(base + '/recording.html?id=gone');
  await page.locator('.load-fail', { hasText: 'This recording is not here.' }).waitFor();
  await page.unroute('**/.auth/me');
  await page.route('**/.auth/me', (route) => route.fulfill({ status: 401, body: '' }));
  await page.route('**/.auth/login/**', (route) => route.fulfill({ body: 'login' }));
  await page.goto(base + '/recording.html?id=d1');
  await page.waitForURL(/\/\.auth\/login\/github/);
  await context.close();
});

test('the placeholder shows after 200 ms and keeps the space', { skip: !process.env.E2E_SHOTS }, async () => {
  const { page, context } = await open('d1', { delays: { '': 3000 } });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(base + '/recording.html?id=d1');
  await sleep(500);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/placeholder-phone-dark.png` });
  await context.close();
});

// The list keeps titles for the way back. They belong to one user and never show before /.auth/me names that user.
const MANY = Array.from({ length: 40 }, (_, n) => ({ ...DONE, id: `m${n}`, title: `Invented talk ${n}`, uploadedAt: `2026-11-${String(28 - (n % 28)).padStart(2, '0')}T10:00:00Z`, recordedAt: null }));
async function openList(delayList = 0) {
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', async (route) => {
    try {
      await sleep(delayList); // like the server: no list without the sign-in cookie
      await ((await context.cookies()).length ? route.fulfill({ json: MANY }) : route.fulfill({ status: 401, body: '' }));
    } catch { /* the test ended while the answer was out */ }
  });
  await page.route(/\/api\/recordings\/m\d+$/, (route) => route.fulfill({ json: DONE }));
  await page.route(/\/api\/recordings\/m\d+\/corrections$/, (route) => route.fulfill({ json: CORRECTIONS }));
  return { page, context };
}

test('sign out from the recording page leaves no title on the list page', async () => {
  const { page, context } = await openList();
  await page.goto(base + '/?tag=weekly');
  await page.locator('a.row').first().click();
  await page.locator('#heading', { hasText: 'Invented talk' }).waitFor();
  assert.ok(await page.evaluate(() => sessionStorage.getItem('tatl.list')), 'the list is kept');
  await page.locator('details.profile > summary').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(base + '/');
  await page.getByRole('link', { name: 'Sign in with GitHub' }).waitFor();
  assert.deepEqual(await page.evaluate(() => [sessionStorage.getItem('tatl.list'), sessionStorage.getItem('tatl.peek'), document.querySelectorAll('a.row').length]), [null, null, 0]);
  await context.close();
});

test('another user id gives no kept list and no kept head', async () => {
  const { page, context } = await openList(1500);
  await page.goto(base + '/');
  await page.evaluate((rows) => {
    sessionStorage.setItem('tatl.list', JSON.stringify({ user: 'github:999', records: rows, y: 0 }));
    sessionStorage.setItem('tatl.peek', JSON.stringify({ user: 'github:999', id: 'm1', title: 'Secret title', at: '2026-12-01T10:00:00Z', state: 'Done' }));
  }, MANY);
  await page.goto(base + '/');
  await sleep(700); // /.auth/me has answered, the list answer is still out
  assert.equal(await page.locator('a.row').count(), 0, 'no kept list for another user');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('tatl.list')), null);
  await page.goto(base + '/recording.html?id=m1');
  await page.locator('#read').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.body.classList.contains('peeked')), false, 'no kept head for another user');
  await context.close();
});

test('back from a recording shows the kept list at the same scroll position and filters, and the fresh answer moves nothing', async () => {
  const { page, context } = await openList(1500);
  await page.goto(base + '/?tag=weekly');
  await page.locator('a.row').nth(5).waitFor();
  await page.evaluate(() => scrollTo(0, 400));
  const y = await page.evaluate(() => scrollY);
  assert.ok(y > 300, 'the list scrolls');
  const target = page.locator('a.row').nth(12);
  await target.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const y2 = await page.evaluate(() => scrollY);
  await target.click();
  await page.locator('#read').waitFor({ state: 'visible' });
  await page.goBack();
  await page.locator('a.row').first().waitFor({ timeout: 1200 }); // before the 1.5 s list answer
  const kept = await page.evaluate(() => ({ y: scrollY, search: location.search }));
  assert.ok(Math.abs(kept.y - y2) <= 2, `scroll ${kept.y} vs ${y2}`);
  assert.equal(kept.search, '?tag=weekly');
  await sleep(1500); // the fresh answer arrives
  assert.ok(Math.abs((await page.evaluate(() => scrollY)) - y2) <= 2, 'the fresh answer does not move the scroll');
  assert.equal(await page.evaluate(() => location.search), '?tag=weekly');
  await context.close();
});

// E2E_SHOTS=<dir>: frames of a click on a Done row with delayed answers, for the PR proof GIF.
test('frames of the click', { skip: !process.env.E2E_SHOTS }, async () => {
  const { page, context } = await open('d1');
  await page.goto(base + '/');
  await sleep(500);
  await page.locator('a.row').first().waitFor();
  const frames = [];
  const shoot = async () => { frames.push(await page.screenshot()); };
  const run = (async () => { for (let i = 0; i < 22; i++) { await shoot(); await sleep(60); } })();
  await sleep(200);
  await page.locator('a.row').first().click();
  await run;
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(`${process.env.E2E_SHOTS}/frames`, { recursive: true });
  frames.forEach((f, i) => writeFileSync(`${process.env.E2E_SHOTS}/frames/${String(i).padStart(2, '0')}.png`, f));
  await context.close();
});
