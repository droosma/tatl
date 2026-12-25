// Run: node web/e2e/words.e2e.mjs. The Word for word tab: the numbered lists, the phone, the keyboard, axe and the proof pictures (E2E_SHOTS=<dir>).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, holds } from './harness.mjs';

const REC = {
  id: 'w1', state: 'Done', title: 'Weekly sync', recordedAt: '2026-12-17T09:00:00Z', uploadedAt: '2026-12-17T09:00:00Z', attendees: ['Mara', 'Bram'], tags: [],
  locales: 'en-US', fileName: 'a.m4a', contentType: 'audio/mp4', sizeBytes: 10, typeId: 't1', namedTranscript: true, speakersDone: true, outputHtml: 'none',
  artifacts: { raw: true, corrected: true, output: true },
};
const LINES = [
  'Mara: Good morning everybody.',
  'Mara: The team is on track for the January release, and the export still needs real test data.',
  'Bram: I can have the export ready by Thursday, if the Vertimart test data arrives tomorrow.',
  'Bram: Then Mara can check the numbers with the Tattle app.',
  'Mara: Fine. We talk again with Kees on Munday.',
];
const RAW = { 2: LINES[1].replace('export', 'exsport'), 3: LINES[2].replace('Vertimart', 'Vertimarkt') };
const DOUBTS = [['Tattle', 'Tatl', 4], ['Kees', '', 5], ['Munday', 'Monday', 5]];

