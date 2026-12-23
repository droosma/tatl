// Run: node web/e2e/words.e2e.mjs. The Word for word tab: the numbered lists, the phone, the keyboard, axe and the proof pictures (E2E_SHOTS=<dir>).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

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
async function open(viewport, options = {}, { fail = false, hold = null, doubts = DOUBTS, retry = 202, retryHold = null, own = false } = {}) {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const edits = {}, calls = [], starts = [];
  let queued = false;
  const text = (line) => (edits[line]?.revert ? RAW[line] : edits[line]?.after ?? LINES[line - 1]);
  const state = (heard, line) => {
    const e = edits[line];
    if (!e?.checked) return e?.after ? 'changed' : 'open';
    if (!e.checked.includes(heard)) return 'open';
    return e.changed.includes(heard) ? 'changed' : 'kept';
  };
  const corrections = () => ({
    canEdit: true, skipped: [],
    changes: [2, 3].map((line) => ({ line, before: RAW[line], after: text(line), claudeAfter: LINES[line - 1], edit: edits[line]?.revert ? 'reverted' : edits[line]?.after ? 'edited' : null, changed: edits[line]?.correctionChanged === true })),
    doubts: doubts.map(([heard, likely, line]) => ({ heard, likely, lines: line == null ? [] : [{ line, before: LINES[line - 1], after: edits[line]?.after ?? LINES[line - 1], edit: edits[line]?.after ? 'edited' : null, state: state(heard, line) }] })),
  });
  // As the host: the output is outdated while a line differs, and a start queues the recording.
  const outdated = () => Object.keys(edits).some((line) => text(Number(line)) !== LINES[line - 1]);
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: { ...REC, state: queued ? 'Queued' : 'Done', outputOutdated: outdated(), outputEdited: own } }));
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
  await page.route('**/api/recordings/w1/artifacts/**', (route) => route.fulfill({ body: LINES.map((_, i) => text(i + 1)).join('\n'), contentType: 'text/plain' }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }] }));
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [REC] }));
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
    assert.equal(await item(page, 1).locator('.wl-likely').textContent(), 'Tatl');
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
    await item(page, 1).getByRole('button', { name: 'Use “Tatl”' }).click();
    await item(page, 1).getByText('Changed.').waitFor();
    assert.deepEqual(calls.at(-1), { method: 'PUT', path: '/api/recordings/w1/corrections/4', body: { after: 'Bram: Then Mara can check the numbers with the Tatl app.', checked: ['Tattle'] } });
    assert.equal(await label(page, 'unsure'), 'Not sure 2');
    await item(page, 2).getByRole('button', { name: 'Keep' }).click();
    await item(page, 2).getByText('Kept as it was.').waitFor();
    assert.deepEqual(calls.at(-1).body, { checked: ['Kees'] });
    await item(page, 3).getByRole('button', { name: 'Type', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Line 5 text' });
    await input.fill('Fine. We talk again with Kees on Friday.');
    await item(page, 3).getByRole('button', { name: 'Save' }).click();
    await item(page, 3).getByText('Changed.').waitFor();
    assert.deepEqual(calls.at(-1).body, { after: 'Mara: Fine. We talk again with Kees on Friday.', checked: ['Munday'] });
    await page.getByText('Thank you. Nothing left to check.').waitFor();
    assert.equal(await label(page, 'unsure'), 'Not sure 0');
    await item(page, 1).getByRole('button', { name: 'Undo' }).click();
    await item(page, 1).locator('.wl-likely').waitFor();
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
    await item(page, 1).getByRole('button', { name: 'Put it back' }).click();
    await item(page, 1).getByText('Put back.').waitFor();
    assert.deepEqual(calls.at(-1).body, { revert: true });
    await item(page, 2).getByRole('button', { name: 'Change it' }).click();
    await page.getByRole('textbox', { name: 'Line 3 text' }).fill('Changed by me.');
    await page.keyboard.press('Enter');
    await item(page, 2).getByText('Changed.').waitFor();
    assert.deepEqual(calls.at(-1).body, { after: 'Bram: Changed by me.' });
    assert.equal(await label(page, 'corrected'), 'Corrected 0');
    await context.close();
  });

  test(`${name}: a failed save says so and keeps the item open`, async () => {
    const { context, page } = await open(viewport, {}, { fail: true });
    await item(page, 1).getByRole('button', { name: 'Keep' }).click();
    await item(page, 1).getByRole('alert').getByText('Not saved. Try again.').waitFor();
    assert.equal(await item(page, 1).getByRole('button', { name: 'Keep' }).isEnabled(), true);
    assert.equal(await label(page, 'unsure'), 'Not sure 3');
    await context.close();
  });
}

