// Run: node web/e2e/questions.e2e.mjs. AwaitingAnswers: one column, one open question, one press per answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, until } from './harness.mjs';

const faults = async (page) => (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`);

const ASKED = { id: 'q1', state: 'AwaitingAnswers', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z', attendees: [], tags: [], locales: 'nl-NL', artifacts: { raw: true, corrected: true, output: false } };
const TRANSCRIPT = Array.from({ length: 12 }, (_, i) => `${i % 2 ? 'Ruben' : 'Sanne'}: line ${i + 1}`).join('\n') + '\n';
const THREE = { questions: [
  { text: 'Who owns the budget?', kind: 'material', changes: 'owner', why: 'Nobody said who.', lines: [5], options: ['Sanne', 'Ruben'] },
  { text: 'When is it due?', kind: 'material', changes: 'deadline', why: 'Two dates came up.', lines: [8, 9], options: ['Friday', 'Monday'] },
  { text: 'How is the name spelled? <img src=x onerror=alert(1)>', kind: 'term', why: 'It sounded two ways.', lines: [12] },
] };

const open = async ({ viewport = { width: 1440, height: 900 }, colorScheme, questions = THREE, answers = 200, clip = 409, rec = {}, transcript = 200, delay = 0, wait = true } = {}) => {
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const posts = [], fetched = [];
  let ws;
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, ...rec } }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: questions }));
  await page.route('**/api/recordings/q1/artifacts/transcript.named.txt', (route) => route.fulfill({ body: TRANSCRIPT.replace(/Sanne/g, 'Ann'), contentType: 'text/plain' }));
  await page.route('**/api/recordings/q1/artifacts/transcript.corrected.txt', async (route) => {
    fetched.push(1);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    return transcript === 200 ? route.fulfill({ body: TRANSCRIPT, contentType: 'text/plain' }) : route.fulfill({ status: transcript, body: '' });
  });
  await page.route('**/api/recordings/q1/clips', (route) => route.fulfill({ status: clip, body: '' }));
  await page.route('**/api/recordings/q1/answers', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: answers, body: '' }); });
  await page.goto(`${base}/recording.html?id=q1`);
  if (wait) await page.locator('.q-item').nth(questions.questions.length - 1).waitFor();
  const live = () => ws.send(JSON.stringify({ type: 'state', id: 'q1', state: 'AwaitingAnswers' }));
  return { context, page, posts, fetched, live };
};
const write = (page) => page.locator('#saveAnswers'); // its words change with the first answer
const filled = (page) => page.evaluate(() => [...document.querySelectorAll('#questions button, .q-write button')].filter((b) => b.offsetParent && b.matches('.primary')).map((b) => b.textContent));

test('a chip answers and opens the next question; typing and Enter answers; one stays open', async () => {
  const { context, page, posts } = await open();
  assert.equal(await page.textContent('#questionsTitle'), '3 questions for you');
  assert.equal(await page.locator('.q-item.open').count(), 1);
  assert.equal(await page.locator('.q-why-text').textContent(), 'Nobody said who. This changes who does it.');
  assert.equal(await page.locator('.q-item img').count(), 0);
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  assert.equal(await page.textContent('#questionsTitle'), '2 questions for you');
  assert.equal(await page.locator('.q-item.open .q-head').textContent(), 'When is it due?');
  await page.getByRole('button', { name: 'Friday' }).click();
  assert.equal(await page.textContent('#questionsTitle'), 'One question left');
  assert.equal(await page.locator('.q-item.open .q-chip').count(), 1, 'no ready answers: only I don’t know');
  await page.getByLabel('Your answer to: How is the name').fill('Sjoerd');
  assert.equal(await page.textContent('#openText'), '', 'typed text counts as an answer');
  await write(page).click(); // typed, not sent: it still counts
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  assert.deepEqual(posts, [{ answers: ['Sanne', 'Friday', 'Sjoerd'] }]);
  await context.close();
});

test('Enter in the text field answers; the last question leaves all done', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  await page.getByRole('button', { name: 'Friday' }).click();
  await page.getByLabel('Your answer to: How is the name').fill('Sjoerd');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#questionsTitle'), 'That is all I wanted to know');
  assert.equal(await page.locator('.q-item.open').count(), 0);
  assert.equal(await page.textContent('.q-item:nth-child(3) .q-given'), 'Sjoerd');
  await write(page).click();
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  assert.deepEqual(posts, [{ answers: ['Sanne', 'Friday', 'Sjoerd'] }]);
  await context.close();
});

test('I don’t know sends unknown; a leftover question sends null', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'I don’t know' }).click();
  assert.equal(await page.textContent('.q-item:nth-child(1) .q-given'), 'I don’t know');
  assert.equal(await page.textContent('#openText'), '3 questions stay open.');
  await write(page).click();
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  assert.deepEqual(posts, [{ answers: ['unknown', null, null] }]);
  await context.close();
});

test('a given answer can be changed; Write with no answer sends only nulls', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  await page.locator('.q-item:nth-child(1) .q-head').click();
  assert.equal(await page.getByRole('button', { name: 'Sanne', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Ruben', exact: true }).click();
  await write(page).click();
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  assert.deepEqual(posts, [{ answers: ['Ruben', null, null] }]);
  await context.close();
  const none = await open();
  await write(none.page).click();
  await none.page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  assert.deepEqual(none.posts, [{ answers: [null, null, null] }]);
  await none.context.close();
});

test('a failed POST keeps every answer', async () => {
  const { context, page, posts } = await open({ answers: 500 });
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  await write(page).click();
  await page.getByText('The answers were not saved. Try again.').waitFor();
  assert.equal(await page.textContent('.q-item:nth-child(1) .q-given'), 'Sanne');
  await write(page).click();
  assert.deepEqual(posts.at(-1), { answers: ['Sanne', null, null] });
  await context.close();
});

test('an old draft without why and options still works; the kept line stays', async () => {
  const old = { keptAnswers: 2, questions: [{ text: 'Who owns it?', context: [{ line: 1, text: 'Ann: hello' }] }] };
  const { context, page, posts } = await open({ questions: old });
  await page.getByText('I kept your 2 earlier answers.').waitFor();
  assert.equal(await page.locator('.ctx-line').count(), 1);
  assert.equal(await page.locator('.q-chip').count(), 1);
  await page.getByLabel('Your answer to: Who owns it?').fill('Ann');
  await page.keyboard.press('Enter');
  assert.equal(await page.textContent('#questionsTitle'), 'That is all I wanted to know');
  await write(page).click();
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  assert.deepEqual(posts, [{ answers: ['Ann'] }]);
  await context.close();
});

test('transcript lines, More around, play hidden on 409', async () => {
  const { context, page } = await open();
  assert.deepEqual(await page.locator('.q-item.open .ctx-line > span').allTextContents(), ['L0004', 'L0005', 'L0006']);
  await page.getByRole('button', { name: 'Show more around it' }).click();
  assert.equal(await page.locator('.q-item.open .ctx-line').count(), 9);
  await page.getByRole('button', { name: 'Play line 5' }).click();
  await page.waitForFunction(() => !document.querySelector('.q-item.open .play') || getComputedStyle(document.querySelector('.q-item.open .play')).display === 'none');
  await context.close();
});

test('keyboard only: from the first question to Write', async () => {
  const { context, page, posts } = await open();
  const onChip = () => page.evaluate(() => document.activeElement.classList.contains('q-chip'));
  await page.locator('.q-item.open .q-head').focus();
  while (!(await onChip())) await page.keyboard.press('Tab');
  await page.keyboard.press('Enter'); // Sanne: focus moves into the next question
  assert.equal(await onChip(), true);
  await page.keyboard.press('Enter'); // the first chip of question 2: Friday
  await page.keyboard.press('Tab'); // question 3 has only I don’t know: focus is on it, the field is next
  assert.equal(await page.evaluate(() => document.activeElement.id), 'answer2');
  await page.keyboard.type('Sjoerd');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'saveAnswers');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  await page.waitForTimeout(200);
  assert.deepEqual(posts, [{ answers: ['Sanne', 'Friday', 'Sjoerd'] }]);
  await context.close();
});

for (const [width, height] of [[1440, 900], [820, 1000], [390, 800], [360, 740]]) {
  test(`layout at ${width} px: no sideways scroll, targets of 44 px, Write reachable`, async () => {
    const { context, page } = await open({ viewport: { width, height } });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal scroll');
    const small = await page.$$eval('#questions button, #questions input, .q-write button', (els) => els.filter((e) => e.offsetParent).map((e) => ({ t: e.textContent.trim(), r: e.getBoundingClientRect() })).filter(({ r }) => r.width < 44 || r.height < 44).map(({ t, r }) => `${t} ${r.width}x${r.height}`));
    assert.deepEqual(small, []);
    const w = await write(page).boundingBox();
    if (width < 600) assert.ok(w.y + w.height <= height, 'Write button stays at the bottom of the screen');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q452-${width}.png`, fullPage: true });
    await context.close();
  });
}