// A small copy of the host: the edits of each line, and the corrections and transcript that follow from them.
async function open(viewport, options = {}, { fail = false, hold = null, doubts = DOUBTS, retry = 202, retryHold = null, own = false, lines = LINES, raw = RAW, work = {} } = {}) {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const edits = {}, calls = [], starts = [];
  let queued = false;
  const text = (line) => (edits[line]?.revert ? raw[line] : edits[line]?.after ?? lines[line - 1]);
  const state = (heard, line) => {
    const e = edits[line];
    if (!e?.checked) return e?.after ? 'changed' : 'open';
    if (!e.checked.includes(heard)) return 'open';
    return e.changed.includes(heard) ? 'changed' : 'kept';
  };
  const corrections = () => ({
    canEdit: !work.busy, skipped: [],
    changes: Object.keys(raw).map(Number).map((line) => ({ line, before: raw[line], after: text(line), claudeAfter: LINES[line - 1], edit: edits[line]?.revert ? 'reverted' : edits[line]?.after ? 'edited' : null, changed: edits[line]?.correctionChanged === true })),
    doubts: doubts.map(([heard, likely, line]) => ({ heard, likely, lines: line == null ? [] : [{ line, before: lines[line - 1], after: edits[line]?.after ?? lines[line - 1], edit: edits[line]?.after ? 'edited' : null, state: state(heard, line) }] })),
  });
  // As the host: the output is outdated while a line differs, and a start queues the recording.
  const outdated = () => Object.keys(edits).some((line) => text(Number(line)) !== LINES[line - 1]);
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: { ...REC, state: work.busy ? 'Finalizing' : queued ? 'Queued' : 'Done', outputOutdated: outdated(), outputEdited: own } }));
  await context.route(/\/api\/recordings\/w1\/retry(\?.*)?$/, async (route) => {
    starts.push(route.request().method() + new URL(route.request().url()).search);
    await retryHold;
    queued = retry === 202;
    return route.fulfill({ status: retry });
  });
  await page.route('**/api/recordings/w1/output-view', (route) => route.fulfill({ body: '<p>The team is on track.</p>', contentType: 'text/html' }));
  await page.route('**/api/recordings/w1/corrections', (route) => route.fulfill({ json: corrections() }));
  await page.route('**/api/recordings/w1/corrections/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const line = Number(path.split('/')[5]);
    const body = req.postDataJSON();
    calls.push({ method: req.method(), path, body });
    await hold;
    if (fail) return route.fulfill({ status: 500 });
    if (req.method() === 'DELETE') delete edits[line];
    else {
      // The rules of the host: an edit with text and no checks stays so; an empty list is kept as a list.
      const old = edits[line];
      const checked = old?.after && !old.checked ? undefined : body.checked ? [...(old?.checked ?? []), ...body.checked] : old?.checked;
      const changed = old?.changed ?? [];
      if (body.revert) edits[line] = { revert: true, checked, changed: [] };
      else if (body.after == null) edits[line] = { ...old, checked, changed };
      else {
        const answered = body.checked ?? [];
        edits[line] = {
          after: body.after, revert: false, checked,
          changed: body.after === text(line) ? changed : [...changed, ...answered],
          correctionChanged: body.putBack ? undefined : answered.length ? old?.correctionChanged : true,
        };
      }
    }
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/recordings/w1/artifacts/**', (route) => route.fulfill({ body: lines.map((_, i) => text(i + 1)).join('\n'), contentType: 'text/plain' }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }] }));
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [REC] }));
  if (work.busy) await page.clock.install(); // the test runs the poll itself
  await page.goto(`${base}/recording.html?id=w1`);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.locator('.witem').first().waitFor();
  return { context, page, calls, starts };
}
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const item = (page, n) => page.locator('.witem').nth(n - 1);
const chip = (page, filter) => page.locator(`[data-filter="${filter}"]`);
const label = async (page, filter) => (await chip(page, filter).innerText()).replace(/\s+/g, ' ');
const noSideways = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scroll');
const focused = (page) => page.evaluate(() => `${document.activeElement.closest('.witem')?.querySelector('.wl-num').textContent} ${document.activeElement.textContent || document.activeElement.ariaLabel}`);

test('phone: the bar of the active row is at the edge of the window and covers no text', async () => {
  for (const colorScheme of ['light', 'dark']) {
    const { context, page } = await open(PHONE, { colorScheme });
    const look = await page.locator('.witem.on').evaluate((li) => {
      const after = getComputedStyle(li, '::after'), box = li.getBoundingClientRect();
      const texts = [...li.querySelectorAll('.wl-num, .spk, .wl-text')].map((e) => { const r = document.createRange(); r.selectNodeContents(e); return Math.min(...[...r.getClientRects()].map((x) => x.left)); });
      return { bar: box.left + parseFloat(after.left), end: box.right - parseFloat(after.right), shadow: getComputedStyle(li).boxShadow, image: after.backgroundImage, text: Math.min(...texts) };
    });
    assert.deepEqual([look.bar, look.end, look.shadow], [0, PHONE.width, 'none'], JSON.stringify(look));
    assert.match(look.image, /linear-gradient/);
    assert.ok(look.text >= look.bar + 3 + 8, JSON.stringify(look)); // the bar is 3 px wide, and there is room after it
    await noSideways(page);
    await context.close();
  }
});

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  test(`${name}: the tab opens with the numbered possible errors, and the filters show their part`, async () => {
    const { context, page } = await open(viewport);
    assert.equal(await chip(page, 'unsure').getAttribute('aria-pressed'), 'true');
    assert.equal(await label(page, 'unsure'), 'Not sure 3');
    assert.equal(await label(page, 'corrected'), 'Corrected 2');
    assert.equal(await label(page, 'all'), name === 'phone' ? 'All' : 'Whole transcript');
    assert.deepEqual(await page.locator('.wl-num').allTextContents(), ['1', '2', '3']);
    await page.getByText('I was not sure about these. Can you help me?').waitFor();
    assert.equal(await item(page, 1).locator('.wl-heard').textContent(), 'Tattle');
    assert.equal(await item(page, 1).locator('.wl-likely').count(), name === 'phone' ? 1 : 0, 'a wide page says it on the button');
    assert.equal(await item(page, 2).locator('.wl-likely').textContent(), '?');
    assert.equal(await page.locator('#lines').isVisible(), false);
    await noSideways(page);
    await chip(page, 'corrected').click();
    await page.getByText('I corrected these myself. Did I do it right?').waitFor();
    assert.equal(await item(page, 1).locator('del').textContent(), 'exsport');
    assert.equal(await item(page, 1).locator('ins').textContent(), 'export');
    await noSideways(page);
    await chip(page, 'all').click();
    await page.getByText('Everything that was said, with my marks in it.').waitFor();
    assert.equal(await page.locator('#lines .wline').count(), 5);
    assert.equal(await page.locator('.witem').count(), 0);
    await noSideways(page);
    await context.close();
  });

  test(`${name}: the green box uses the words, Keep and Type answer, Undo takes it back`, async () => {
    const { context, page, calls } = await open(viewport);
    await answer(page, 1, 'Use “Tatl”');
    await item(page, 1).locator('.wl-done', { hasText: 'Changed' }).waitFor();
    assert.deepEqual(calls.at(-1), { method: 'PUT', path: '/api/recordings/w1/corrections/4', body: { after: 'Bram: Then Mara can check the numbers with the Tatl app.', checked: ['Tattle'] } });
    assert.equal(await label(page, 'unsure'), 'Not sure 2');
    await answer(page, 2, 'Keep “Kees”'); // the next one is open
    await item(page, 2).locator('.wl-done', { hasText: 'Kept' }).waitFor();
    assert.deepEqual(calls.at(-1).body, { checked: ['Kees'] });
    await answer(page, 3, 'Type it');
    const input = page.getByRole('textbox', { name: 'Line 5 text' });
    await input.fill('Fine. We talk again with Kees on Friday.');
    await item(page, 3).getByRole('button', { name: 'Save' }).click();
    await item(page, 3).locator('.wl-done', { hasText: 'Changed' }).waitFor();
    assert.deepEqual(calls.at(-1).body, { after: 'Mara: Fine. We talk again with Kees on Friday.', checked: ['Munday'] });
    await page.getByText('Thank you. Nothing left to check.').waitFor();
    assert.equal(await label(page, 'unsure'), 'Not sure 0');
    await item(page, 1).getByRole('button', { name: 'Undo' }).click();
    await page.locator('.witem.on .wl-ans, .rec-bar .wl-ans').first().waitFor();
    assert.deepEqual(calls.at(-1), { method: 'DELETE', path: '/api/recordings/w1/corrections/4/edit', body: null });
    assert.equal(await label(page, 'unsure'), 'Not sure 1');
    await chip(page, 'corrected').click();
    await chip(page, 'unsure').click();
    assert.equal(await page.locator('.witem').count(), 1, 'handled items are gone after a change of filter');
    await noSideways(page);
    await context.close();
  });

  test(`${name}: Put it back and Change it on a correction`, async () => {
    const { context, page, calls } = await open(viewport);
    await chip(page, 'corrected').click();
    assert.equal(await page.locator('.witem .wl-ans').count(), 0, 'a correction opens when the owner asks');
    await choose(page, 1);
    await answer(page, 1, 'Put “exsport” back');
    await item(page, 1).locator('.wl-done', { hasText: 'Put back' }).waitFor();
    assert.deepEqual(calls.at(-1).body, { revert: true });
    await choose(page, 2);
    await answer(page, 2, 'Change it');
    await page.getByRole('textbox', { name: 'Line 3 text' }).fill('Changed by me.');
    await page.keyboard.press('Enter');
    await item(page, 2).locator('.wl-done', { hasText: 'Changed' }).waitFor();
    assert.deepEqual(calls.at(-1).body, { after: 'Bram: Changed by me.' });
    assert.equal(await label(page, 'corrected'), 'Corrected 0');
    await context.close();
  });

  test(`${name}: a failed save says so and keeps the item open`, async () => {
    const { context, page } = await open(viewport, {}, { fail: true });
    await answer(page, 1, 'Keep');
    await item(page, 1).getByRole('alert').getByText('Not saved. Try again.').waitFor();
    assert.equal(await page.locator('.witem.on, .rec-bar').getByRole('button', { name: 'Keep “Tattle”' }).isEnabled(), true);
    assert.equal(await label(page, 'unsure'), 'Not sure 3');
    await context.close();
  });
}

// A row that is not active shows Check (a correction: Change) until it is chosen.
const choose = (page, n) => item(page, n).locator('.wl-open').click();
// Opens row n if it is not active, and presses one of its answers: in the row, on a phone in the bar.
const answer = async (page, n, name) => {
  if (await item(page, n).locator('.wl-open').count()) await choose(page, n);
  await page.locator('.witem.on .wl-actions, .rec-bar .wl-actions').getByRole('button', { name }).click();
};
const marksOf = (rows) => rows.evaluateAll((els) => els.map((e) => [e.querySelector('.wl-num, .wnum').textContent, ...['del', 'ins', '.wl-heard'].map((s) => e.querySelector(s)?.textContent ?? '')].join('|')).sort());

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  test(`${name}: the whole transcript has the marks, numbers and buttons of the lists`, async () => {
    const { context, page, calls } = await open(viewport);
    const listed = await marksOf(page.locator('.witem'));
    await chip(page, 'corrected').click();
    listed.push(...await marksOf(page.locator('.witem')));
    await chip(page, 'all').click();
    assert.deepEqual(await marksOf(page.locator('#lines .fix')), listed.sort());
    assert.deepEqual(await page.locator('#lines .fix .wl-likely').allTextContents(), ['Tatl', '?', 'Monday']);
    assert.deepEqual(await page.locator('#corrections').getByText(/Underlined words|I heard/).allInnerTexts(), []);
    await page.locator('[data-line="2"] .fix').click();
    assert.deepEqual(await page.locator('.wbox .wl-actions button').allTextContents(), [`Put “exsport” back${name === 'desktop' ? '1' : ''}`, `Change it${name === 'desktop' ? '2' : ''}`]);
    await page.locator('[data-line="4"] .fix').click();
    const box = page.locator('[data-line="4"] .wbox');
    assert.deepEqual(await box.locator('.wl-actions button').allTextContents(), ['Use “Tatl”', 'Keep “Tattle”', 'Type it'].map((t, i) => t + (name === 'desktop' ? i + 1 : '')));
    await noSideways(page);
    await box.getByRole('button', { name: 'Use “Tatl”' }).click();
    await page.locator('[data-line="4"] .fix ins', { hasText: 'Tatl' }).waitFor();
    assert.deepEqual(calls.at(-1).body, { after: 'Bram: Then Mara can check the numbers with the Tatl app.', checked: ['Tattle'] });
    await context.close();
  });
}

test('the whole transcript: two marks on the same words both show them, as in the lists', async () => {
  // Line 2 has a correction of Claude on "export". The second possible error is not in line 4.
  const { context, page } = await open(DESKTOP, {}, { doubts: [['export', 'exports', 2], ['Quorum', 'quorum', 4]] });
  const listed = await marksOf(page.locator('.witem'));
  await chip(page, 'corrected').click();
  listed.push(...await marksOf(page.locator('.witem')));
  await chip(page, 'all').click();
  assert.deepEqual(await marksOf(page.locator('#lines .fix')), listed.sort());
  assert.equal(await page.locator('[data-line="2"] .fix .wl-heard').textContent(), 'export');
  await page.getByRole('button', { name: 'Possible error 2: Quorum, maybe quorum' }).waitFor();
  await page.getByRole('searchbox', { name: 'Find in this transcript' }).fill('export');
  await page.getByText('2 matches').waitFor(); // words that show twice are found once
  await context.close();
});

test('the whole transcript: a press on a mark keeps the typed words of the line', async () => {
  const { context, page, calls } = await open(DESKTOP);
  await chip(page, 'all').click();
  const marks = page.locator('[data-line="5"] .fix');
  await marks.first().click();
  await page.locator('[data-line="5"]').getByRole('button', { name: 'Type it' }).click();
  const field = page.getByRole('textbox', { name: 'Line 5 text' });
  await field.fill('half typed');
  for (const mark of [marks.nth(1), marks.first()]) {
    await mark.click();
    assert.equal(await field.inputValue(), 'half typed');
    assert.equal(await field.evaluate((e) => e === document.activeElement), true);
  }
  assert.equal(calls.length, 0);
  await context.close();
});

test('the whole transcript: Find skips the crossed out words, and Next correction visits each mark', async () => {
  const { context, page } = await open(DESKTOP);
  await chip(page, 'all').click();
  const find = page.getByRole('searchbox', { name: 'Find in this transcript' });
  await find.fill('exsport');
  await page.getByText('No matches').waitFor();
  await find.fill('export');
  await page.getByText('2 matches').waitFor(); // the corrected word of line 2 and the word of line 3
  assert.equal(await page.locator('.wl-now mark.hit').textContent(), 'export');
  await find.fill('');
  const seen = [];
  for (let i = 0; i < 5; i++) {
    await page.getByRole('button', { name: 'Next correction' }).click();
    seen.push(await page.evaluate(() => `${document.activeElement.closest('.wline').dataset.line} ${document.activeElement.querySelector('.wnum').textContent}`));
  }
  assert.deepEqual(seen, ['2 1', '3 2', '4 1', '5 2', '5 3']);
  await context.close();
});

test('phone: the answers of the active row are in the bar, the next open one follows, and Check opens another', async () => {
  const { context, page } = await open(PHONE, { hasTouch: true });
  const inBar = () => page.locator('.rec-bar .wl-ans').allTextContents();
  const shown = () => page.locator('.witem').evaluateAll((items) => items.map((li) => [...li.querySelectorAll('button:not(.play, .wl-likely)')].filter((b) => b.getClientRects().length).map((b) => b.textContent).join('|')));
  await page.locator('.rec-bar .wl-ans').first().waitFor();
  assert.deepEqual(await inBar(), ['Use it', 'Keep', 'Type']);
  assert.deepEqual(await shown(), ['', 'Check', 'Check']);
  const widths = await page.locator('.rec-bar .wl-ans').evaluateAll((b) => b.map((x) => Math.round(x.getBoundingClientRect().width)));
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, `equal parts: ${widths}`);
  assert.equal(await item(page, 1).locator('.wl-text').evaluate((e) => getComputedStyle(e).fontSize), '17px');
  await page.locator('.rec-bar').getByRole('button', { name: 'Keep “Tattle”' }).click();
  await item(page, 1).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  assert.deepEqual(await inBar(), ['Keep', 'Type'], 'no suggestion: no Use it');
  assert.deepEqual(await shown(), ['Undo', '', 'Check']);
  await choose(page, 3);
  assert.deepEqual(await inBar(), ['Use it', 'Keep', 'Type']);
  assert.deepEqual(await shown(), ['Undo', 'Check', '']);
  await item(page, 2).locator('.wl-likely').click(); // "?" opens the field
  await page.getByRole('textbox', { name: 'Line 5 text' }).waitFor();
  assert.deepEqual(await inBar(), [], 'the field has its own buttons');
  await noSideways(page);
  await context.close();
});

test('phone: the bar has the answers and the waiting update, and goes when nothing is left', async () => {
  const { context, page } = await open(PHONE, { hasTouch: true });
  await page.locator('.rec-bar').getByRole('button', { name: 'Use “Tatl”' }).click();
  await page.locator('.rec-bar').getByText('1 change. I update the text when you are done.').waitFor();
  await page.locator('.rec-bar').getByRole('button', { name: 'Update the text now' }).waitFor();
  await page.locator('.rec-bar').getByRole('button', { name: 'Keep “Kees”' }).waitFor(); // the next row's answers can come after the notice
  assert.equal(await page.locator('.rec-bar .wl-ans').count(), 2);
  await noSideways(page);
  await chip(page, 'all').click();
  assert.equal(await page.locator('.rec-bar .wl-ans').count(), 0);
  await context.close();
});

test('phone: no answers in the bar and no keys while the text is written; they return without a reload', async () => {
  const work = { busy: true };
  const { context, page, calls } = await open(PHONE, { hasTouch: true }, { work });
  const answers = page.locator('.rec-bar .wl-ans');
  await page.getByText('I am working on this recording. You can edit when I am done.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/writing-390.png` });
  assert.equal(await answers.count(), 0);
  assert.equal(await page.locator('.rec-bar').isVisible(), false);
  for (const key of ['1', '2', '3']) await page.keyboard.press(key);
  await page.waitForTimeout(200); // a request would have left by now
  assert.equal(calls.length, 0);
  assert.equal(await page.locator('.witem input').count(), 0, '3 opens no field');
  work.busy = false;
  await page.clock.fastForward(31000); // the next poll says so
  await answers.first().waitFor();
  assert.deepEqual(await answers.allTextContents(), ['Use it', 'Keep', 'Type']);
  assert.equal(await answers.first().isEnabled(), true);
  await context.close();
});

test('desktop: one row is active, with its answers as words and keys; the others have a label and Check', async () => {
  const { context, page } = await open(DESKTOP);
  assert.deepEqual(await page.locator('.witem .wl-ans').allTextContents(), ['Use “Tatl”1', 'Keep “Tattle”2', 'Type it3']);
  assert.equal(await item(page, 1).locator('.wl-likely').count(), 0);
  assert.equal(await item(page, 3).locator('.wl-likely').textContent(), 'Monday');
  assert.deepEqual(await page.locator('.witem .wl-open').allTextContents(), ['Check', 'Check']);
  for (const b of await page.locator('.witem button:not(.play)').all()) assert.ok((await b.boundingBox()).height >= 44, await b.textContent());
  await context.close();
});

test('the keys 1, 2, 3 and the arrows, but not while the owner types', async () => {
  const { context, page, calls } = await open(DESKTOP);
  const on = () => page.locator('.witem.on .wl-num').textContent();
  await page.keyboard.press('ArrowDown');
  assert.equal(await on(), '2');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown'); // the last one stays
  assert.equal(await on(), '3');
  await page.keyboard.press('ArrowUp');
  assert.equal(await on(), '2');
  await page.keyboard.press('2'); // no suggestion: Keep is 1, Type it is 2
  const field = page.getByRole('textbox', { name: 'Line 5 text' });
  await field.fill('');
  await page.keyboard.type('123');
  await page.keyboard.press('ArrowUp');
  assert.equal(await field.inputValue(), '123');
  assert.equal(await on(), '2');
  assert.equal(calls.length, 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('1'); // Keep
  await item(page, 2).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  assert.deepEqual(calls.at(-1).body, { checked: ['Kees'] });
  await page.locator('.witem.on .wl-num', { hasText: '3' }).waitFor();
  await page.keyboard.press('1'); // the last one: Use “Monday”
  await item(page, 3).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  await page.locator('.witem.on .wl-num', { hasText: '1' }).waitFor(); // the list starts again with the one that is open
  await page.keyboard.press('3');
  await page.getByRole('textbox', { name: 'Line 4 text' }).press('Escape');
  await page.keyboard.press('2');
  await page.getByText('Thank you. Nothing left to check.').waitFor();
  assert.equal(await page.locator('.witem.on, .witem .wl-ans').count(), 0);
  await context.close();
});

test('the keyboard alone answers, types and leaves a field', async () => {
  for (const viewport of [DESKTOP, PHONE]) {
    const { context, page, calls } = await open(viewport);
    const keys = viewport === DESKTOP;
    await page.getByRole('button', { name: 'Keep “Tattle”' }).focus();
    await page.keyboard.press('Enter');
    // The focus goes to the first answer of the next row: in the row, or in the bar of a phone.
    await page.waitForFunction(() => document.activeElement.getAttribute('aria-label') === 'Keep “Kees”');
    await page.getByRole('button', { name: 'Type it' }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await focused(page), '2 Line 5 text');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.witem input').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.textContent), keys ? 'Type it2' : 'Type');
    assert.equal(calls.length, 1);
    await context.close();
  }
});

test('the other buttons wait while an answer is saved, so no press is lost', async () => {
  let release;
  const { context, page, calls } = await open(DESKTOP, {}, { hold: new Promise((r) => { release = r; }) });
  await answer(page, 1, 'Keep');
  const next = item(page, 3).getByRole('button', { name: 'Use “Monday”' });
  assert.equal(await next.getAttribute('aria-disabled'), 'true');
  release();
  await next.click(); // Playwright waits until it is enabled
  await item(page, 3).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  assert.equal(calls.length, 2);
  await context.close();
});

test('a possible error without a line has no number and is not counted', async () => {
  const { context, page } = await open(DESKTOP, {}, { doubts: [...DOUBTS, ['Quorum', 'quorum', null]] });
  const numbers = await page.locator('.wl-num').allTextContents();
  assert.equal(await label(page, 'unsure'), `Not sure ${Math.max(...numbers.map(Number))}`);
  await page.getByText('I could not find these in the text.').waitFor();
  const lost = page.locator('.wl-lost .witem');
  assert.match(await lost.innerText(), /Quorum/);
  assert.equal(await lost.locator('button, .wl-num').count(), 0);
  await chip(page, 'corrected').click();
  assert.equal(await page.locator('.wl-lost').isVisible(), false);
  await context.close();
});

test('Change it on a correction leaves the possible error of the line open, also after Put it back', async () => {
  // Line 3 has a correction of Claude and a possible error.
  const { context, page, calls } = await open(DESKTOP, {}, { doubts: [['Thursday', 'Tuesday', 3]] });
  await answer(page, 1, 'Keep');
  await item(page, 1).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  await chip(page, 'corrected').click();
  await choose(page, 2);
  await answer(page, 2, /^Put “.*” back$/);
  await item(page, 2).locator('.wl-done', { hasText: 'Put back' }).waitFor();
  await chip(page, 'unsure').click();
  assert.equal(await page.locator('.witem').count(), 0, 'the kept answer stays after the revert');
  await chip(page, 'corrected').click();
  await item(page, 2).getByRole('button', { name: 'Undo all in this sentence' }).click();
  await answer(page, 2, 'Change it');
  await page.getByRole('textbox', { name: 'Line 3 text' }).fill('I can have it ready by Thursday.');
  await page.keyboard.press('Enter');
  await item(page, 2).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  assert.deepEqual(calls.at(-1).body, { after: 'Bram: I can have it ready by Thursday.', checked: [] });
  await chip(page, 'unsure').click();
  assert.equal(await label(page, 'unsure'), 'Not sure 1');
  await context.close();
});

test('Change it on a line with a possible error answers the correction, and Undo then takes back the whole sentence', async () => {
  const { context, page } = await open(DESKTOP, {}, { doubts: [['Thursday', 'Tuesday', 3]] });
  await chip(page, 'corrected').click();
  await choose(page, 2);
  await answer(page, 2, 'Change it');
  await page.getByRole('textbox', { name: 'Line 3 text' }).fill(`${LINES[2].slice('Bram: '.length)} Really.`);
  await page.keyboard.press('Enter');
  await item(page, 2).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  assert.equal(await label(page, 'corrected'), 'Corrected 1');
  await chip(page, 'unsure').click();
  await answer(page, 1, 'Keep');
  await item(page, 1).getByRole('button', { name: 'Undo all in this sentence' }).waitFor();
  await context.close();
});

test('no field opens while a save runs, so no typed text is lost', async () => {
  let release;
  const { context, page } = await open(DESKTOP, {}, { hold: new Promise((r) => { release = r; }) });
  await answer(page, 1, 'Keep');
  // Playwright does not click an aria-disabled button, a person can.
  await item(page, 1).getByRole('button', { name: 'Type it' }).evaluate((b) => b.click());
  await item(page, 2).locator('.wl-likely').evaluate((b) => b.click()); // "?" opens the field
  assert.equal(await page.locator('.witem input').count(), 0);
  release();
  await item(page, 1).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  await context.close();
});

test('Undo says when it takes back more than one answer of the sentence', async () => {
  const { context, page } = await open(DESKTOP);
  await choose(page, 2);
  await answer(page, 2, 'Keep');
  await item(page, 2).getByRole('button', { name: 'Undo', exact: true }).waitFor();
  await answer(page, 3, 'Keep');
  await item(page, 3).getByRole('button', { name: 'Undo all in this sentence' }).waitFor();
  await item(page, 2).getByRole('button', { name: 'Undo all in this sentence' }).click();
  await item(page, 2).getByRole('button', { name: 'Keep' }).waitFor();
  await item(page, 3).locator('.wl-open').waitFor();
  assert.equal(await label(page, 'unsure'), 'Not sure 3');
  await context.close();
});

test('an open field hides the answers of its row, and Cancel brings them back', async () => {
  const { context, page, calls } = await open(DESKTOP);
  const row = item(page, 1);
  await row.getByRole('button', { name: 'Type it' }).click();
  assert.equal(await row.locator('.wl-actions button:visible').count(), 0);
  await row.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await row.locator('.wl-actions button:visible').count(), 3);
  assert.equal(calls.length, 0);
  await context.close();
});

test('a field warns before it replaces a line that another answer changed', async () => {
  const { context, page, calls } = await open(DESKTOP);
  await choose(page, 2);
  await answer(page, 2, 'Type it');
  await choose(page, 3);
  await answer(page, 3, 'Use “Monday”');
  await item(page, 3).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  await item(page, 2).getByRole('button', { name: 'Save' }).click();
  await item(page, 2).getByRole('alert').getByText('The line changed to').waitFor();
  assert.equal(calls.length, 1);
  await context.close();
});

test('one row is active, also while another row has an open field', async () => {
  for (const viewport of [DESKTOP, PHONE]) {
    const { context, page } = await open(viewport);
    const active = () => page.locator('.witem.on').evaluateAll((rows) => rows.map((li) => li.dataset.line));
    await choose(page, 2);
    await answer(page, 2, /Type/);
    await choose(page, 3);
    assert.equal(await page.locator('.witem input').count(), 1);
    assert.deepEqual(await active(), ['5']);
    assert.equal(await page.locator('.wl-perch').count(), 1);
    assert.equal(await item(page, 3).locator('.wl-perch').count(), 1);
    await page.locator('.witem.on .wl-actions, .rec-bar .wl-actions').getByRole('button', { name: 'Use “Monday”' }).click();
    await item(page, 3).locator('.wl-done').waitFor();
    assert.equal(await page.locator('.witem.on').count(), 1);
    assert.equal(await page.locator('.wl-perch').count(), 1);
    await context.close();
  }
});

test('a key answer with the focus on the tab brings the next row into view', async () => {
  const { context, page } = await open({ width: 1440, height: 420 });
  await page.getByRole('tab', { name: 'Word for word' }).focus();
  await page.evaluate(() => scrollTo(0, 0));
  const inView = () => page.locator('.witem.on').evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight + 1; });
  await page.keyboard.press('1');
  await item(page, 1).locator('.wl-done').waitFor();
  await page.locator('.witem.on .wl-num', { hasText: '2' }).waitFor();
  assert.equal(await inView(), true);
  await context.close();
});

test('a row that the owner opens during a save stays active', async () => {
  let release;
  const { context, page, calls } = await open(DESKTOP, {}, { hold: new Promise((r) => { release = r; }) });
  await answer(page, 1, 'Keep “Tattle”');
  await choose(page, 3);
  release();
  await item(page, 1).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  assert.equal(await page.locator('.witem.on .wl-num').textContent(), '3');
  assert.equal(await item(page, 2).locator('.wl-open').count(), 1);
  await page.keyboard.press('1'); // Use “Monday”, of row 3
  await item(page, 3).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  assert.equal(calls.at(-1).path, '/api/recordings/w1/corrections/5');
  await context.close();
});

test('the whole transcript: the keys 1, 2, 3 answer the box under a line, also from its mark or from nothing', async () => {
  for (const from of ['mark', 'body']) {
    const { context, page, calls } = await open(DESKTOP);
    await chip(page, 'all').click();
    const mark = page.locator('[data-line="4"] .fix');
    await mark.click();
    await page.locator('[data-line="4"] .wbox .wl-ans').first().waitFor();
    if (from === 'mark') await mark.focus();
    else await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('1'); // Use “Tatl”
    await page.locator('[data-line="4"] .fix ins', { hasText: 'Tatl' }).waitFor();
    assert.deepEqual(calls.map((c) => c.body.checked), [['Tattle']], from);
    await context.close();
  }
});

test('the whole transcript: a box that Escape closed takes no key', async () => {
  const { context, page, calls } = await open(DESKTOP);
  await chip(page, 'all').click();
  await page.locator('[data-line="4"] .fix').click();
  await page.locator('[data-line="4"] .wbox .wl-ans').first().waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.wbox .wl-ans').count(), 0);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('1');
  await page.keyboard.press('2');
  assert.equal(calls.length, 0);
  await context.close();
});

test('a poll keeps an open field and the focus', async () => {
  const { context, page } = await open(DESKTOP);
  await choose(page, 2);
  await answer(page, 2, 'Type it');
  await page.keyboard.type('half typed');
  await item(page, 1).locator('.wl-open').evaluate((b) => b.click()); // the focus goes to row 1
  await item(page, 1).getByRole('button', { name: 'Keep' }).evaluate((b) => { document.querySelector('.witem input').focus(); b.click(); }); // saves and polls
  await item(page, 1).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Line 5 text' }).inputValue(), 'half typed');
  assert.equal(await focused(page), '2 Line 5 text');
  await context.close();
});

test('the arrows in Corrected go on from the row that was answered', async () => {
  const raw = { ...RAW, 4: LINES[3].replace('check', 'chek'), 5: LINES[4].replace('talk', 'tolk') };
  const { context, page } = await open(DESKTOP, {}, { doubts: [['Tatl', '', null]], raw }); // the helper waits for a row
  await chip(page, 'corrected').click();
  await choose(page, 3);
  await page.keyboard.press('1'); // Put “chek” back
  await item(page, 3).locator('.wl-done').waitFor();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('.witem.on .wl-num').textContent(), '4');
  await page.keyboard.press('ArrowUp'); // past the answered row
  assert.equal(await page.locator('.witem.on .wl-num').textContent(), '2');
  await context.close();
});

for (const [name, viewport] of [['desktop', { width: 1440, height: 420 }], ['phone', { width: 390, height: 600 }]]) {
  test(`${name}: the next row ends above the bar at the bottom`, async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `Mara: invented line ${i + 1} about Tattle`);
    const { context, page } = await open(viewport, {}, { lines, doubts: lines.map((_, i) => ['Tattle', 'Tatl', i + 1]), raw: {} });
    await page.getByRole('tab', { name: 'Word for word' }).focus();
    const bar = page.locator(name === 'phone' ? '.rec-bar' : '#updateBar');
    for (let n = 1; n <= 8; n++) {
      await page.keyboard.press('1');
      await item(page, n).locator('.wl-done').waitFor();
      await page.locator('.witem.on .wl-num', { hasText: `${n + 1}` }).waitFor();
      await bar.getByRole('button', { name: 'Update the text now' }).waitFor();
      const [bottom, top] = [await page.locator('.witem.on').evaluate((e) => e.getBoundingClientRect().bottom), await bar.evaluate((e) => e.getBoundingClientRect().top)];
      if (n > 1) assert.ok(bottom <= top + 1, `row ${n + 1} ends at ${bottom}, the bar starts at ${top}`);
    }
    await context.close();
  });
}

test('3000 lines: the list opens, and the next row follows, within the limit', async () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `Mara: invented line ${i + 1}${i % 100 === 0 ? ' about Tattle' : ''}`);
  const doubts = lines.flatMap((l, i) => (i % 100 === 0 ? [['Tattle', 'Tatl', i + 1]] : []));
  const { context, page } = await open(DESKTOP, {}, { doubts, lines });
  assert.equal(await page.locator('.witem').count(), 30);
  // Measured in the page: the trips between the test and the browser do not count.
  const { ms, on } = await page.evaluate(() => {
    const t0 = performance.now();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const on = document.querySelector('.witem.on .wl-num').textContent;
    document.body.getBoundingClientRect(); // the layout counts
    return { ms: performance.now() - t0, on };
  });
  assert.equal(on, '2');
  assert.ok(ms < 300, `the next row opens at once: ${ms} ms`);
  await page.keyboard.press('2');
  await item(page, 2).locator('.wl-done', { hasText: 'Kept' }).waitFor();
  await page.locator('.witem.on .wl-num', { hasText: '3' }).waitFor();
  await context.close();
});

test('axe finds nothing in the lists, in light and dark mode', async () => {
  for (const colorScheme of ['light', 'dark']) {
    for (const viewport of [DESKTOP, PHONE]) {
      const { context, page } = await open(viewport, { colorScheme, reducedMotion: 'reduce' });
      for (const filter of ['unsure', 'corrected', 'all']) {
        await chip(page, filter).click();
        const { violations } = await new AxeBuilder({ page }).include('#corrections').analyze();
        assert.deepEqual(violations.map((v) => `${v.id}: ${v.nodes[0].html}`), [], `${colorScheme} ${viewport.width} ${filter}`);
      }
      await context.close();
    }
  }
});

// The proof pictures of the pull request, with invented names and text.
test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const dir = process.env.E2E_SHOTS;
  for (const viewport of [DESKTOP, PHONE]) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page } = await open(viewport, { colorScheme, reducedMotion: 'reduce' });
      for (const filter of ['unsure', 'corrected', 'all']) {
        await chip(page, filter).click();
        await page.locator('#corrections').screenshot({ path: `${dir}/${filter}-${viewport.width}-${colorScheme}.png` });
      }
      await context.close();
    }
  }
  const { context, page } = await open(PHONE, { hasTouch: true });
  await page.locator('.rec-bar').getByRole('button', { name: 'Type it' }).click();
  await page.locator('#corrections').screenshot({ path: `${dir}/field-390.png` });
  await context.close();
});

test('a suggestion that contains the heard words is shown as Changed and leaves the correction of the line open', async () => {
  // Line 2 has a correction of Claude and a possible error.
  const { context, page, calls } = await open(DESKTOP, {}, { doubts: [['January', 'January 2027', 2]] });
  await answer(page, 1, 'Use “January 2027”');
  await item(page, 1).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  assert.equal(await item(page, 1).locator('del').textContent(), 'January');
  assert.equal(await item(page, 1).locator('ins').textContent(), 'January 2027');
  await chip(page, 'corrected').click();
  assert.equal(await label(page, 'corrected'), 'Corrected 2');
  await answer(page, 1, /^Put “/);
  await item(page, 1).locator('.wl-done', { hasText: 'Put back' }).waitFor();
  assert.deepEqual(calls.at(-1).body, { after: LINES[1].replace('export', 'exsport').replace('January', 'January 2027'), checked: [], putBack: true });
  await context.close();
});

const bar = (page) => page.locator('.retext');
const change = async (page, n, button = 'Use') => {
  await item(page, n).locator('.wl-open').click({ timeout: 500 }).catch(() => {}); // only a row that is not active has it
  // The answers of the active row are in it, on a phone in the bar.
  await page.locator(`.witem.on .wl-ans.how-${button.toLowerCase()}, .rec-bar .wl-ans.how-${button.toLowerCase()}`).click();
  await item(page, n).locator('.wl-done', { hasText: button === 'Keep' ? 'Kept' : 'Changed' }).waitFor();
};
const waitForStarts = async (page, starts, n) => {
  for (let i = 0; i < 100 && starts.length < n; i++) await page.waitForTimeout(20);
  await page.waitForTimeout(200); // a second request would have left by now
  assert.deepEqual(starts, Array(n).fill('POST'));
};

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  test(`${name}: the bar counts the changed lines, and the last possible error starts one update`, async () => {
    let release;
    const { context, page, starts } = await open(viewport, {}, { retryHold: new Promise((r) => { release = r; }) });
    assert.equal(await bar(page).isVisible(), false);
    await change(page, 1);
    await bar(page).getByText('1 change. I update the text when you are done.').waitFor();
    assert.equal(await page.locator('#correctionNote').isVisible(), false);
    await noSideways(page);
    await change(page, 2, 'Keep');
    assert.equal(starts.length, 0);
    await answer(page, 3, 'Use “Monday”'); // its mint label, or its answer
    await bar(page).getByText('I am updating the text with your 2 changes.').waitFor();
    await holds(page, async () => (await import('/lib/light.js')).state().seat?.id === 'updateSeat');
    release();
    await bar(page).waitFor({ state: 'hidden' });
    await waitForStarts(page, starts, 1);
    await context.close();
  });
}

test('the button starts one update, also when pressed twice', async () => {
  let release;
  const { context, page, starts } = await open(DESKTOP, {}, { retryHold: new Promise((r) => { release = r; }) });
  await change(page, 1);
  await bar(page).getByRole('button', { name: 'Update the text now' }).evaluate((b) => { b.click(); b.click(); });
  await waitForStarts(page, starts, 1);
  await page.evaluate(() => dispatchEvent(new Event('pagehide'))); // leaving while it starts adds nothing
  release();
  await bar(page).waitFor({ state: 'hidden' });
  await waitForStarts(page, starts, 1);
  await context.close();
});

test('closing the tab or going to another page starts one update', async () => {
  for (const leave of ['goto', 'close']) {
    const { context, page } = await open(DESKTOP);
    // Playwright does not see a request that leaves while the page unloads, so the page writes down each call.
    await page.evaluate(() => {
      localStorage.removeItem('starts');
      const send = window.fetch;
      window.fetch = (url, init) => {
        if (String(url).endsWith('/retry')) localStorage.setItem('starts', `${localStorage.getItem('starts') ?? ''}${init.method} ${init.keepalive};`);
        return send(url, init);
      };
    });
    await change(page, 1);
    await bar(page).waitFor();
    const reader = await context.newPage();
    await reader.goto(`${base}/settings.html`);
    if (leave === 'close') await page.close({ runBeforeUnload: true });
    else await page.goto(`${base}/settings.html`);
    await reader.waitForFunction(() => localStorage.getItem('starts'));
    await reader.waitForTimeout(300);
    assert.equal(await reader.evaluate(() => localStorage.getItem('starts')), 'POST true;', leave);
    await context.close();
  }
});

test('leaving to another recording starts one update', async () => {
  const { context, page, starts } = await open(DESKTOP);
  const other = { ...REC, id: 'w2', title: 'Planning' };
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [REC, other] }));
  await page.route('**/api/recordings/w2', (route) => route.fulfill({ json: other }));
  await page.goto(`${base}/?open=w1`);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await change(page, 1);
  await bar(page).waitFor();
  assert.equal(starts.length, 0);
  await page.locator('li[data-id="w2"] a.row').click();
  await waitForStarts(page, starts, 1);
  await context.close();
});

