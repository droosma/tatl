// Run: node web/e2e/questions.e2e.mjs. AwaitingAnswers: one column, one open question, one press per answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const ASKED = { id: 'q1', state: 'AwaitingAnswers', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z', attendees: [], tags: [], locales: 'nl-NL', artifacts: { raw: true, corrected: true, output: false } };
const TRANSCRIPT = Array.from({ length: 12 }, (_, i) => `${i % 2 ? 'Ruben' : 'Sanne'}: line ${i + 1}`).join('\n') + '\n';
const THREE = { questions: [
  { text: 'Who owns the budget?', kind: 'material', changes: 'owner', why: 'Nobody said who.', lines: [5], options: ['Sanne', 'Ruben'] },
  { text: 'When is it due?', kind: 'material', changes: 'deadline', why: 'Two dates came up.', lines: [8, 9], options: ['Friday', 'Monday'] },
  { text: 'How is the name spelled? <img src=x onerror=alert(1)>', kind: 'term', why: 'It sounded two ways.', lines: [12] },
] };

const open = async ({ viewport = { width: 1440, height: 900 }, colorScheme, questions = THREE, answers = 200, clip = 409 } = {}) => {
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const posts = [];
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: ASKED }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: questions }));
  await page.route('**/api/recordings/q1/artifacts/transcript.corrected.txt', (route) => route.fulfill({ body: TRANSCRIPT, contentType: 'text/plain' }));
  await page.route('**/api/recordings/q1/clips', (route) => route.fulfill({ status: clip, body: '' }));
  await page.route('**/api/recordings/q1/answers', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: answers, body: '' }); });
  await page.goto(`${base}/recording.html?id=q1`);
  await page.locator('.q-item').nth(questions.questions.length - 1).waitFor();
  return { context, page, posts };
};
const write = (page) => page.getByRole('button', { name: 'Write the final version' });

test('a chip answers and opens the next question; typing and Enter answers; one stays open', async () => {
  const { context, page, posts } = await open();
  assert.equal(await page.textContent('#questionsTitle'), '3 questions for you');
  assert.equal(await page.locator('.q-item.open').count(), 1);
  assert.equal(await page.locator('.q-kind-text').textContent(), 'Changes the owner');
  assert.equal(await page.locator('.q-item img').count(), 0);
  await page.getByRole('button', { name: 'Sanne', exact: true }).click();
  assert.equal(await page.textContent('#questionsTitle'), '2 questions for you');
  assert.equal(await page.locator('.q-item.open .q-head').textContent(), 'When is it due?');
  await page.getByRole('button', { name: 'Friday' }).click();
  assert.equal(await page.textContent('#questionsTitle'), 'One question left');
  assert.equal(await page.locator('.q-item.open .q-chip').count(), 1, 'no ready answers: only I don’t know');
  await page.getByLabel('Your answer to: How is the name').fill('Sjoerd');
  assert.equal(await page.textContent('#openText'), 'One question stays open.');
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
  await page.getByRole('button', { name: 'More around L0005' }).click();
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
    const small = await page.$$eval('#questions button, #questions input', (els) => els.filter((e) => e.offsetParent).map((e) => ({ t: e.textContent.trim(), r: e.getBoundingClientRect() })).filter(({ r }) => r.width < 44 || r.height < 44).map(({ t, r }) => `${t} ${r.width}x${r.height}`));
    assert.deepEqual(small, []);
    const w = await write(page).boundingBox();
    if (width < 600) assert.ok(w.y + w.height <= height, 'Write button stays at the bottom of the screen');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q452-${width}.png`, fullPage: true });
    await context.close();
  });
}
