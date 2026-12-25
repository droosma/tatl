// Run: node web/e2e/settings.e2e.mjs. Settings: connections and steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, until } from './harness.mjs';
import { SPEECH, days, open, link, withTests } from './settings-open.mjs';

test('replace a key: the same PUT as today, and the field is empty after it', async () => {
  const { context, page, calls } = await open();
  await until(async () => assert.equal(await page.textContent('#current'), 'ears.cognitiveservices.azure.com•••• 1234'));
  assert.equal(await page.locator('#form').isHidden(), true);
  assert.equal(await page.locator('#speech [data-perch]').count(), 1, 'the row has a seat for the fairy');
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  assert.equal(await page.locator('#speech').getByRole('button', { name: 'Cancel' }).count(), 1, 'one Cancel while the form is open');
  await page.fill('#key', 'abcdefghijklmnop1234');
  await page.locator('#form').getByRole('button', { name: 'Save' }).click();
  await page.locator('#status').getByText('Saved.').waitFor();
  assert.deepEqual(calls[0], ['PUT', 'speech', { endpoint: SPEECH.endpoint, key: 'abcdefghijklmnop1234' }]);
  await page.locator('#form').waitFor({ state: 'hidden' }); // "Saved." shows first, the form closes after the reload
  assert.equal(await page.inputValue('#key'), '');
  await context.close();
});

test('a rejected key keeps the form open with the message', async () => {
  const { context, page } = await open({ rejectKey: true });
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#key', 'abcdefghijklmnop1234');
  await page.locator('#form').getByRole('button', { name: 'Save' }).click();
  await page.locator('#status').getByText(/^Rejected/).waitFor();
  assert.equal(await page.locator('#form').isVisible(), true);
  await context.close();
});

test('a connection that is not set opens its form at once; a token that expires soon warns', async () => {
  const { context, page } = await open({ speech: null, claude: { tokenLast4: '9876', expiresAbout: days(3) } });
  await until(async () => assert.equal(await page.locator('#form').isVisible(), true));
  await until(async () => assert.equal(await page.textContent('#speech-test-result'), 'Not set. I cannot hear without it.'));
  assert.equal(await page.locator('#speech').getByRole('button', { name: 'Replace' }).isHidden(), true);
  await until(async () => assert.match(await page.textContent('#claude-warning'), /expires soon/));
  await until(async () => assert.match(await page.textContent('#claude-current'), /^•••• 9876Expires about /));
  assert.doesNotMatch(await page.locator('#cards').innerText(), /works\.|checked/i, 'no card says it works before a test');
  await link(page, 'Connections').getByText('!').waitFor();
  await context.close();
});

const filled = (page) => page.evaluate(() => [...document.querySelectorAll('#cards button')].filter((b) => b.checkVisibility() && getComputedStyle(b).backgroundImage !== 'none').map((b) => b.closest('section, .set-step').id || b.textContent));

test('two connections that are not set have one filled button', async () => {
  const { context, page } = await open({ speech: null, claude: null });
  await page.locator('#claude-form').waitFor();
  await until(async () => assert.deepEqual(await filled(page), ['speech']));
  await page.fill('#claude-token', 'abc');
  await until(async () => assert.deepEqual(await filled(page), ['claude']));
  await context.close();
});

test('with both forms open, the form opened or changed last has the one filled Save', async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const { context, page } = await open({ hash: '#connections', viewport });
    const lead = async (id, step) => until(async () => assert.deepEqual(await filled(page), [id], `${viewport.width}: ${step}`));
    const card = (id) => page.locator(`#${id}`);
    await card('speech').getByRole('button', { name: 'Replace' }).click();
    await lead('speech', 'one form');
    await card('claude').getByRole('button', { name: 'Replace' }).click();
    await lead('claude', 'opened last');
    await page.fill('#key', 'abc');
    await lead('speech', 'changed last');
    await page.fill('#claude-token', 'abc');
    await lead('claude', 'changed last');
    await card('claude').getByRole('button', { name: 'Cancel' }).click();
    await lead('speech', 'the last one closed');
    await context.close();
  }
});

test('the steps keep their names readable beside the section list, and their Save is not filled', async () => {
  for (const width of [700, 820, 999, 1000]) {
    const { context, page } = await open({ hash: '#care', viewport: { width, height: 900 } });
    const widths = await page.locator('.set-step-name').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
    assert.ok(widths.every((w) => w >= 120), `${width}: ${widths}`);
    assert.deepEqual(await filled(page), [], `${width}`);
    await context.close();
  }
});