test('leaving before the save and the refresh end starts one update', async () => {
  for (const at of ['save', 'refresh']) {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { context, page, calls, starts } = await open(DESKTOP, {}, at === 'save' ? { hold: gate } : {});
    const other = { ...REC, id: 'w2', title: 'Planning' };
    await page.route('**/api/recordings', (route) => route.fulfill({ json: [REC, other] }));
    await page.route('**/api/recordings/w2', (route) => route.fulfill({ json: other }));
    await page.goto(`${base}/?open=w1`);
    await page.getByRole('tab', { name: 'Word for word' }).click();
    await item(page, 1).waitFor();
    if (at === 'refresh') await page.route('**/api/recordings/w1', async (route) => { await gate; return route.abort(); });
    const answered = at === 'refresh' && page.waitForResponse('**/corrections/**');
    await answer(page, 1, /^Use “/);
    if (at === 'refresh') await answered;
    else await page.waitForTimeout(100);
    assert.equal(calls.length, 1);
    await page.locator('li[data-id="w2"] a.row').click();
    if (at === 'save') {
      await waitForStarts(page, starts, 0); // the start does not pass the save
      release();
    }
    await waitForStarts(page, starts, 1);
    release();
    await context.close();
  }
});

// Holds each save from here on, until the returned function is called.
const holdSaves = async (page) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  await page.route('**/api/recordings/w1/corrections/**', async (route) => { await gate; return route.fallback(); });
  return release;
};

