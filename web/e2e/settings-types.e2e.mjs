// Run: node web/e2e/settings-types.e2e.mjs. Settings: the output types.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, until } from './harness.mjs';
import { open, PHONE, link, hash, shot, visible } from './settings-open.mjs';

const row = (page, name) => page.locator('#types').getByRole('link', { name, exact: true });
const atHash = (page, want) => page.waitForFunction((h) => location.hash === h, want);
const button = (page, name) => page.locator('#types').getByRole('button', { name, exact: true });
const leaveDialog = (page) => page.getByRole('dialog', { name: 'Leave without saving?' });

test('output types: the list, add, change, save, copy and delete; each editor has its address', async () => {
  const { context, page, calls } = await open({ hash: '#types' });
  assert.deepEqual(await page.locator('#types .type-row').allInnerTexts().then((t) => t.map((x) => x.replace(/\n+/g, ' | '))), ['Meeting | A short summary first.', 'Interview | Questions asked.', 'Add a type']);
  await shot(page, 'types-list-1440-light');
  await row(page, 'Add a type').click();
  await atHash(page, '#types/new');
  assert.equal(await button(page, 'Save').count(), 0, 'no Save before a change');
  assert.equal(await button(page, 'Delete').count(), 0);
  await page.fill('#type-new-name', 'Interview notes');
  await page.fill('#type-new-instr', 'Questions asked');
  await page.getByText('Not saved yet', { exact: true }).waitFor();
  assert.equal(await page.getAttribute('#type-new-status', 'placeholder'), 'Writing Interview notes');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Interview notes.').waitFor();
  assert.deepEqual(calls[0], ['POST', 'types', { name: 'Interview notes', instructions: 'Questions asked', statusLine: '' }]);
  await atHash(page, '#types/t9');
  assert.equal(await page.textContent('#title'), 'Interview notes');
  await button(page, 'Save').waitFor({ state: 'hidden' });
  await page.goBack();
  await row(page, 'Interview notes').waitFor();
  await row(page, 'Meeting').click();
  await atHash(page, '#types/t1');
  assert.equal(await page.getAttribute('#type-t1-instr', 'rows'), '12');
  await button(page, 'Make a copy').click();
  await atHash(page, '#types/t3');
  assert.equal(await page.textContent('#title'), 'Meeting (copy)');
  await page.goBack(); // Back closes the editor of the copy
  await row(page, 'Meeting (copy)').waitFor();
  await row(page, 'Meeting').click();
  await page.fill('#type-t1-instr', 'Decisions first.');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Meeting.').waitFor();
  assert.deepEqual(calls.at(-1), ['PUT', 'types/t1', { name: 'Meeting', instructions: 'Decisions first.', statusLine: '' }]);
  await button(page, 'Delete').click();
  await page.getByText('Delete Meeting?').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep');
  const before = calls.length;
  await button(page, 'Keep').click();
  assert.equal(calls.length, before, 'Keep sends nothing');
  await button(page, 'Delete').click();
  await button(page, 'Delete').click(); // the one of the question
  await page.locator('#types-status').getByText('Meeting is deleted.').waitFor();
  await atHash(page, '#types');
  assert.deepEqual(calls.at(-1), ['DELETE', 'types/t1', null]);
  assert.equal(await row(page, 'Meeting').count(), 0);
  await context.close();
});

test('a type that is in use stays, with the reason', async () => {
  const { context, page } = await open({ inUse: true, hash: '#types/t1' });
  await button(page, 'Delete').click();
  await button(page, 'Delete').click();
  await page.getByText('2 recordings still wait for this type. It cannot go yet.').waitFor();
  assert.equal(hash(page), '#types/t1');
  await context.close();
});

test('an address of a type that is gone shows the list', async () => {
  const { context, page } = await open({ hash: '#types/gone', ready: '#types .type-row' });
  await atHash(page, '#types');
  await context.close();
});

test('the save message is in sight above the bar; Cancel of a new type with text asks first', async () => {
  const { context, page } = await open({ viewport: { width: 1440, height: 900 }, hash: '#types/t1' });
  await page.fill('#type-t1-instr', 'Decisions first.');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Meeting.').waitFor();
  assert.ok(await page.locator('#types-status').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + 5, box.y + box.height / 2));
  }), 'nothing covers the message');
  await page.locator('#types').getByRole('link', { name: 'All types' }).click();
  await row(page, 'Add a type').click();
  assert.equal(await page.textContent('#types-status'), '', 'the message was of the editor before');
  await page.fill('#type-new-instr', 'Not saved yet.');
  await button(page, 'Cancel').click();
  await leaveDialog(page).getByRole('button', { name: 'Stay' }).click();
  await atHash(page, '#types/new');
  assert.equal(await page.inputValue('#type-new-instr'), 'Not saved yet.');
  await button(page, 'Cancel').click();
  await leaveDialog(page).getByRole('button', { name: 'Leave' }).click();
  await atHash(page, '#types');
  await context.close();
});

