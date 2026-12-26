// Run: node web/e2e/progress.e2e.mjs. The work in progress and what went wrong. E2E_SHOTS=<dir> saves the proof images (invented data).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until, holds } from './harness.mjs';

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

const open = async (rec, { viewport = SIZES[0], types = [{ id: 't1', name: 'Minutes' }], reduced = false, colorScheme = 'light', init } = {}) => {
  const context = await browser.newContext({ colorScheme, viewport, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  if (init) await context.addInitScript(init);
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
  await one.page.locator('#startTypes .type-row[aria-checked="true"]').waitFor();
  assert.equal(await one.page.locator('#start').isDisabled(), false);
  await one.context.close();
  const { context, page } = await open({ state: 'AwaitingType' }, { types: ['Minutes', 'Interview', 'Notes'].map((name, i) => ({ id: 't' + i, name })) });
  await page.locator('#startTypes .type-row').nth(2).waitFor();
  assert.equal(await page.locator('#startTypes .type-row').count(), 3);
  assert.equal(await page.locator('#start').isDisabled(), true);
  await page.locator('#startTypes .type-row').nth(1).click();
  assert.equal(await page.locator('#start').isDisabled(), false);
  assert.equal(await page.getAttribute('#startTypes .type-row >> nth=1', 'aria-checked'), 'true');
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
    await holds(page, async ([step, mood]) => {
      const s = (await import('/lib/light.js')).state();
      const li = [...document.querySelectorAll('#steps li')].findIndex((l) => l.className === 'now');
      const writes = ['Writing', 'Writing it up'].includes(document.getElementById('state').textContent); // she is in the picture of the text then
      const there = writes ? !!s.seat?.closest('.coming') : s.seat === document.querySelectorAll('.step-seat .perch')[step - 1];
      return li === step - 1 && s.mood === mood && there && document.getElementById('pipeline').dataset.mood === mood;
    }, [step, mood]);
    assert.deepEqual(await endless(page), [], state);
  };
  await at('Queued', 1, 'listen');
  await holds(page, async () => (await import('/lib/light.js')).state().size === 88);
  await at('Converting', 1, 'listen');
  await at('Transcribing', 2, 'listen');
  await at('Correcting', 3, 'think');
  await at('Writing', 5, 'think');
  await at('Finalizing', 5, 'think');
  change({ state: 'Done', artifacts: { output: true } });
  await page.locator('#pipeline').waitFor({ state: 'hidden' });
  await holds(page, async () => !(await import('/lib/light.js')).state().seat?.closest('#pipeline'));
  assert.equal(await page.locator('#line').isVisible(), false, 'the stage is gone at Done');
  assert.deepEqual(await page.evaluate(() => window.__heard), ['Step 1 of 5: Listen', 'Step 2 of 5: Write it down', 'Step 3 of 5: Correct', 'Step 5 of 5: Write it up', 'Done. The text is ready.']);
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
    await page.unrouteAll({ behavior: 'ignoreErrors' }); // a poll can still be in the routed fetch
    await context.close();
  });
}

test('a live change from working to questions says it once, and there is no card', async () => {
  const { context, page, change } = await open({ state: 'Correcting' });
  await listen(page);
  change({ state: 'AwaitingAnswers' });
  await page.locator('#pipeline').waitFor({ state: 'hidden' });
  change({ state: 'AwaitingAnswers' }); // a second message with the same state
  await sleep(500);
  assert.deepEqual(await page.evaluate(() => window.__heard.filter((t) => t === 'Waiting for your answers')), ['Waiting for your answers']);
  await context.close();
});

const watchMotion = () => {
  const seen = new Map();
  const look = () => {
    for (const a of document.getAnimations()) {
      const { activeDuration, delay } = a.effect.getComputedTiming();
      if (!activeDuration) continue;
      const { target: e, pseudoElement } = a.effect;
      const what = `${a.animationName ?? a.transitionProperty ?? (a.id || 'script animation')} on ${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${[...e.classList].map((c) => `.${c}`).join('')}${pseudoElement ?? ''}, ${activeDuration} ms after ${delay} ms`;
      if (!seen.has(what)) seen.set(what, `${what}, ${a.playState}`);
    }
    return [...seen.values()];
  };
  const everyFrame = () => { look(); requestAnimationFrame(everyFrame); };
  everyFrame();
  window.__moved = look;
};

test('reduced motion: nothing moves', async () => {
  const { context, page } = await open({ state: 'Transcribing' }, { reduced: true, init: watchMotion });
  await holds(page, async () => (await import('/lib/light.js')).state().mood === 'listen');
  await page.locator('body:not(.booting)').waitFor();
  const moved = await page.evaluate(() => window.__moved());
  assert.deepEqual(moved, [], `moves with reduced motion: ${moved.join('; ')}`);
  assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().resting), true);
  await context.close();
});