const marksOf = (rows) => rows.evaluateAll((els) => els.map((e) => [e.querySelector('.wl-num, .wnum').textContent, ...['del', 'ins', '.wl-heard', '.wl-likely'].map((s) => e.querySelector(s)?.textContent ?? '')].join('|')).sort());

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  test(`${name}: the whole transcript has the marks, numbers and buttons of the lists`, async () => {
    const { context, page, calls } = await open(viewport);
    const listed = await marksOf(page.locator('.witem'));
    await chip(page, 'corrected').click();
    listed.push(...await marksOf(page.locator('.witem')));
    await chip(page, 'all').click();
    assert.deepEqual(await marksOf(page.locator('#lines .fix')), listed.sort());
    assert.deepEqual(await page.locator('#corrections').getByText(/Underlined words|I heard/).allInnerTexts(), []);
    await page.locator('[data-line="2"] .fix').click();
    assert.deepEqual(await page.locator('.wbox .wl-actions button').allTextContents(), ['Put it back', 'Change it']);
    await page.locator('[data-line="4"] .fix').click();
    const box = page.locator('[data-line="4"] .wbox');
    assert.deepEqual(await box.locator('.wl-actions button').allTextContents(), ['Use it', 'Keep', 'Type']);
    await noSideways(page);
    await box.getByRole('button', { name: 'Use it' }).click();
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
  await page.locator('[data-line="5"]').getByRole('button', { name: 'Type', exact: true }).click();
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

test('phone: one item shows its buttons, the next open one follows, and Check opens another', async () => {
  const { context, page } = await open(PHONE, { hasTouch: true });
  const shown = () => page.locator('.witem').evaluateAll((items) => items.map((li) => [...li.querySelectorAll('button:not(.play, .wl-likely)')].filter((b) => b.getClientRects().length).map((b) => b.textContent).join('|')));
  assert.deepEqual(await shown(), ['Use it|Keep|Type', 'Check', 'Check']);
  const widths = await item(page, 1).locator('.wl-actions button').evaluateAll((b) => b.map((x) => Math.round(x.getBoundingClientRect().width)));
  assert.ok(Math.max(...widths) - Math.min(...widths) <= 1, `equal parts: ${widths}`);
  assert.equal(await item(page, 1).locator('.wl-text').evaluate((e) => getComputedStyle(e).fontSize), '18px');
  await item(page, 1).getByRole('button', { name: 'Keep' }).click();
  await item(page, 1).getByText('Kept as it was.').waitFor();
  assert.deepEqual(await shown(), ['Undo', 'Keep|Type', 'Check']);
  await item(page, 3).getByRole('button', { name: 'Check' }).click();
  assert.deepEqual(await shown(), ['Undo', 'Check', 'Use it|Keep|Type']);
  await item(page, 2).locator('.wl-likely').click(); // "?" opens the field
  await page.getByRole('textbox', { name: 'Line 5 text' }).waitFor();
  await noSideways(page);
  await context.close();
});

test('desktop: round 44 px buttons with a name and a title', async () => {
  const { context, page } = await open(DESKTOP);
  for (const name of ['Use it', 'Keep', 'Type']) {
    const b = item(page, 1).getByRole('button', { name, exact: true });
    const box = await b.boundingBox();
    assert.deepEqual([box.width, box.height], [44, 44], name);
    assert.equal(await b.getAttribute('title'), name);
  }
  await context.close();
});

test('the keyboard alone answers, types and leaves a field', async () => {
  for (const viewport of [DESKTOP, PHONE]) {
    const { context, page, calls } = await open(viewport);
    await item(page, 1).getByRole('button', { name: 'Keep' }).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement.textContent === 'Undo');
    await item(page, 2).getByRole('button', { name: 'Type', exact: true }).focus();
    await page.keyboard.press('Enter');
    assert.equal(await focused(page), '2 Line 5 text');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.witem input').count(), 0);
    assert.equal(await focused(page), '2 Type');
    assert.equal(calls.length, 1);
    await context.close();
  }
});

test('the other buttons wait while an answer is saved, so no press is lost', async () => {
  let release;
  const { context, page, calls } = await open(DESKTOP, {}, { hold: new Promise((r) => { release = r; }) });
  await item(page, 1).getByRole('button', { name: 'Keep' }).click();
  const next = item(page, 2).getByRole('button', { name: 'Keep' });
  assert.equal(await next.getAttribute('aria-disabled'), 'true');
  release();
  await next.click(); // Playwright waits until it is enabled
  await item(page, 2).getByText('Kept as it was.').waitFor();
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
  await item(page, 1).getByRole('button', { name: 'Keep' }).click();
  await item(page, 1).getByText('Kept as it was.').waitFor();
  await chip(page, 'corrected').click();
  await item(page, 2).getByRole('button', { name: 'Put it back' }).click();
  await item(page, 2).getByText('Put back.').waitFor();
  await chip(page, 'unsure').click();
  assert.equal(await page.locator('.witem').count(), 0, 'the kept answer stays after the revert');
  await chip(page, 'corrected').click();
  await item(page, 2).getByRole('button', { name: 'Undo all in this sentence' }).click();
  await item(page, 2).getByRole('button', { name: 'Change it' }).click();
  await page.getByRole('textbox', { name: 'Line 3 text' }).fill('I can have it ready by Thursday.');
  await page.keyboard.press('Enter');
  await item(page, 2).getByText('Changed.').waitFor();
  assert.deepEqual(calls.at(-1).body, { after: 'Bram: I can have it ready by Thursday.', checked: [] });
  await chip(page, 'unsure').click();
  assert.equal(await label(page, 'unsure'), 'Not sure 1');
  await context.close();
});

test('Change it on a line with a possible error answers the correction, and Undo then takes back the whole sentence', async () => {
  const { context, page } = await open(DESKTOP, {}, { doubts: [['Thursday', 'Tuesday', 3]] });
  await chip(page, 'corrected').click();
  await item(page, 2).getByRole('button', { name: 'Change it' }).click();
  await page.getByRole('textbox', { name: 'Line 3 text' }).fill(`${LINES[2].slice('Bram: '.length)} Really.`);
  await page.keyboard.press('Enter');
  await item(page, 2).getByText('Changed.').waitFor();
  assert.equal(await label(page, 'corrected'), 'Corrected 1');
  await chip(page, 'unsure').click();
  await item(page, 1).getByRole('button', { name: 'Keep' }).click();
  await item(page, 1).getByRole('button', { name: 'Undo all in this sentence' }).waitFor();
  await context.close();
});

test('no field opens while a save runs, so no typed text is lost', async () => {
  let release;
  const { context, page } = await open(DESKTOP, {}, { hold: new Promise((r) => { release = r; }) });
  await item(page, 2).getByRole('button', { name: 'Keep' }).click();
  // Playwright does not click an aria-disabled button, a person can.
  await item(page, 2).getByRole('button', { name: 'Type', exact: true }).evaluate((b) => b.click());
  await item(page, 3).getByRole('button', { name: 'Type', exact: true }).evaluate((b) => b.click());
  assert.equal(await page.locator('.witem input').count(), 0);
  release();
  await item(page, 2).getByText('Kept as it was.').waitFor();
  await context.close();
});

test('Undo says when it takes back more than one answer of the sentence', async () => {
  const { context, page } = await open(DESKTOP);
  await item(page, 2).getByRole('button', { name: 'Keep' }).click();
  await item(page, 2).getByRole('button', { name: 'Undo', exact: true }).waitFor();
  await item(page, 3).getByRole('button', { name: 'Keep' }).click();
  await item(page, 3).getByRole('button', { name: 'Undo all in this sentence' }).waitFor();
  await item(page, 2).getByRole('button', { name: 'Undo all in this sentence' }).click();
  await item(page, 2).getByRole('button', { name: 'Keep' }).waitFor();
  await item(page, 3).getByRole('button', { name: 'Keep' }).waitFor();
  assert.equal(await label(page, 'unsure'), 'Not sure 3');
  await context.close();
});

test('an open field hides the other buttons of its row, and Cancel brings them back', async () => {
  const { context, page, calls } = await open(DESKTOP);
  const row = item(page, 1);
  await row.getByRole('button', { name: 'Type', exact: true }).click();
  assert.equal(await row.locator('.wl-actions button:visible').count(), 0);
  assert.equal(await row.locator('.wl-likely').evaluate((b) => b.inert), true);
  await row.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await row.locator('.wl-actions button:visible').count(), 3);
  assert.equal(await row.locator('.wl-likely').evaluate((b) => b.inert), false);
  assert.equal(calls.length, 0);
  await context.close();
});

