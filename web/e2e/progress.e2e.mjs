// Run: node web/e2e/progress.e2e.mjs. The work in progress and what went wrong. E2E_SHOTS=<dir> saves the proof images (invented data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until } from './harness.mjs';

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
  if (process.env.E2E_SHOTS) await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no face in a proof image
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/p1', (route) => route.fulfill({ json: box.current }));
  await page.route('**/api/recordings/p1/**', (route) => route.fulfill({ json: { attendees: [], asking: null, labels: [], questions: [], changes: [], skipped: [] } }));
  await page.route('**/api/types', (route) => route.fulfill({ json: types }));
  await page.route('**/api/recordings/p1/artifacts/**', (route) => route.fulfill({ contentType: 'text/plain', body: 'Speaker 1: Shall we start with the sketches?\nSpeaker 2: Yes, the second one first.\n' }));
  await page.goto(`${base}/recording.html?id=p1`);
  await page.locator('#pipeline .say strong:not(:empty)').waitFor({ state: 'attached' }); // a notice hides the words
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
      const staged = !!step && state !== 'AwaitingType';
      if (staged) {
        const lis = page.locator('#steps li');
        assert.deepEqual(await lis.allTextContents(), NAMES);
        assert.equal(await page.getAttribute('#steps', 'aria-label'), `Step ${step} of 5, ${NAMES[step - 1]}`);
        assert.equal(await page.locator('#steps li.now').count(), 1);
        assert.equal(await lis.nth(step - 1).getAttribute('class'), 'now');
        assert.equal(await page.locator('#steps li.past').count(), step - 1);
        // On a phone only the present step is named, under the line.
        assert.equal(await page.locator('#stepNow').isVisible(), viewport.width < 700);
        assert.equal(await page.textContent('#stepNow'), `${step} of 5 \u00b7 ${NAMES[step - 1]}`);
      } else assert.equal(await page.locator('#steps').isVisible(), false);
      assert.equal(await page.locator('#leave').isVisible(), staged);
      if (staged) assert.equal(await page.textContent('#leave'), 'You can leave. I keep working.');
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
  assert.equal(await page.textContent('#tattle'), 'Weighing the decisions…');
  assert.equal(await page.textContent('#state'), 'Writing', 'the card says the line once');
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