// The picture of the text under the stage.
const MEETING = { id: 't1', name: 'Meeting', instructions: '## Expected Output Format\n## Summary\n## Decisions\n## Action items\n' };
const QUESTIONS = [['Who runs the regression test?', 'Hendriks'], ['Which budget is meant?', 'The design budget'], ['What ships first?', 'The phone screen']]
  .map(([text, option], i) => ({ id: `q${i + 1}`, text, options: [option], lines: [] }));
const ANSWERS = QUESTIONS.map((q) => q.options[0]);

// Opens a recording with three questions, answers them all and asks for the final version.
const answerAll = async (options) => {
  const view = await open({ state: 'AwaitingAnswers', typeId: 't1' }, { types: [MEETING], ...options });
  const { page, change } = view;
  await page.route('**/api/recordings/p1/questions', (route) => route.fulfill({ json: { questions: QUESTIONS } }));
  await page.route('**/api/recordings/p1/answers', (route) => { change({ state: 'Finalizing' }); route.fulfill({ status: 200, body: '' }); });
  await page.reload();
  for (const answer of ANSWERS) await page.getByRole('button', { name: answer, exact: true }).click();
  await page.getByRole('button', { name: 'Write the final version' }).click();
  await page.locator('.coming-head').first().waitFor();
  return view;
};
const strokeText = (page) => page.locator('.coming .w').allTextContents().then((all) => all.join(''));
const inPicture = async () => !!(await import('/lib/light.js')).state().seat?.closest('.coming');
const onStep = async () => !!(await import('/lib/light.js')).state().seat?.closest('.step-seat');

test('three answers show as labels while the text is written, and she carries each one to a line', async () => {
  const { context, page } = await answerAll();
  assert.equal(await page.textContent('.coming h2'), 'Your answers go in');
  assert.deepEqual(await page.locator('.coming .slip').allTextContents(), ANSWERS);
  assert.deepEqual(await page.locator('.coming-head').allTextContents(), ['Summary', 'Decisions', 'Action items']);
  assert.equal(await strokeText(page), '', 'the lines have no words');
  await page.locator('.carried').waitFor();
  await page.locator('.coming-line .answer-in').nth(2).waitFor();
  assert.deepEqual((await page.locator('.coming-line .answer-in').allTextContents()).sort(), [...ANSWERS].sort());
  assert.equal(await page.locator('.coming-line:has(.answer-in)').count(), 3, 'each answer has its own line');
  assert.equal(await page.locator('.coming li.taken').count(), 3);
  await holds(page, onStep); // it rests
  assert.equal(await page.locator('.carried').count(), 0);
  await context.close();
});

test('a type without headings gets a line for each answer, and no label is clipped at 390 px', async () => {
  const types = [{ id: 't1', name: 'Interview', instructions: 'Write the answers.' }];
  const { context, page } = await answerAll({ types, viewport: SIZES[1], reduced: true });
  assert.equal(await page.locator('.coming-line .answer-in').count(), 3);
  assert.equal(await page.locator('.coming-line:has(.answer-in)').count(), 3, 'each answer has its own line');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.answer-in')].every((a) => a.getBoundingClientRect().right <= a.parentElement.getBoundingClientRect().right + 0.5)), true);
  await context.close();
});

test('she stands after the end of a stroke, not on top of it', async () => {
  const { context, page, change } = await open({ state: 'Transcribing', typeId: 't1' }, { types: [MEETING] });
  // Each move of her place, from the first stroke on: how far it is from the full length of the stroke just written.
  await page.evaluate(() => {
    window.__off = [];
    new MutationObserver((records) => {
      for (const { target } of records) {
        if (!target.classList.contains('pen-seat')) continue;
        const w = [...document.querySelectorAll('.coming .w.in')].at(-1);
        window.__off.push(Math.abs(parseFloat(target.style.left) - (w.offsetLeft + w.offsetWidth + 2)));
      }
    }).observe(document.querySelector('.coming'), { subtree: true, attributeFilter: ['style'] });
  });
  change({ state: 'Writing' });
  await holds(page, () => window.__off.length >= 6);
  assert.deepEqual(await page.evaluate(() => window.__off.filter((off) => off >= 1)), []);
  await context.close();
});

test('the answers stay through a failed final version and its retry', async () => {
  const { context, page, change } = await answerAll({ reduced: true });
  change({ state: 'Failed', failureReason: 'claude-unavailable' });
  await page.locator('#pipeline.halted').waitFor();
  change({ state: 'Queued', failureReason: null });
  await page.locator('.coming').waitFor({ state: 'hidden' });
  change({ state: 'Finalizing' });
  await page.locator('.coming-line .answer-in').nth(2).waitFor();
  await context.close();
});