test('Claude: Replace sends the token and says how many recordings go again; Delete asks first', async () => {
  const { context, page, calls } = await open();
  await page.locator('#claude').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#claude-token', 'x'.repeat(24));
  await page.locator('#claude-form').getByRole('button', { name: 'Save' }).click();
  await page.locator('#claude-status').getByText('Saved. 2 recordings queued again.').waitFor();
  assert.deepEqual(calls[0], ['PUT', 'claude', { token: 'x'.repeat(24) }]);
  await page.locator('#claude').getByRole('button', { name: 'Replace' }).click();
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
  await page.locator('#claude-delete').click();
  assert.match(asked, /Delete the Claude token/);
  assert.equal(calls.length, 1);
  await context.close();
});

test('choose Thorough: one PUT with opus; a custom model shows as Other and stays', async () => {
  const { context, page, calls } = await open({ hash: '#care' });
  const group = (n) => page.getByRole('group', { name: n });
  await group('Correct').getByRole('button', { name: 'Thorough' }).click();
  await page.locator('#steps-status').getByText(/^Saved\./).waitFor();
  assert.deepEqual(calls, [['PUT', 'correct', { enabled: true, model: 'opus' }]]);
  assert.equal(await group('Correct').getByRole('button', { name: 'Thorough' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await group('Write it up').getByRole('button', { name: 'Other' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#step-output-model').inputValue(), 'my-own-model');
  assert.equal(calls.length, 1, 'nothing is sent until a press');
  await group('Who is who').getByRole('button', { name: 'Other' }).click();
  await page.fill('#step-speakers-model', 'claude-custom');
  await page.locator('.set-step', { has: page.locator('#step-speakers-model') }).getByRole('button', { name: 'Save' }).click();
  await page.locator('#steps-status').getByText('Saved. Who is who now uses claude-custom.').waitFor();
  assert.equal(await group('Who is who').getByRole('button', { name: 'Other' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(calls[1], ['PUT', 'speakers', { enabled: true, model: 'claude-custom' }]);
  await context.close();
});

test('switch a step off and on', async () => {
  const { context, page, calls } = await open({ hash: '#care' });
  const on = page.locator('#step-correct-on');
  await on.uncheck();
  await page.locator('#steps-status').getByText('Saved. Correct is off.').waitFor();
  assert.equal(await page.getByRole('group', { name: 'Correct' }).getByRole('button', { name: 'Quick' }).isDisabled(), true);
  await on.check();
  await page.locator('#steps-status').getByText('Saved. Correct is on.').waitFor();
  assert.deepEqual(calls.map((c) => c[2].enabled), [false, true]);
  assert.equal(await page.locator('#step-output-on').count(), 0, 'Write it up has no switch');
  await context.close();
});

/** Her mood and the connection she sits at; "home" when she is at none. */
const place = (page) => page.evaluate(async () => {
  const s = (await import('/lib/light.js')).state();
  return `${s.seat?.closest('.conn')?.id ?? 'home'} ${s.mood}`;
});
const seated = (page, want) => until(async () => assert.equal(await place(page), want), 20000);

test('the fairy sits at a missing or rejected connection, listens during a test, and is done after it', async () => {
  const { context, page, state } = await open({ claude: null });
  await seated(page, 'claude ask');
  await withTests(page, { speech: state.speech, claude: { tokenLast4: '9876', expiresAbout: days(400) } });
  await seated(page, 'home rest');
  const next = String(new Date(days(400)).getFullYear());
  assert.ok((await page.textContent('#claude-current')).includes(next), 'the token date has the year, also a later one');
  await page.locator('#speech-test').click();
  await seated(page, 'speech listen');
  await seated(page, 'speech done');
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#key', 'wrongkeyabcdefgh1234');
  await page.locator('#form').getByRole('button', { name: 'Save' }).click();
  await seated(page, 'speech trouble');
  await link(page, 'Tags').click();
  await until(async () => assert.match(await place(page), /^home /));
  await context.close();
});

test('each state of a connection has words and a shape', async () => {
  const { context, page } = await open({ speech: { ...SPEECH, test: { status: 'failed', reason: 'speech-auth', finishedAt: days(-1) } }, claude: { tokenLast4: '9876', expiresAbout: days(60), test: { status: 'passed', reason: null, finishedAt: new Date().toISOString() } } });
  const row = async (id) => [await page.textContent(`#${id}-test-result`), await page.locator(`#${id} .conn-state .glyph`).getAttribute('class')];
  await until(async () => assert.deepEqual(await row('speech'), ['Key rejected', 'glyph g-failed']));
  await until(async () => {
    const [words, shape] = await row('claude');
    assert.match(words, /^Works\. Tested today, /);
    assert.equal(shape, 'glyph g-done');
  });
  const colors = await page.$$eval('#speech .conn-state [role=status], #speech .conn-state .orb, #claude .conn-state [role=status]', (els) => els.map((e) => getComputedStyle(e).color));
  assert.equal(colors[1], colors[0], 'the words have the color of the shape');
  assert.notEqual(colors[2], colors[0], 'each state has its own color');
  await context.close();
});