test('the button waits for a save that runs, and then starts one update', async () => {
  for (const then of ['stay', 'leave']) {
    const { context, page, starts } = await open(DESKTOP);
    const other = { ...REC, id: 'w2', title: 'Planning' };
    await page.route('**/api/recordings', (route) => route.fulfill({ json: [REC, other] }));
    await page.route('**/api/recordings/w2', (route) => route.fulfill({ json: other }));
    await page.goto(`${base}/?open=w1`);
    await page.getByRole('tab', { name: 'Word for word' }).click();
    await change(page, 1);
    const release = await holdSaves(page);
    await answer(page, 3, 'Use “Monday”');
    await bar(page).getByRole('button', { name: 'Update the text now' }).evaluate((b) => { b.click(); b.click(); });
    if (then === 'leave') await page.locator('li[data-id="w2"] a.row').click();
    await waitForStarts(page, starts, 0);
    release();
    await waitForStarts(page, starts, 1);
    await context.close();
  }
});

test('a page that closes during a save starts one update at once', async () => {
  const { context, page, starts } = await open(DESKTOP);
  const release = await holdSaves(page);
  await answer(page, 1, /^Use “/);
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await waitForStarts(page, starts, 1);
  release();
  await item(page, 1).locator('.wl-done', { hasText: 'Changed' }).waitFor();
  await waitForStarts(page, starts, 1);
  await context.close();
});

