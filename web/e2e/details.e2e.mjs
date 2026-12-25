// Run: node web/e2e/details.e2e.mjs. Details and the choice of a type, the two forms of a recording.
// E2E_SHOTS=<folder> also saves a picture of each one, at both sizes, in light and dark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, holds, until } from './harness.mjs';

const REC = { id: 'f1', state: 'Queued', title: 'Hiring: the two candidates', recordedAt: '2026-12-22T14:00:31Z', uploadedAt: '2026-12-22T14:35:00Z', attendees: ['Mara', 'Bram'], tags: ['hiring'], locales: 'nl-NL,en-US', typeId: 't1', artifacts: {} };
const TYPES = [
  { id: 't1', name: 'Meeting', instructions: '**Meeting notes**: what was decided and who does what.\n\n## Instructions' },
  { id: 't2', name: 'Interview', instructions: '## The questions and the answers, one by one' },
  { id: 't3', name: 'Stand-up', instructions: 'Per person: yesterday, today and what is in the way.' },
];
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1440, height: 900 };

const open = async (rec, { viewport = DESK, colorScheme = 'light', types = TYPES, patch = 200, confirm = 202, typesDown = false } = {}) => {
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const box = { current: { ...REC, ...rec }, sent: [], deletes: 0, patch, typesDown };
  if (process.env.E2E_SHOTS) await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no face in a proof image
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/types', (route) => (box.typesDown ? route.fulfill({ status: 500 }) : route.fulfill({ json: types })));
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [box.current] }));
  await page.route('**/api/recordings/f1/confirm', (route) => {
    if (confirm === 202) box.current = { ...box.current, state: 'Queued' };
    return route.fulfill({ status: confirm });
  });
  await page.route('**/api/recordings/f1', (route) => {
    const method = route.request().method();
    if (method === 'DELETE') { box.deletes++; return route.fulfill({ status: 204 }); }
    if (method !== 'PATCH') return route.fulfill({ json: box.current });
    const body = route.request().postDataJSON();
    box.sent.push(body);
    if (box.patch !== 200) return route.fulfill({ status: box.patch });
    box.current = { ...box.current, ...body };
    return route.fulfill({ json: box.current });
  });
  await page.goto(`${base}/recording.html?id=f1`);
  return { context, page, box };
};
const shot = async (page, name) => {
  if (!process.env.E2E_SHOTS) return;
  await page.waitForTimeout(1500); // her flight ends
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
};
const seatId = (page, id) => holds(page, async (want) => (await import('/lib/light.js')).state().seat?.id === want, id);
const inSight = (page, selector) => page.locator(selector).evaluate((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1; });

for (const viewport of [DESK, PHONE]) {
  test(`change and save: Save shows only after a change and stays in sight (${viewport.width})`, async () => {
    const { context, page, box } = await open({}, { viewport });
    await page.locator('#title').waitFor();
    await page.waitForFunction(() => document.getElementById('recordedAt')?.value);
    assert.equal(await page.locator('#save').isVisible(), false, 'nothing changed');
    assert.equal(await page.locator('#form h2, #form.card').count(), 0, 'no second title, no card');
    assert.match(await page.inputValue('#recordedAt'), /T\d\d:\d\d$/, 'no seconds');
    assert.equal(await page.textContent('label[for=attendees]'), 'People');
    await page.locator('#title').fill('Hiring: who gets the offer');
    await page.locator('#save').waitFor();
    await page.getByText('Not saved yet').waitFor();
    await page.evaluate(() => scrollTo(0, 0));
    assert.equal(await inSight(page, '#save'), true, 'at the top of the form');
    await page.locator('#save').click();
    await page.getByText('Saved.').waitFor();
    await page.locator('#save').waitFor({ state: 'hidden' });
    assert.equal(Date.parse(box.sent[0].recordedAt), Date.parse(REC.recordedAt), 'an untouched time keeps its seconds');
    await context.close();
  });
}

test('a failed save keeps Save and what was typed; leaving asks', async () => {
  const { context, page } = await open({}, { patch: 500 });
  await page.waitForFunction(() => document.getElementById('recordedAt')?.value);
  await page.locator('#title').fill('Typed');
  await page.locator('#save').click();
  await page.getByText('Not saved. What you typed is still here.').waitFor();
  assert.equal(await page.locator('#save').textContent(), 'Save again');
  assert.equal(await page.locator('#save').isVisible(), true);
  assert.equal(await page.inputValue('#title'), 'Typed');
  await page.goto(`${base}/?open=f1`);
  await page.waitForFunction(() => document.getElementById('recordedAt')?.value);
  await page.locator('#title').fill('Not saved');
  let asked = '';
  page.once('dialog', (dialog) => { asked = dialog.message(); dialog.dismiss(); });
  await page.locator('#paneOpen').click();
  await until(() => assert.notEqual(asked, ''));
  assert.equal(await page.inputValue('#title'), 'Not saved');
  await context.close();
});