test('answers that were not saved are not shown', async () => {
  const { context, page, change } = await open({ state: 'AwaitingAnswers', typeId: 't1' }, { types: [MEETING] });
  await page.route('**/api/recordings/p1/questions', (route) => route.fulfill({ json: { questions: QUESTIONS } }));
  await page.route('**/api/recordings/p1/answers', (route) => route.fulfill({ status: 500, body: '' }));
  await page.reload();
  for (const answer of ANSWERS) await page.getByRole('button', { name: answer, exact: true }).click();
  await page.getByRole('button', { name: 'Write the final version' }).click();
  await page.getByText('The answers were not saved. Try again.').waitFor();
  change({ state: 'Finalizing' }); // another tab sent them
  await page.locator('.coming-head').first().waitFor();
  assert.equal(await page.locator('.coming .slip, .coming .answer-in').count(), 0);
  await context.close();
});

test('a failed load of the types is tried again for the next picture', async () => {
  const { context, page, change } = await open({ state: 'Transcribing', typeId: 't1' }, { types: [MEETING] });
  let calls = 0;
  // The Details form reads the types on load too: that request must not take the failure.
  await page.locator('#type option', { hasText: MEETING.name }).waitFor({ state: 'attached' });
  await page.route('**/api/types', (route) => (calls++ ? route.fulfill({ json: [MEETING] }) : route.fulfill({ status: 500, body: '' })));
  change({ state: 'Writing' });
  await page.locator('.coming-head', { hasText: 'Your text' }).waitFor();
  change({ state: 'Finalizing' });
  await page.locator('.coming-head', { hasText: 'Decisions' }).waitFor();
  await context.close();
});

test('without questions: the lines are written three times at most, then they rest', async () => {
  const { context, page } = await open({ state: 'Writing', typeId: 't9' }, { types: [{ id: 't9', name: 'Interview', instructions: 'Write the answers.' }] });
  await page.locator('.coming-head', { hasText: 'Interview' }).waitFor();
  await page.evaluate(() => {
    window.__rounds = 1;
    const first = document.querySelector('.coming .w');
    // A new round takes the stroke away and writes it again in one turn: each record with 'in' as its old value is a new round.
    new MutationObserver((records) => { window.__rounds += records.filter((r) => r.oldValue.split(' ').includes('in')).length; }).observe(first, { attributeOldValue: true });
  });
  assert.equal(await page.locator('.coming .slips').count(), 0);
  await holds(page, inPicture);
  await holds(page, () => window.__rounds === 3);
  await holds(page, onStep);
  await sleep(1500);
  assert.equal(await page.evaluate(() => window.__rounds), 3);
  assert.equal(await page.locator('.coming .w:not(.in)').count(), 0, 'the lines stay');
  assert.deepEqual(await endless(page), []);
  await context.close();
});

test('a reload while it writes: the answers are gone, the lines stay', async () => {
  const { context, page } = await answerAll();
  await page.reload();
  await page.locator('.coming-head').first().waitFor();
  assert.equal(await page.locator('.coming .slip, .coming .answer-in').count(), 0);
  assert.equal(await page.locator('.coming-line').count(), 6);
  await context.close();
});

test('Done after 1 s ends the picture at once', async () => {
  const { context, page, change } = await answerAll();
  await sleep(1000);
  change({ state: 'Done', artifacts: { output: true } });
  await page.locator('.coming').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.carried, .coming *').count(), 0);
  await sleep(1500); // nothing comes back
  assert.equal(await page.locator('.carried, .coming *').count(), 0);
  await holds(page, async () => !(await import('/lib/light.js')).state().seat?.closest('.coming, #pipeline'));
  await context.close();
});

test('reduced motion: headings, lines and answers without motion', async () => {
  const { context, page } = await answerAll({ reduced: true });
  assert.equal(await page.locator('.coming-line .answer-in').count(), 3);
  assert.equal(await page.locator('.coming .w:not(.in)').count(), 0);
  assert.equal(await page.locator('.carried').count(), 0);
  await holds(page, onStep);
  assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
  await context.close();
});