const sent = async (page) => { await page.waitForFunction(() => document.getElementById('answersStatus') !== null); await page.waitForTimeout(150); };

test('the text typed last wins on Write, after a chip and after I don’t know; the count agrees', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  await page.getByRole('button', { name: 'I don’t know' }).click(); // question 2 is open
  await page.locator('.q-item:nth-child(1) .q-head').click();
  assert.equal(await page.getByRole('button', { name: 'Sanne', exact: true }).getAttribute('aria-pressed'), 'true');
  await page.getByLabel('Your answer to: Who owns').fill('Mara');
  assert.equal(await page.getByRole('button', { name: 'Sanne', exact: true }).getAttribute('aria-pressed'), 'false');
  assert.equal(await page.textContent('#questionsTitle'), 'One question left');
  await page.locator('.q-item:nth-child(2) .q-head').click();
  await page.getByLabel('Your answer to: When is it due').fill('Tuesday');
  assert.equal(await page.textContent('#openText'), '1 question stays open.');
  await write(page).click();
  await sent(page);
  assert.deepEqual(posts, [{ answers: ['Mara', 'Tuesday', null] }]);
  await context.close();
});

test('clearing the field of an answered question leaves it open', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  await page.locator('.q-item:nth-child(1) .q-head').click();
  await page.getByLabel('Your answer to: Who owns').fill('x');
  await page.getByLabel('Your answer to: Who owns').fill('');
  assert.equal(await page.textContent('#openText'), '', 'no answer: the bar says nothing');
  assert.equal(await write(page).textContent(), 'Write it without answers');
  await write(page).click();
  await sent(page);
  assert.deepEqual(posts, [{ answers: [null, null, null] }]);
  await context.close();
});