// Her seat, mood and place, as the one fairy of the page reports them.
const her = (page) => page.evaluate(async () => {
  const s = (await import('/lib/light.js')).state();
  return { mood: s.mood, step: s.seat?.closest('.step-seat') ? [...document.querySelectorAll('.step-seat')].indexOf(s.seat.closest('.step-seat')) + 1 : null, size: s.size, seat: s.seat?.id ?? '' };
});
const endless = (page) => page.evaluate(() => document.getAnimations().filter((a) => a.effect.getTiming().iterations === Infinity).map((a) => a.animationName ?? a.transitionProperty));
// Every text the live region of the stage gets, in order.
const listen = (page) => page.evaluate(() => {
  const region = document.getElementById('stageSay');
  window.__heard = [region.textContent];
  new MutationObserver(() => window.__heard.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
});

test('each step by live events: the step, her seat and her color change together, one message per step, then the stage is gone', async () => {
  const { context, page, change } = await open({ state: 'Queued' });
  await listen(page);
  const at = async (state, step, mood) => {
    change({ state });
    const label = state === 'Queued' ? 'Queued' : state === 'Finalizing' ? 'Writing it up' : state;
    await page.locator('#state', { hasText: label }).waitFor({ state: 'attached' });
    await page.waitForFunction(async ([step, mood]) => {
      const s = (await import('/lib/light.js')).state();
      const li = [...document.querySelectorAll('#steps li')].findIndex((l) => l.className === 'now');
      return li === step - 1 && s.mood === mood && s.seat === document.querySelectorAll('.step-seat .perch')[step - 1] && document.getElementById('pipeline').dataset.mood === mood;
    }, [step, mood]);
    assert.deepEqual(await endless(page), [], state);
  };
  await at('Queued', 1, 'listen');
  await page.waitForFunction(async () => (await import('/lib/light.js')).state().size === 88);
  await at('Converting', 1, 'listen');
  await at('Transcribing', 2, 'listen');
  await at('Correcting', 3, 'think');
  await at('Writing', 5, 'think');
  await at('Finalizing', 5, 'think');
  change({ state: 'Done', artifacts: { output: true } });
  await page.locator('#pipeline').waitFor({ state: 'hidden' });
  await page.waitForFunction(async () => !(await import('/lib/light.js')).state().seat?.closest('#pipeline'));
  assert.equal(await page.locator('#line').isVisible(), false, 'the stage is gone at Done');
  assert.deepEqual(await page.evaluate(() => window.__heard), ['Step 1 of 5: Listen', 'Step 2 of 5: Write it down', 'Step 3 of 5: Correct', 'Step 5 of 5: Write it up', 'Done']);
  assert.equal(await page.getAttribute('#pipeline', 'aria-live'), null, 'the card itself says nothing');
  await context.close();
});

test('after 20 s without news her light rests; news wakes it', async () => {
  const context = await browser.newContext({ viewport: SIZES[0] });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  let current = { ...REC };
  let ws;
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/p1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/recording.html?id=p1`);
  const mood = (m) => until(async () => { await page.clock.runFor(100); assert.equal((await her(page)).mood, m); });
  await mood('listen');
  await page.clock.runFor(21000);
  await mood('rest');
  assert.equal((await her(page)).step, 2, 'she stays on her step');
  current = { ...REC, state: 'Correcting' };
  ws.send(JSON.stringify({ type: 'state', id: 'p1', state: 'Correcting' }));
  await mood('think');
  await context.close();
});

test('Word for word stands under the stage once there is a transcript, Details before that', async () => {
  const before = await open({ state: 'Transcribing' });
  await before.page.locator('#form').waitFor();
  assert.equal(await before.page.getByRole('tab', { name: 'Word for word' }).isVisible(), false);
  await before.context.close();
  const { context, page, change } = await open({ state: 'Correcting', artifacts: { raw: true } });
  await page.locator('#corrections').waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Word for word' }).getAttribute('aria-selected'), 'true');
  // The owner's choice stays.
  await page.getByRole('tab', { name: 'Details' }).click();
  change({ state: 'Writing' });
  await page.locator('#steps li.now', { hasText: 'Write it up' }).waitFor({ state: 'attached' });
  assert.equal(await page.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected'), 'true');
  await context.close();
});

// An upload of this device on a phone. Three chunks: the first two arrive, the third stays on its way until send().
const upload = async ({ sync = true } = {}) => {
  const context = await browser.newContext({ viewport: SIZES[1], serviceWorkers: 'block' });
  if (!sync) await context.addInitScript(() => { delete window.SyncManager; });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.goto(`${base}/`);
  assert.equal(await page.evaluate(() => 'SyncManager' in window), sync);
  let chunks = 0, send;
  const sent = new Promise((resolve) => { send = resolve; });
  await page.route('**/api/uploads/*', async (route) => {
    if (route.request().method() === 'PATCH' && ++chunks >= 3) await sent;
    await route.continue();
  });
  const localId = await page.evaluate(async () => (await import('/lib/outbox.js')).addToOutbox(new File([new Uint8Array(12 * 1024 * 1024)], 'a.m4a', { type: 'audio/mp4' })));
  await page.goto(`${base}/recording.html?local=${localId}`);
  await page.locator('#uploadText', { hasText: /Uploading [1-9]\d?%/ }).waitFor();
  return { context, page, send };
};

test('an upload fills the first step with the percentage', async () => {
  const { context, page } = await upload();
  const { part, value, text } = await page.evaluate(() => ({ part: Number(document.querySelector('#steps li.now').style.getPropertyValue('--part')), value: document.getElementById('progress').value, text: document.getElementById('uploadText').textContent }));
  assert.equal(text, `Uploading ${value}%`);
  assert.equal(Math.round(part * 100), value);
  assert.equal(await page.locator('#steps li').first().getAttribute('class'), 'now');
  assert.equal(await page.textContent('#stageSay'), 'Step 1 of 5: Listen', 'the percentage is not announced');
  assert.equal(await page.textContent('#leave'), 'You can leave. I keep working.');
  assert.equal((await her(page)).step, 1);
  await context.close();
});

test('without background sync an upload asks to keep Tatl open', async () => {
  const { context, page } = await upload({ sync: false });
  assert.equal(await page.locator('#leave').isVisible(), true);
  assert.equal(await page.textContent('#leave'), 'Keep Tatl open until the upload is done.');
  await context.close();
});

for (const [state, label] of [['AwaitingDetails', 'Waiting for details'], ['AwaitingType', 'Waiting for a type']]) {
  test(`an upload that ends in ${state} says so`, async () => {
    const { context, page, send } = await upload();
    await page.route(/\/api\/recordings\/[^/]+$/, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...await res.json(), state } });
    });
    await listen(page);
    send();
    await page.locator('#stageSay', { hasText: label }).waitFor({ state: 'attached' });
    assert.deepEqual(await page.evaluate(() => window.__heard), ['Step 1 of 5: Listen', label]);
    assert.equal(await page.locator('#line').isVisible(), false);
    await context.close();
  });
}

test('reduced motion: nothing moves', async () => {
  const { context, page } = await open({ state: 'Transcribing' }, { reduced: true });
  await page.waitForFunction(async () => (await import('/lib/light.js')).state().mood === 'listen');
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().resting), true);
  await context.close();
});

test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const shot = async (rec, name, options) => {
    const { context, page } = await open(rec, options);
    await page.locator('#pipeline:is(.big, .halted)').waitFor();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
    await context.close();
  };
  for (const [state, name] of [['Transcribing', 'listening'], ['Writing', 'writing']]) {
    for (const viewport of [SIZES[0], { width: 390, height: 844 }]) {
      for (const colorScheme of ['light', 'dark']) {
        const { context, page } = await open({ state, artifacts: state === 'Writing' ? { raw: true } : {} }, { viewport, colorScheme });
        await page.waitForFunction(async () => { const s = (await import('/lib/light.js')).state(); return s.size === 88 && s.resting !== undefined && !!s.seat?.closest('.step-seat'); });
        await sleep(2500); // she has landed
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${viewport.width}-${colorScheme}.png` });
        await context.close();
      }
    }
  }
  await shot({ state: 'BlockedAuth', failureReason: 'claude-not-configured' }, 'progress-blocked-dark', { colorScheme: 'dark' });
  await shot({ state: 'Failed', failureReason: 'ffmpeg-failed' }, 'progress-failed-390', { viewport: SIZES[1] });
  await shot({ state: 'AwaitingType' }, 'progress-type-choice', { types: ['Minutes', 'Interview', 'Notes'].map((name, i) => ({ id: 't' + i, name })) });
});