test('at 390 px a long answer does not widen the page', async () => {
  const long = 'Only after the regression test with the data of Hendriks has passed on every device we support';
  const { context, page } = await open({ state: 'AwaitingAnswers', typeId: 't1' }, { types: [MEETING], viewport: SIZES[1] });
  await page.route('**/api/recordings/p1/questions', (route) => route.fulfill({ json: { questions: [{ ...QUESTIONS[0], options: [long] }] } }));
  await page.route('**/api/recordings/p1/answers', (route) => route.fulfill({ status: 200, body: '' }));
  await page.reload();
  await page.getByRole('button', { name: long }).click();
  await page.route('**/api/recordings/p1', (route) => route.fulfill({ json: { ...REC, state: 'Finalizing', typeId: 't1' } }));
  await page.getByRole('button', { name: 'Write the final version' }).click();
  await page.locator('.coming-line .answer-in').waitFor();
  assert.equal(await page.textContent('.coming h2'), 'Your answer goes in');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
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
        await holds(page, async (writes) => { const s = (await import('/lib/light.js')).state(); return writes ? !!s.seat?.closest('.coming') : s.size === 88 && !!s.seat?.closest('.step-seat'); }, state === 'Writing');
        await sleep(2500); // she has landed
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${viewport.width}-${colorScheme}.png` });
        await context.close();
      }
    }
  }
  for (const viewport of [SIZES[0], { width: 390, height: 844 }]) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page } = await answerAll({ viewport, colorScheme });
      await page.locator('.coming-line .answer-in').nth(0).waitFor();
      await page.locator('.carried').waitFor();
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/answers-${viewport.width}-${colorScheme}.png` });
      await context.close();
    }
  }
  await shot({ state: 'BlockedAuth', failureReason: 'claude-not-configured' }, 'progress-blocked-dark', { colorScheme: 'dark' });
  await shot({ state: 'Failed', failureReason: 'ffmpeg-failed' }, 'progress-failed-390', { viewport: SIZES[1] });
  await shot({ state: 'AwaitingType' }, 'progress-type-choice', { types: ['Minutes', 'Interview', 'Notes'].map((name, i) => ({ id: 't' + i, name })) });
});

const TYPES = ['Minutes', 'Interview', 'Notes', 'Stand-up', 'Retro', 'Demo'].map((name, i) => ({ id: 't' + i, name, instructions: 'What was decided, who does what and what comes next.' }));
const inSight = (page, selector) => page.locator(selector).evaluate((e) => {
  const r = e.getBoundingClientRect();
  return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
});

for (const viewport of [SIZES[0], { width: 390, height: 844 }]) {
  test(`${viewport.width} px: she stands left of the question, Start is in sight, the keyboard chooses a type`, async () => {
    const { context, page } = await open({ state: 'AwaitingType' }, { viewport, types: TYPES });
    await page.locator('#startTypes .type-row').nth(5).waitFor();
    assert.equal(await inSight(page, '#start'), true, 'no scroll is needed');
    assert.equal(await page.getByText('Choose one first.').isVisible(), true);
    const [seat, hey, ask] = await page.evaluate(() => ['.ask-seat', '#tattle', '#askTitle'].map((q) => document.querySelector(q).getBoundingClientRect().toJSON()));
    assert.ok(seat.right <= hey.left && seat.right <= ask.left, 'at the left');
    assert.ok(seat.top < ask.bottom && seat.bottom > hey.top, 'beside, not above');
    await page.locator('#startTypes .type-row').first().focus();
    await page.keyboard.press('ArrowDown');
    await page.getByRole('button', { name: 'Start with Interview' }).waitFor();
    assert.equal(await inSight(page, '#start'), true);
    for (const row of await page.locator('#startTypes .type-row').all()) {
      await row.focus();
      assert.equal(await row.evaluate((e) => e.getBoundingClientRect().bottom <= document.querySelector('.start-bar').getBoundingClientRect().top), true, 'the focused row is not under the bar');
    }
    await context.close();
  });

  test(`${viewport.width} px: without a transcript the page asks who was there; a transcript takes nothing typed`, async () => {
    const { context, page, change } = await open({ state: 'Transcribing', attendees: [] }, { viewport, types: TYPES });
    await page.getByRole('heading', { name: 'While I listen, tell me who was there' }).waitFor();
    const tops = await page.evaluate(() => ['#pipeline', '#meanwhile', '#attendees', '#tags', '#type', '#title'].map((q) => document.querySelector(q).getBoundingClientRect().top));
    const [stage, heading, people, tags, type, title] = tops;
    assert.ok(stage < heading && heading < people && people < tags && tags <= type + 30 && type < title, `order ${tops}`);
    await page.locator('#title').fill('Sketch review');
    await page.locator('#attendees').fill('Mar');
    change({ state: 'Correcting', artifacts: { raw: true } });
    await page.getByRole('tab', { name: 'Word for word' }).waitFor();
    await page.locator('#meanwhile').waitFor({ state: 'hidden' });
    assert.equal(await page.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected'), 'true', 'the form stays');
    assert.equal(await page.inputValue('#title'), 'Sketch review');
    assert.equal(await page.inputValue('#attendees'), 'Mar');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'attendees');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await context.close();
  });
}