test('a live update during a slow load starts no second load and keeps the answer', async () => {
  const { context, page, live, fetched, posts } = await open({ delay: 2500, wait: false });
  await page.waitForFunction(() => document.getElementById('questions') && !document.getElementById('questions').hidden);
  await page.waitForTimeout(200);
  live(); live();
  await page.locator('.q-item').nth(2).waitFor();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  live();
  await page.waitForTimeout(400);
  assert.equal(fetched.length, 1, 'the transcript loaded once');
  assert.equal(await page.textContent('.q-item:nth-child(1) .q-given'), 'Sanne');
  await write(page).click();
  await sent(page);
  assert.deepEqual(posts, [{ answers: ['Sanne', null, null] }]);
  await context.close();
});

test('a normal live update keeps the open question and the typed text', async () => {
  const { context, page, live } = await open();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click(); // question 2 is open
  await page.getByLabel('Your answer to: When is it due').fill('Tue');
  live();
  await page.waitForTimeout(400);
  assert.equal(await page.locator('.q-item.open .q-head').textContent(), 'When is it due?');
  assert.equal(await page.inputValue('#answer1'), 'Tue');
  await context.close();
});

test('Ctrl+Enter: next question, keeps typed text, leaves an empty one open, writes on the last', async () => {
  const { context, page, posts } = await open();
  assert.equal(await page.locator('#questions .keys').textContent(), 'Ctrl+Enter next question, writes on the last one');
  await page.getByLabel('Your answer to: Who owns').fill('Mara');
  await page.keyboard.press('Control+Enter');
  assert.equal(await page.locator('.q-item.open .q-head').textContent(), 'When is it due?');
  await page.keyboard.press('Control+Enter'); // no answer: it stays open
  assert.equal(await page.locator('.q-item.open .q-head').textContent(), 'How is the name spelled? <img src=x onerror=alert(1)>');
  await page.getByLabel('Your answer to: How is the name').fill('Sjors');
  await page.keyboard.press('Control+Enter');
  await sent(page);
  assert.deepEqual(posts, [{ answers: ['Mara', null, 'Sjors'] }]);
  await context.close();
});

const refs = (page) => page.locator('.q-item.open .ctx-line > span').allTextContents();

test('context: one snippet per cited line, kind and why as text, More around widens', async () => {
  const { context, page } = await open();
  await page.getByRole('button', { name: 'Sanne', exact: true }).click(); // question 2 opens: lines 8 and 9 make one snippet
  assert.deepEqual(await refs(page), ['L0007', 'L0008', 'L0009', 'L0010']);
  assert.equal(await page.locator('.q-item.open .ctx-line.ref').count(), 2);
  assert.equal(await page.locator('.q-item.open .snip').count(), 1);
  assert.equal(await page.locator('.q-item.open .speaker').first().textContent(), 'Sanne');
  assert.equal(await page.locator('.q-item.open .q-why-text').textContent(), 'Two dates came up. This changes a date.');
  assert.equal(await page.locator('.q-item.open .ctx-box').getAttribute('aria-label'), 'Transcript lines');
  await context.close();
  const two = await open({ questions: { questions: [{ text: 'Both?', lines: [2, 9] }] } });
  assert.equal(await two.page.locator('.q-item.open .snip').count(), 2, 'far lines stay apart');
  await two.context.close();
});