test('a field warns before it replaces a line that another answer changed', async () => {
  const { context, page, calls } = await open(DESKTOP);
  await item(page, 2).getByRole('button', { name: 'Type', exact: true }).click();
  await item(page, 3).getByRole('button', { name: 'Use it' }).click();
  await item(page, 3).getByText('Changed.').waitFor();
  await item(page, 2).getByRole('button', { name: 'Save' }).click();
  await item(page, 2).getByRole('alert').getByText('The line changed to').waitFor();
  assert.equal(calls.length, 1);
  await context.close();
});

test('a poll keeps an open field and the focus', async () => {
  const { context, page } = await open(DESKTOP);
  await item(page, 2).getByRole('button', { name: 'Type', exact: true }).click();
  await page.keyboard.type('half typed');
  await item(page, 1).getByRole('button', { name: 'Keep' }).evaluate((b) => b.click()); // saves and polls; the focus stays
  await item(page, 1).getByText('Kept as it was.').waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Line 5 text' }).inputValue(), 'half typed');
  assert.equal(await focused(page), '2 Line 5 text');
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
  await item(page, 1).getByRole('button', { name: 'Type', exact: true }).click();
  await page.locator('#corrections').screenshot({ path: `${dir}/field-390.png` });
  await context.close();
});

test('a suggestion that contains the heard words is shown as Changed and leaves the correction of the line open', async () => {
  // Line 2 has a correction of Claude and a possible error.
  const { context, page, calls } = await open(DESKTOP, {}, { doubts: [['January', 'January 2027', 2]] });
  await item(page, 1).getByRole('button', { name: 'Use “January 2027”' }).click();
  await item(page, 1).getByText('Changed.').waitFor();
  assert.equal(await item(page, 1).locator('del').textContent(), 'January');
  assert.equal(await item(page, 1).locator('ins').textContent(), 'January 2027');
  await chip(page, 'corrected').click();
  assert.equal(await label(page, 'corrected'), 'Corrected 2');
  await item(page, 1).getByRole('button', { name: 'Put it back' }).click();
  await item(page, 1).getByText('Put back.').waitFor();
  assert.deepEqual(calls.at(-1).body, { after: LINES[1].replace('export', 'exsport').replace('January', 'January 2027'), checked: [], putBack: true });
  await context.close();
});

