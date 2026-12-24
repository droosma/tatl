// Run: node web/e2e/progress.e2e.mjs. The work in progress and what went wrong. E2E_SHOTS=<dir> saves the proof images (invented data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const REC = { id: 'p1', fileName: 'design.m4a', contentType: 'audio/mp4', sizeBytes: 1024, state: 'Transcribing', title: 'Design critique', recordedAt: '2026-12-01T10:00:00Z', attendees: ['Tess', 'Jonas'], tags: [], locales: 'en-US', artifacts: {} };
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 800 }];
const SETTINGS = { label: 'Open Settings', href: '/settings.html' };
const NAMES = ['Listen', 'Write it down', 'Correct', 'Who is who', 'Write it up'];
// state -> [present step 1..5 or null, retry label, other buttons, reason text]
const CASES = {
  Uploaded: [1], Queued: [1], Converting: [1], Transcribing: [2], Correcting: [3], Writing: [5], Finalizing: [5],
  AwaitingType: [5, null, ['Start']],
  Failed: [null, 'Try again', [], 'The server cannot find ffmpeg', { failureReason: 'ffmpeg-missing' }],
  BlockedAuth: [null, 'Try again', [], 'I need a Claude token', { failureReason: 'claude-not-configured' }],
  BlockedQuota: [null, 'Try now', [], 'Paused', { failureReason: 'claude-quota' }],
};