test('context shows the named transcript when speakers are named, else the corrected one', async () => {
  const named = await open({ rec: { namedTranscript: true } });
  assert.ok((await named.page.locator('.q-item.open .speaker').allTextContents()).some((t) => t.includes('Ann')));
  await named.context.close();
  const plain = await open();
  const got = (await plain.page.locator('.q-item.open .speaker').allTextContents()).join();
  assert.ok(got.includes('Ruben') && !got.includes('Ann'));
  await plain.context.close();
});

test('a failed transcript fetch still shows the context, without More around', async () => {
  const { context, page } = await open({ transcript: 500, questions: { questions: [{ text: 'Who?', lines: [1], context: [{ line: 1, text: 'fallback: from questions' }] }] } });
  await page.locator('.q-item.open .ctx-line').getByText('from questions').waitFor();
  assert.equal(await page.getByRole('button', { name: /more around/i }).count(), 0);
  await context.close();
});

test('phone 390 px: the Write bar spans the card, and a focused control is not behind it', async () => {
  const { context, page } = await open({ viewport: { width: 390, height: 640 } });
  const geo = await page.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { bar: r('.q-write'), card: r('#questions') }; });
  assert.ok(geo.bar.left <= geo.card.left + 2 && geo.bar.right >= geo.card.right - 2, 'bar as wide as the card');
  assert.equal(await page.locator('#questions .keys').isVisible(), false, 'Ctrl+Enter hint hidden on a phone');
  assert.ok(geo.bar.height <= 72, 'bar is low: ' + geo.bar.height);
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  const said = await page.locator('#openText').boundingBox();
  assert.ok(said.width > 150 && said.height < 30, `"stays open" reads on one line: ${said.width}x${said.height}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const sel of ['.q-item.open .q-own input', '.q-item.open .q-chip:last-of-type']) {
    await page.locator(sel).focus();
    const box = await page.evaluate((s) => { const b = document.querySelector(s).getBoundingClientRect(); return { bottom: b.bottom, bar: document.querySelector('.q-write').getBoundingClientRect().top }; }, sel);
    assert.ok(box.bottom <= box.bar + 1, `${sel} bottom ${box.bottom} under the bar top ${box.bar}`);
  }
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q452-phone-bar.png` });
  await context.close();
});

test('no filled button before the first answer; then Write the final version, and the one left open is said', async () => {
  const { context, page } = await open();
  assert.equal(await write(page).textContent(), 'Write it without answers');
  assert.deepEqual(await filled(page), []);
  assert.equal(await page.textContent('#openText'), '');
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  assert.equal(await write(page).textContent(), 'Write the final version');
  assert.deepEqual(await filled(page), ['Write the final version']);
  await page.getByRole('button', { name: 'Friday' }).click();
  assert.equal(await page.textContent('#openText'), '1 question stays open.');
  assert.equal(await page.locator('.q-item.open').count(), 1);
  assert.equal(await page.locator('.q-item.given:not(.open) .q-mark').count(), 2, 'an answered one has a check');
  await context.close();
});

test('she sits in front of the open question, goes to the next one, and after the last one to the button', async () => {
  const { context, page } = await open();
  const seat = () => page.evaluate(async () => { const s = (await import('/lib/light.js')).state(); return [s.mood, s.seat?.id || s.seat?.closest('.q-item')?.querySelector('.q-head').firstChild.textContent]; });
  const at = async (where) => {
    await until(async () => assert.deepEqual(await seat(), ['ask', where]), 8000);
  };
  await at('Who owns the budget?');
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  await at('When is it due?');
  await page.getByRole('button', { name: 'Friday' }).click();
  await page.getByRole('button', { name: 'I don’t know' }).click();
  await at('writeSeat');
  await context.close();
});