test('Delete is text at the end and asks in place: Keep, then Delete', async () => {
  const { context, page, box } = await open({}, { viewport: PHONE });
  const bin = page.getByRole('button', { name: 'Delete recording', exact: true });
  await bin.click();
  await page.getByText('Delete “Hiring: the two candidates”?', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Keep', exact: true }).click();
  assert.equal(box.deletes, 0);
  await bin.click();
  await page.keyboard.press('Escape');
  await bin.click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Deleted "Hiring: the two candidates".').waitFor();
  assert.equal(box.deletes, 1);
  await context.close();
});

test('waiting for details: she sits at the first empty field, then at Save, which starts', async () => {
  const { context, page, box } = await open({ state: 'AwaitingDetails', title: '', attendees: [] }, { viewport: PHONE });
  await page.getByText('I start when you save.').waitFor();
  await seatId(page, 'titlePerch');
  await page.locator('#title').fill('Hiring');
  await seatId(page, 'peoplePerch');
  await page.locator('#attendees').fill('Mara');
  await page.locator('#attendees').press('Enter');
  await seatId(page, 'savePerch');
  assert.equal(await inSight(page, '#save'), true);
  await page.getByRole('button', { name: 'Save and start' }).click();
  await page.getByText('Saved.').waitFor();
  assert.equal(box.sent.length, 1);
  await context.close();
});

test('a start that failed says that the details are saved', async () => {
  const { context, page, box } = await open({ state: 'AwaitingDetails' }, { confirm: 500 });
  await page.getByText('I start when you save.').waitFor();
  await page.getByRole('button', { name: 'Save and start' }).click();
  await page.getByText('Saved, but not started.').waitFor();
  assert.equal(await page.getByText('Not saved yet').count(), 0);
  assert.equal(await page.locator('#save').isVisible(), true, 'to try again');
  await context.close();
});

test('a Done recording: another language says what Save does, the stored one does not', async () => {
  const { context, page } = await open({ state: 'Done', locales: 'nl-NL' });
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.waitForFunction(() => document.getElementById('recordedAt')?.value);
  const usual = page.getByText('Choose one when you know it. Else I find out by myself.');
  const again = page.getByText('After Save I ask if I should listen again in this language.');
  const stored = await page.inputValue('#locales');
  const other = await page.locator('#locales option').evaluateAll((all, now) => all.map((o) => o.value).find((v) => v !== now), stored);
  await usual.waitFor();
  await page.selectOption('#locales', other);
  await again.waitFor();
  await page.selectOption('#locales', stored);
  await usual.waitFor();
  assert.equal(await again.count(), 0);
  await context.close();
});

test('three types: rows with their first line, the question first, Start with the choice', async () => {
  const { context, page, box } = await open({ state: 'AwaitingType', typeId: null }, { viewport: PHONE });
  await page.getByText('Hey, listen!').waitFor();
  await page.getByRole('heading', { name: 'What should I write?' }).waitFor();
  await page.getByRole('radio', { name: 'Meeting Meeting notes: what was decided and who does what.' }).waitFor();
  assert.equal(await page.getByRole('radio').count(), 3);
  assert.equal(await page.locator('#start').isDisabled(), true);
  await seatId(page, 'askSeat');
  await page.getByRole('radio', { name: /^Interview The questions/ }).click();
  await seatId(page, 'goSeat');
  await page.getByRole('radio', { name: /^Interview/ }).press('ArrowDown');
  await page.getByRole('button', { name: 'Start with Stand-up' }).click();
  await until(() => assert.deepEqual(box.sent, [{ typeId: 't3' }]));
  await context.close();
});

test('one type is chosen already; no types leads to the types', async () => {
  const one = await open({ state: 'AwaitingType', typeId: null }, { types: TYPES.slice(0, 1) });
  await one.page.getByRole('button', { name: 'Start with Meeting' }).waitFor();
  assert.equal(await one.page.getByRole('radio', { checked: true }).count(), 1);
  await one.context.close();
  const none = await open({ state: 'AwaitingType', typeId: null }, { types: [] });
  await none.page.getByText('There is no type yet. Make one first.').waitFor();
  assert.equal(await none.page.locator('#start').isDisabled(), true);
  assert.equal(await none.page.getByRole('link', { name: 'Change the types' }).getAttribute('href'), '/settings.html#types');
  await none.context.close();
});

test('a failed load of the types says so, not that there are none, and can be tried again', async () => {
  const { context, page, box } = await open({ state: 'AwaitingType', typeId: null }, { typesDown: true });
  await page.getByText('I could not load the types.').waitFor();
  assert.equal(await page.getByText('There is no type yet.', { exact: false }).count(), 0);
  assert.equal(await page.locator('#start').isDisabled(), true);
  box.typesDown = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('radio', { name: /^Meeting/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Try again' }).count(), 0);
  await context.close();
});

test('pictures of Details and of the choice of a type', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const viewport of [DESK, PHONE]) {
    for (const colorScheme of ['light', 'dark']) {
      const name = `${viewport.width}-${colorScheme}`;
      const details = await open({ state: 'AwaitingDetails', attendees: [] }, { viewport, colorScheme });
      await details.page.getByText('I start when you save.').waitFor();
      await shot(details.page, `details-${name}`);
      await details.context.close();
      const type = await open({ state: 'AwaitingType', typeId: null }, { viewport, colorScheme });
      await type.page.getByRole('radio', { name: /^Interview/ }).click();
      await shot(type.page, `type-${name}`);
      await type.context.close();
    }
  }
});