const open = async (rec, { viewport = SIZES[0], types = [{ id: 't1', name: 'Minutes' }], reduced = false, colorScheme = 'light' } = {}) => {
  const context = await browser.newContext({ colorScheme, viewport, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const page = await context.newPage();
  const box = { current: { ...REC, ...rec } };
  let ws;
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/p1', (route) => route.fulfill({ json: box.current }));
  await page.route('**/api/recordings/p1/**', (route) => route.fulfill({ json: { attendees: [], asking: null, labels: [], questions: [], changes: [], skipped: [] } }));
  await page.route('**/api/types', (route) => route.fulfill({ json: types }));
  await page.goto(`${base}/recording.html?id=p1`);
  await page.waitForSelector('#fairyHost svg', { state: 'attached' }); // a notice hides her drawing
  const change = (next) => { box.current = { ...box.current, ...next }; ws.send(JSON.stringify({ type: 'state', id: 'p1', state: box.current.state })); };
  return { context, page, change };
};

const visibleButtons = (page) => page.locator('#pipeline button:visible, #pipeline a:visible');
// Nothing may lie above a button: the element at the middle of each one is the button itself.
const topmost = (page) => page.evaluate(() => [...document.querySelectorAll('#pipeline button, #pipeline a[href]')].filter((b) => b.offsetParent).map((b) => {
  const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return b === hit || b.contains(hit);
}));

for (const [state, [step, retry, buttons = [], reason, extra]] of Object.entries(CASES)) {
  for (const viewport of SIZES) {
    test(`${state} at ${viewport.width} px: line, steps and buttons`, async () => {
      const { context, page } = await open({ state, ...extra }, { viewport });
      await page.locator(reason ? '#pipeline.halted' : '#pipeline.big').waitFor();
      const lis = page.locator('#steps li');
      if (step) {
        assert.deepEqual(await lis.allTextContents(), NAMES);
        assert.equal(await page.getAttribute('#steps', 'aria-label'), `Step ${step} of 5, ${NAMES[step - 1]}`);
        assert.equal(await page.locator('#steps li.now').count(), 1);
        assert.equal(await lis.nth(step - 1).getAttribute('class'), 'on now');
        assert.equal(await page.locator('#steps li.on').count(), step);
      } else assert.equal(await page.locator('#steps').isVisible(), false);
      assert.equal(await page.locator('#leave').isVisible(), state !== 'AwaitingType' && !reason);
      if (!reason) assert.equal(await page.textContent('#leave'), 'You can leave. I call you when I need you.');
      if (reason) {
        assert.equal(await page.textContent('#haltTitle'), reason);
        assert.equal(await page.locator('#tattle').isVisible(), false); // the notice has its own words
        assert.equal(await page.getByRole('button', { name: retry }).isVisible(), true);
      } else assert.equal(await page.locator('#retry').isVisible(), false);
      for (const name of buttons) assert.equal(await page.getByRole('button', { name }).isVisible(), true);
      // Controls are 44 px high and no fairy covers them.
      for (const b of await visibleButtons(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) assert.ok(b >= 44, `button height ${b}`);
      assert.ok((await topmost(page)).every(Boolean));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await context.close();
    });
  }
}

test('the Settings link shows for a missing token, and Accept it as it is works', async () => {
  const a = await open({ state: 'BlockedAuth', failureReason: 'claude-not-configured' });
  assert.equal(await a.page.getByRole('link', { name: SETTINGS.label }).getAttribute('href'), SETTINGS.href);
  await a.context.close();
  const { context, page } = await open({ state: 'Failed', failureReason: 'speech-truncated', failureDetail: 0.4 });
  const posts = [];
  await page.route('**/api/recordings/p1/accept-transcript', (route) => { posts.push('accept'); route.fulfill({ status: 200, body: '' }); });
  await page.getByText('Speech covers 40% of the recording.').waitFor();
  const accepted = page.waitForResponse('**/accept-transcript'); // the handler has run by then, and the wait has a time limit
  await page.getByRole('button', { name: 'Accept it as it is' }).click();
  await accepted;
  assert.deepEqual(posts, ['accept']);
  await context.close();
});

test('Retry asks first where it asks today', async () => {
  const { context, page } = await open({ state: 'Failed', failureReason: 'speech-truncated', failureDetail: 0.4 });
  const posts = [];
  await page.route('**/api/recordings/p1/retry', (route) => { posts.push(1); route.fulfill({ status: 200, body: '' }); });
  await page.getByRole('button', { name: 'Transcribe again (this calls Azure again)' }).click();
  await page.getByRole('group', { name: 'This calls Azure again and costs money. Go on?' }).waitFor();
  assert.deepEqual(posts, []);
  await context.close();
});

test('the writing line of a type shows while Tatl writes', async () => {
  const { context, page } = await open({ state: 'Writing', writingLine: 'Weighing the decisions…' });
  assert.equal(await page.textContent('#state'), 'Weighing the decisions…');
  await context.close();
});

test('one type is chosen already; several are chosen by the owner', async () => {
  const one = await open({ state: 'AwaitingType' });
  await one.page.locator('#startTypes .type-chip[aria-pressed="true"]').waitFor();
  assert.equal(await one.page.locator('#start').isDisabled(), false);
  await one.context.close();
  const { context, page } = await open({ state: 'AwaitingType' }, { types: ['Minutes', 'Interview', 'Notes'].map((name, i) => ({ id: 't' + i, name })) });
  await page.locator('#startTypes .type-chip').nth(2).waitFor();
  assert.equal(await page.locator('#startTypes .type-chip').count(), 3);
  assert.equal(await page.locator('#start').isDisabled(), true);
  await page.locator('#startTypes .type-chip').nth(1).click();
  assert.equal(await page.locator('#start').isDisabled(), false);
  assert.equal(await page.getAttribute('#startTypes .type-chip >> nth=1', 'aria-pressed'), 'true');
  await context.close();
});

test('the files can be read during the work', async () => {
  const { context, page } = await open({ state: 'Correcting', artifacts: { raw: true, corrected: true } });
  await page.getByRole('link', { name: 'Transcript, as I heard it' }).waitFor();
  assert.equal(await page.locator('#pipeline').isVisible(), true);
  // The transcript is the Word for word tab; it opens during the work, below the status card.
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.locator('#corrections').waitFor();
  const [card, part] = await page.evaluate(() => ['#pipeline', '#corrections'].map((q) => document.querySelector(q).getBoundingClientRect()).map((r) => [r.top, r.bottom]));
  assert.ok(part[0] >= card[1] - 1, 'the transcript part lies below the status card');
  await context.close();
});

test('a live change from working to AwaitingSpeakers swaps the view without a reload', async () => {
  const { context, page, change } = await open({ state: 'Correcting' });
  await page.evaluate(() => { window.__same = true; });
  change({ state: 'AwaitingSpeakers' });
  await page.locator('#speakers').waitFor();
  assert.equal(await page.locator('#pipeline').isVisible(), false, 'the voices have no status card above them');
  assert.equal(await page.evaluate(() => window.__same), true);
  await context.close();
});

test('reduced motion: nothing moves', async () => {
  const { context, page } = await open({ state: 'Transcribing' }, { reduced: true });
  const names = await page.evaluate(() => ['#pipeline .fairy', '#pipeline .fairy .wing-up', '#steps li.now .bar'].map((s) => getComputedStyle(document.querySelector(s)).animationName));
  assert.deepEqual(names, ['none', 'none', 'none']);
  assert.equal(await page.locator('#pipeline canvas.dust').count(), 0);
  await context.close();
});

test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const shot = async (rec, name, options) => {
    const { context, page } = await open(rec, options);
    await page.locator('#pipeline:is(.big, .halted)').waitFor();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
    await context.close();
  };
  await shot({ state: 'Correcting' }, 'progress-working-1440-light');
  await shot({ state: 'BlockedAuth', failureReason: 'claude-not-configured' }, 'progress-blocked-dark', { colorScheme: 'dark' });
  await shot({ state: 'Failed', failureReason: 'ffmpeg-failed' }, 'progress-failed-390', { viewport: SIZES[1] });
  await shot({ state: 'AwaitingType' }, 'progress-type-choice', { types: ['Minutes', 'Interview', 'Notes'].map((name, i) => ({ id: 't' + i, name })) });
});