test('a start that waits for an open field follows when the field closes', async () => {
  for (const close of ['Cancel', 'Save']) {
    const { context, page, starts } = await open(DESKTOP);
    await change(page, 1);
    await chip(page, 'all').click();
    await page.locator('.wline[data-line="2"] .fix').click();
    await page.locator('.wbox').getByRole('button', { name: 'Change it' }).click();
    await page.keyboard.type('half typed');
    await chip(page, 'unsure').click();
    await change(page, 1, 'Keep'); // the filter shows the two open items again
    await answer(page, 2, /^Use “/);
    await bar(page).getByText('Save or cancel your open field first.').waitFor();
    await waitForStarts(page, starts, 0);
    await chip(page, 'all').click();
    await page.locator('.wline').getByRole('button', { name: close, exact: true }).click();
    await waitForStarts(page, starts, 1);
    assert.equal(await page.getByText('Save or cancel your open field first.').count(), 0, close);
    await context.close();
  }
});

test('keeping words starts nothing and shows no bar', async () => {
  const { context, page, starts } = await open(DESKTOP);
  for (const n of [1, 2, 3]) await change(page, n, 'Keep');
  await page.getByText('Thank you. Nothing left to check.').waitFor();
  assert.equal(await bar(page).isVisible(), false);
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await waitForStarts(page, starts, 0);
  await context.close();
});