const bar = (page) => page.locator('.retext');
const change = async (page, n, button = 'Use it') => {
  await item(page, n).getByRole('button', { name: button }).click();
  await item(page, n).getByText(button === 'Keep' ? 'Kept as it was.' : 'Changed.').waitFor();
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
    await item(page, 3).getByRole('button', { name: 'Check' }).click({ timeout: 1000 }).catch(() => {}); // the phone shows one item
    await item(page, 3).getByRole('button', { name: 'Use it' }).click();
    await bar(page).getByText('I am updating the text with your 2 changes.').waitFor();
    assert.equal(await bar(page).locator('img[src$="fairy-scribble.svg"]').isVisible(), true);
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
    await item(page, 1).getByRole('button', { name: 'Use it' }).click();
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
    await item(page, 3).getByRole('button', { name: 'Check' }).click({ timeout: 1000 }).catch(() => {}); // a narrow view shows one item
    await item(page, 3).getByRole('button', { name: 'Use it' }).click();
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
  await item(page, 1).getByRole('button', { name: 'Use it' }).click();
  await page.evaluate(() => dispatchEvent(new Event('pagehide')));
  await waitForStarts(page, starts, 1);
  release();
  await item(page, 1).getByText('Changed.').waitFor();
  await waitForStarts(page, starts, 1);
  await context.close();
});

test('a start that waits for an open field follows when the field closes', async () => {
  for (const close of ['Cancel', 'Save']) {
    const { context, page, starts } = await open(DESKTOP);
    await change(page, 1);
    await chip(page, 'all').click();
    await page.locator('.wline[data-line="2"] .fix').click();
    await page.getByRole('button', { name: 'Change it' }).click();
    await page.keyboard.type('half typed');
    await chip(page, 'unsure').click();
    await change(page, 1, 'Keep'); // the filter shows the two open items again
    await item(page, 2).getByRole('button', { name: 'Use it' }).click();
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
  await item(page, 2).getByRole('button', { name: 'Type', exact: true }).click();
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
  await item(page, 3).getByRole('button', { name: 'Use it' }).click(); // the last possible error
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