test('a trial of a new type is under the new editor after a reload', async () => {
  const { context, page } = await open({
    hash: '#types/new', ready: '#types .set-type',
    tryAnswer: (s, route) => !s.started ? route.fulfill({ status: 404 }) : route.fulfill({ json: { state: 'ready', title: 'Roadmap review', html: '<h2>Summary</h2>', trial: true } }),
  });
  await page.fill('#type-new-instr', 'Only the decisions.');
  await button(page, 'Try it').click();
  await page.locator('#types .set-trial-body h2').waitFor({ timeout: 15000 });
  page.once('dialog', (d) => d.accept()); // the text is not saved
  await page.reload();
  await page.locator('#types .set-trial-body h2').waitFor();
  assert.equal(hash(page), '#types/new');
  await context.close();
});

test('a copy or a delete that does not reach the server says so', async () => {
  const { context, page } = await open({ hash: '#types/t1' });
  await page.route('**/api/types/t1/copy', (route) => route.abort());
  await page.route('**/api/types/t1', (route) => route.abort());
  await button(page, 'Make a copy').click();
  await page.locator('#types').getByText('Copy failed.').waitFor();
  await button(page, 'Delete').click();
  await button(page, 'Delete').click();
  await page.locator('#types').getByText('Delete failed.').waitFor();
  await context.close();
});

test('390 px: on the list after a type that is gone, Back goes to Settings', async () => {
  const { context, page } = await open({ viewport: PHONE, hash: '#types', ready: '#types .type-row' });
  await page.evaluate(() => { location.hash = '#types/gone'; });
  await atHash(page, '#types');
  await row(page, 'Meeting').waitFor();
  assert.equal(await page.textContent('a.backlink .back-text'), 'Settings');
  await context.close();
});