test('an open field with typed text starts nothing', async () => {
  const { context, page, starts } = await open(DESKTOP);
  await change(page, 1);
  await answer(page, 2, 'Type it'); // the next row is open
  await page.keyboard.type('half typed');
  await bar(page).getByRole('button', { name: 'Update the text now' }).click();
  await bar(page).getByRole('alert').getByText('Save or cancel your open field first.').waitFor();
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await waitForStarts(page, starts, 0);
  await context.close();
});

test('a refused start says so and can be tried again', async () => {
  for (const retry of [409, 'network']) {
    const { context, page, starts } = await open(DESKTOP, {}, { retry: 409 });
    if (retry === 'network') await context.route('**/api/recordings/w1/retry', (route) => { starts.push(route.request().method()); return route.abort(); });
    await change(page, 1);
    const button = bar(page).getByRole('button', { name: 'Update the text now' });
    await button.click();
    await bar(page).getByText('I could not start. Try again.').waitFor();
    await button.click();
    await waitForStarts(page, starts, 2);
    await context.close();
  }
});

test('with an own version the update waits for the button and asks first', async () => {
  const { context, page, starts } = await open(DESKTOP, {}, { own: true });
  const asked = [];
  let yes = false;
  page.on('dialog', (d) => { asked.push(d.message()); return yes ? d.accept() : d.dismiss(); });
  await change(page, 1);
  await change(page, 2, 'Keep');
  await answer(page, 3, /^Use “/); // the last possible error
  await bar(page).getByText('Your own changes in the text will be replaced when I update it.').waitFor();
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await waitForStarts(page, starts, 0);
  const button = bar(page).getByRole('button', { name: 'Update the text now' });
  await button.click();
  await waitForStarts(page, starts, 0);
  yes = true;
  await button.click();
  await bar(page).waitFor({ state: 'hidden' });
  assert.deepEqual(starts, ['POST?replaceEdits=true']);
  assert.deepEqual(asked, Array(2).fill('Your own changes in the text will be replaced. Continue?'));
  await context.close();
});