test('a question without options and without a quote shows the reason, I don’t know and the field', async () => {
  const { context, page, posts } = await open({ questions: { questions: [{ text: 'Who was the guest?', kind: 'identity', lines: [], context: [] }] } });
  assert.equal(await page.locator('.q-why-text').textContent(), 'I want to know who this is.');
  assert.equal(await page.locator('.q-lines').count(), 0);
  assert.equal(await page.locator('.q-chip').count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Answer', exact: true }).isVisible(), false);
  await page.getByLabel('Your answer to: Who was the guest?').fill('Mara');
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  assert.equal(await page.textContent('.q-given'), 'Mara');
  await write(page).click();
  await sent(page);
  assert.deepEqual(posts, [{ answers: ['Mara'] }]);
  await context.close();
});

test('a reload keeps the answers that were written', async () => {
  const saved = { keptAnswers: 1, questions: THREE.questions.slice(1) };
  const { context, page } = await open({ questions: saved });
  await page.reload();
  await page.getByText('I kept your 1 earlier answer.').waitFor();
  assert.equal(await page.textContent('#questionsTitle'), '2 questions for you');
  await context.close();
});

test('390 px with the keyboard open: the field and Answer stay above the bar', async () => {
  const { context, page } = await open({ viewport: { width: 390, height: 420 } });
  const input = page.locator('.q-item.open .q-own input');
  await input.focus();
  await input.fill('Mara');
  await page.evaluate(() => document.activeElement.scrollIntoView({ block: 'nearest' }));
  const geo = await page.evaluate(() => ({ field: document.querySelector('.q-item.open .q-own').getBoundingClientRect().bottom, bar: document.querySelector('.q-write').getBoundingClientRect().top }));
  assert.ok(geo.field <= geo.bar + 1, `field ${geo.field} under the bar ${geo.bar}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal scroll');
  await context.close();
});

// No card above the questions and no box around them; the bar stays at the bottom of the work area while they scroll.
const inSight = (page, inPane) => page.evaluate((pane) => {
  const bar = document.querySelector('.q-write').getBoundingClientRect();
  return Math.round(bar.bottom - (pane ? document.querySelector('.pane').getBoundingClientRect().bottom - 1 : innerHeight));
}, inPane);
for (const [width, height, where] of [[1440, 900, 'page'], [1440, 900, 'work area'], [390, 844, 'page']]) {
  test(`${where} at ${width} px: no status card, no box, the bar stays in sight`, async () => {
    const view = await open({ viewport: { width, height } });
    const { context, page } = view;
    if (where === 'work area') {
      await page.route('**/api/recordings', (route) => route.fulfill({ json: [ASKED] }));
      await page.goto(`${base}/?open=q1`);
      await page.locator('.row', { hasText: 'Weekly sync' }).getByText('Weekly sync').click();
      await page.locator('.pane .q-item').nth(2).waitFor();
    }
    assert.equal(await page.locator('#pipeline').isVisible(), false);
    assert.equal(await page.textContent('#stageSay'), 'Waiting for your answers');
    const box = await page.locator('#questions').evaluate((e) => { const s = getComputedStyle(e); return [s.borderTopWidth, s.backgroundColor, s.boxShadow, s.paddingLeft]; });
    assert.deepEqual(box, ['0px', 'rgba(0, 0, 0, 0)', 'none', '0px']);
    if (width < 600) {
      const first = await page.locator('.q-item.open .q-head').boundingBox();
      assert.ok(first.y <= 260, 'the first question starts at ' + first.y);
    }
    const pane = where === 'work area';
    assert.equal(await inSight(page, pane), 0, 'at the top');
    for (const top of [200, 100000]) {
      await page.evaluate(([y, p]) => (p ? document.querySelector('.pane') : window).scrollTo(0, y), [top, pane]);
      assert.equal(await inSight(page, pane), 0, `after a scroll to ${top}`);
    }
    // A short list: the bar is still at the bottom.
    await page.locator('.q-item.open .q-head').click();
    await page.evaluate(() => document.querySelector('#read').remove());
    assert.equal(await inSight(page, pane), 0, 'under a short list');
    await context.close();
  });
}

for (const colorScheme of ['light', 'dark']) {
  test(`on a phone, ${colorScheme}: Yes stands on the paper and the button fills the bar`, async () => {
    const questions = { questions: [{ text: 'Did you agree?', kind: 'material', changes: 'decision', why: 'Two views.', lines: [5], options: ['Yes', 'No'] }] };
    const { context, page } = await open({ viewport: { width: 390, height: 844 }, colorScheme, questions });
    const yes = page.getByRole('button', { name: 'Yes', exact: true });
    // A wash of light on the paper, not the wash of ink of a sheet.
    if (colorScheme === 'light') assert.equal(await yes.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(255, 253, 246, 0.62)');
    const [bar, button] = [await page.locator('.q-write').boundingBox(), await write(page).boundingBox()];
    assert.deepEqual([bar.x, bar.width, button.x, button.width], [0, 390, 16, 358]);
    await page.waitForTimeout(500); // the page has come in
    assert.deepEqual(await faults(page), []);
    await yes.click();
    await page.locator('#writeSeat').waitFor(); // answered: her place opens beside the button
    await context.close();
  });
}