test('390 px: an editor opens from the list and Back closes it; a changed type asks first', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ viewport: PHONE, scheme, hash: '#types' });
    await shot(page, `types-list-390-${scheme}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot(page, `types-list-1440-${scheme}`);
    await page.setViewportSize(PHONE);
    await row(page, 'Meeting').click();
    await atHash(page, '#types/t1');
    await shot(page, `types-editor-390-${scheme}`, false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
    assert.deepEqual((await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id), []);
    await page.locator('a.backlink').click();
    await row(page, 'Meeting').waitFor();
    assert.equal(hash(page), '#types');
    await row(page, 'Meeting').click();
    await page.fill('#type-t1-instr', 'Changed.');
    await page.locator('a.backlink').click();
    await leaveDialog(page).getByRole('button', { name: 'Stay' }).click();
    assert.deepEqual([hash(page), await page.inputValue('#type-t1-instr')], ['#types/t1', 'Changed.']);
    await page.goBack();
    await leaveDialog(page).getByRole('button', { name: 'Leave' }).click();
    await atHash(page, '#types');
    await row(page, 'Meeting').click();
    assert.equal(await page.inputValue('#type-t1-instr'), 'A short summary first.');
    await context.close();
  }
});

test('1440 px: one editor, in light and dark', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ viewport: { width: 1440, height: 900 }, scheme, hash: '#types/t1' });
    await page.fill('#type-t1-instr', 'A short summary first. Then the decisions.'); // the bar with Save
    await shot(page, `types-editor-1440-${scheme}`, false);
    await page.fill('#type-t1-instr', 'A short summary first.');
    assert.deepEqual((await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id), []);
    await page.locator('#types').getByRole('link', { name: 'All types' }).click();
    await atHash(page, '#types');
    await context.close();
  }
});

test('the name field stops at 60 characters, as the API does', async () => {
  const { context, page } = await open({ hash: '#types/t1' });
  await page.locator('#type-t1-name').fill('');
  await page.locator('#type-t1-name').pressSequentially('n'.repeat(70));
  assert.equal((await page.inputValue('#type-t1-name')).length, 60);
  await context.close();
});

/** Her mood, and whether she sits at the trial. */
const trialSeat = (page) => page.evaluate(async () => { const s = (await import('/lib/light.js')).state(); return [s.mood, !!s.seat?.closest('.set-trial')]; });

test('try a text that is not saved: wait, then the result under the field; the saved type has not changed', async () => {
  let polls = 0;
  const { context, page, calls } = await open({
    hash: '#types/t1',
    tryAnswer: (s, route) => !s.started ? route.fulfill({ status: 404 }) : route.fulfill({ json: ++polls < 2 ? { state: 'working', title: 'Roadmap review', trial: true } : { state: 'ready', title: 'Roadmap review', html: '<h2>Summary</h2><p>Three decisions.</p>', trial: true } }),
  });
  const types = page.locator('#types');
  await page.locator('#type-t1-instr').fill('Only the decisions, as a list.');
  await button(page, 'Try it').click();
  await types.getByText('Writing a trial with Roadmap review…').waitFor();
  await until(async () => assert.deepEqual(await trialSeat(page), ['think', true]));
  await types.getByText('A trial with Roadmap review. The recording did not change.').waitFor({ timeout: 15000 });
  await types.locator('.set-trial-body h2').waitFor();
  await until(async () => assert.equal((await trialSeat(page))[1], false));
  assert.deepEqual(calls, [['POST', 'try', { recordingId: null, instructions: 'Only the decisions, as a list.' }]], 'no PUT of the type');
  assert.equal(await page.locator('#types .set-trial').count(), 1);
  await shot(page, 'trial-1440-light');
  // The result is there when the owner comes back. The text is not saved: the browser asks before it leaves.
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await page.locator('#types .set-trial-body h2').waitFor();
  // Leaving the editor does not lose the result.
  await page.locator('#types').getByRole('link', { name: 'All types' }).click();
  await row(page, 'Interview').click();
  assert.equal(await page.locator('#types .set-trial').count(), 0, 'the trial is of the other type');
  await page.goBack();
  await row(page, 'Meeting').click();
  await page.locator('#types .set-trial-body h2').waitFor();
  await context.close();
});

test('try on another finished recording; a failure shows the reason', async () => {
  const { context, page, calls } = await open({ hash: '#types/t2', tryAnswer: (s, route) => route.fulfill({ json: { state: 'failed', title: 'Budget call', reason: 'blocked-auth', trial: true } }) });
  const pick = page.getByRole('combobox', { name: 'Recording' });
  assert.deepEqual((await pick.locator('option').allInnerTexts()).map((t) => t.replace(/ \(.*/, '')), ['The last finished recording', 'Roadmap review', 'Budget call']);
  await pick.selectOption('r2');
  await button(page, 'Try it').click();
  await page.locator('#types').getByText(/^The trial failed: /).waitFor({ timeout: 15000 });
  assert.equal(calls[0][2].recordingId, 'r2');
  await context.close();
});

test('without a finished recording there is nothing to try', async () => {
  const { context, page } = await open({ hash: '#types/t1', recordings: [] });
  await page.getByText('You need one finished recording for this.').waitFor();
  assert.equal(await button(page, 'Try it').count(), 0);
  await context.close();
});

test('types.html goes to the output types on Settings', async () => {
  const { context, page } = await open();
  await page.goto(`${base}/types.html`);
  await page.waitForURL(/\/settings\.html#types$/);
  await page.locator('#types .type-row').first().waitFor();
  assert.equal(await page.textContent('#title'), 'What I write');
  await context.close();
});

test('a changed type: each way out asks first; Stay keeps the text, Leave puts the stored text back', async () => {
  const { context, page, calls } = await open({ hash: '#types' });
  await row(page, 'Meeting').click();
  const text = page.locator('#type-t1-instr');
  const stays = async () => {
    await leaveDialog(page).getByRole('button', { name: 'Stay' }).click();
    await atHash(page, '#types/t1');
    assert.deepEqual([await visible(page), await text.inputValue()], [['types'], 'Not saved yet.']);
  };
  await text.fill('Not saved yet.');
  await link(page, 'Tags').click();
  await stays();
  await page.locator('#types').getByRole('link', { name: 'All types' }).click();
  await stays();
  await page.locator('a.backlink').click();
  await stays();
  await button(page, 'Make a copy').click();
  await stays();
  await page.evaluate(() => history.back());
  await stays();
  await link(page, 'Tags').click();
  await page.keyboard.press('Escape');
  await leaveDialog(page).waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), 'Not saved yet.');
  await link(page, 'Tags').click();
  // The next question in the same task as Stay, before the dialog has said that it is closed: that must not answer it.
  await page.evaluate(() => {
    document.querySelector('.leave-dialog[open] button').click();
    document.querySelector('#sections a[href="#tags"]').click();
  });
  await leaveDialog(page).getByRole('button', { name: 'Leave' }).click();
  await page.locator('#tags .set-chip').first().waitFor();
  await link(page, 'What I write').click();
  await row(page, 'Meeting').click();
  assert.equal(await text.inputValue(), 'A short summary first.');
  // A saved text asks nothing.
  await text.fill('Saved now.');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Meeting.').waitFor();
  await link(page, 'Connections').click();
  await page.locator('#speech').waitFor();
  assert.equal(await leaveDialog(page).count(), 0);
  assert.equal(calls.length, 1);
  await context.close();
});