test('pictures of the bar', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const [viewport, colorScheme] of [[DESKTOP, 'light'], [PHONE, 'light'], [DESKTOP, 'dark'], [PHONE, 'dark']]) {
    const { context, page } = await open(viewport, { colorScheme, reducedMotion: 'reduce' }, { retryHold: new Promise(() => {}) });
    await change(page, 1);
    await bar(page).waitFor();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/bar-${viewport.width}-${colorScheme}.png` });
    await bar(page).getByRole('button').click();
    await bar(page).getByText('I am updating the text').waitFor();
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/updating-${viewport.width}-${colorScheme}.png` });
    const { violations } = await new AxeBuilder({ page }).include('.retext').analyze();
    assert.deepEqual(violations.map((v) => v.id), []);
    await context.close();
  }
});

test('360 px: the chosen filter is a sheet with a check and no line, and no filter text is cut off', async () => {
  for (const colorScheme of ['light', 'dark']) {
    const { context, page } = await open({ width: 360, height: 740 }, { colorScheme });
    const filters = await page.locator('.wl-filters button').evaluateAll((list) => list.map((b) => ({ on: b.getAttribute('aria-pressed') === 'true', clipped: b.scrollWidth > b.clientWidth, h: b.getBoundingClientRect().height, check: getComputedStyle(b, '::before').maskImage !== 'none', line: getComputedStyle(b).boxShadow.includes('inset') })));
    for (const f of filters) assert.deepEqual([f.clipped, f.h >= 44, f.check, f.line], [false, true, f.on, false], JSON.stringify(filters));
    const bad = (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    assert.deepEqual(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), []);
    await noSideways(page);
    await context.close();
  }
});
