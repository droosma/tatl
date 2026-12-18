// Run: npm run e2e --prefix web. BlockedAuth recording with no Claude token. E2E_SHOTS=<dir> saves screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const RECORDING = {
  id: 't1', state: 'BlockedAuth', failureReason: 'claude-not-configured', failureDetail: null, title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z',
  uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann'], tags: [], locales: 'nl-NL,en-US',
};

test('BlockedAuth without a Claude token shows the reason and a Settings link', async () => {
  const context = await browser.newContext({ viewport: { width: 520, height: 420 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: RECORDING }));
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByText('No Claude token is set up.').waitFor({ timeout: 5000 });
  assert.equal(await page.getByRole('link', { name: 'Open Settings' }).isVisible(), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/blocked-auth.png` });
  await context.close();
});

const DONE = { ...RECORDING, state: 'Done', failureReason: null, artifacts: { raw: true, corrected: true } };
const open = async (recording, corrections) => {
  const context = await browser.newContext({ viewport: { width: 520, height: 640 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: recording }));
  await page.route('**/corrections', (route) => route.fulfill({ json: corrections }));
  await page.goto(`${base}/recording.html?id=t1`);
  if (recording.state === 'Done') await page.getByRole('tab', { name: 'Word for word' }).click(); // the corrections are in this tab
  return { context, page };
};

test('Done shows both downloads and the change list as text', async () => {
  const changes = [{ line: 1, before: 'Vertimarkt', after: 'Vertimart' }, { line: 2, before: 'a', after: 'b' }, { line: 5, before: 'x', after: '<img src=x onerror=alert(1)>' }].map((c) => ({ ...c, claudeAfter: c.after, edit: null }));
  const { context, page } = await open(DONE, { changes, skipped: [] });
  await page.locator('#corrections summary').click();
  await page.getByRole('cell', { name: '<img src=x onerror=alert(1)>' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#correctionTable img').count(), 0);
  assert.equal(await page.locator('#correctionTable tbody tr').count(), 3);
  assert.equal(await page.getByRole('link', { name: 'Transcript, corrected' }).isVisible(), true);
  assert.equal(await page.getByRole('link', { name: 'Transcript, as I heard it' }).isVisible(), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-corrections.png` });
  await context.close();
});

test('skipped lines show Corrected with gaps', async () => {
  const { context, page } = await open(DONE, { changes: [], skipped: [3, 4] });
  await page.locator('#corrections summary').click();
  await page.getByText('Corrected with gaps: lines 3, 4 were not corrected.').waitFor({ timeout: 5000 });
  assert.equal(await page.getByText('No corrections').isVisible(), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/gaps.png` });
  await context.close();
});

test('BlockedAuth shows Retry', async () => {
  const { context, page } = await open(RECORDING, {});
  await page.getByRole('button', { name: 'Retry' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#state').textContent(), 'Waiting for a Claude token');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/blocked-retry.png` });
  await context.close();
});

const LINES = [
  { line: 1, before: 'Guest-1: Tatle is nice', after: 'Guest-1: Tatl is nice', claudeAfter: 'Guest-1: Tatl is nice', edit: null },
  { line: 2, before: 'old', after: 'mine', claudeAfter: 'new', edit: 'edited' },
];
// Serves the made-up corrections; a PUT or DELETE is recorded and applied to the rows, and the recording turns outdated.
const editable = async (viewport, options = {}, doubts = []) => {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const rows = structuredClone(LINES);
  const calls = [];
  let outdated = false;
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...DONE, outputOutdated: outdated } }));
  await page.route('**/api/recordings/t1/corrections', (route) => route.fulfill({ json: { changes: rows, skipped: [], doubts } }));
  await page.route('**/api/recordings/t1/corrections/**', async (route) => {
    const req = route.request();
    const line = Number(new URL(req.url()).pathname.split('/')[5]);
    const body = req.postDataJSON();
    calls.push({ method: req.method(), url: new URL(req.url()).pathname, body });
    const row = rows.find((r) => r.line === line) ?? doubts.flatMap((d) => d.lines).find((l) => l.line === line);
    if (req.method() === 'DELETE') Object.assign(row, { after: row.claudeAfter ?? row.before, edit: null });
    else if (body.revert) Object.assign(row, { after: row.before, edit: 'reverted' });
    else Object.assign(row, { after: body.after, edit: 'edited' });
    outdated = true;
    await route.fulfill({ status: 204 });
  });
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.locator('#corrections').waitFor();
  return { context, page, calls };
};

test('Corrections are closed by default, open on the summary and have no strike-through', async () => {
  const { context, page } = await editable({ width: 390, height: 844 }, { colorScheme: 'dark' });
  assert.equal(await page.locator('#correctionsBox').evaluate((d) => d.open), false);
  assert.equal(await page.locator('#correctionTable').isVisible(), false);
  const summary = page.locator('#corrections summary');
  assert.equal(await summary.textContent(), '2 corrections');
  assert.ok((await summary.boundingBox()).height >= 44);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/corrections-closed-390-dark.png` });
  await summary.click();
  assert.equal(await page.locator('#correctionTable').isVisible(), true);
  assert.equal(await page.locator('td:nth-child(2)').first().evaluate((e) => getComputedStyle(e).textDecorationLine), 'none');
  await context.close();
});

test('The pencil shows on hover with a mouse', async () => {
  const { context, page } = await editable({ width: 1280, height: 800 }, { colorScheme: 'light' });
  await page.locator('#corrections summary').click();
  const pencil = page.getByRole('button', { name: 'Edit line 1' });
  assert.equal(await pencil.evaluate((e) => getComputedStyle(e).opacity), '0');
  await page.locator('#correctionTable tbody tr').first().hover();
  assert.equal(await pencil.evaluate((e) => getComputedStyle(e).opacity), '1');
  assert.ok((await pencil.boundingBox()).width >= 44);
  await page.locator('#correctionTable tbody tr').nth(1).hover();
  assert.equal(await page.locator('#correctionTable .mark').textContent(), 'Edited');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/corrections-open-1280-light.png` });
  await context.close();
});

test('The pencil is always visible under touch', async () => {
  const { context, page } = await editable({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
  await page.locator('#corrections summary').click();
  assert.equal(await page.getByRole('button', { name: 'Edit line 1' }).evaluate((e) => getComputedStyle(e).opacity), '1');
  await context.close();
});

test('Save sends the text after the label, shows Edited and the outdated notice', async () => {
  const { context, page, calls } = await editable({ width: 390, height: 844 }, { colorScheme: 'dark' });
  await page.locator('#corrections summary').click();
  await page.getByRole('button', { name: 'Edit line 1' }).click();
  const input = page.getByRole('textbox', { name: 'Line 1 after text' });
  assert.equal(await input.inputValue(), 'Tatl is nice');
  assert.equal(await page.getByRole('button', { name: 'Undo my edit' }).count(), 0);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/corrections-edit-390-dark.png` });
  await input.fill('Tatl is great');
  await input.press('Enter');
  await page.getByText('Guest-1: Tatl is great').waitFor();
  assert.deepEqual(calls, [{ method: 'PUT', url: '/api/recordings/t1/corrections/1', body: { after: 'Guest-1: Tatl is great' } }]);
  assert.equal(await page.locator('#correctionTable tbody tr').first().locator('.mark').textContent(), 'Edited');
  await page.locator('#correctionsBox').waitFor();
  await page.waitForFunction(() => !document.getElementById('outdated').hidden);
  await context.close();
});

// One line, a PUT that answers as the test says, and a recording whose state the test can change.
const saving = async (put, state = 'Done', viewport = { width: 390, height: 844 }, live = false) => {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const s = { state, outdated: false, edited: false, puts: 0, retries: 0 };
  if (live) await page.routeWebSocket('**/api/live', (ws) => { s.live = ws; });
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...DONE, state: s.state, outputOutdated: s.outdated } }));
  await page.route('**/api/recordings/t1/corrections', (route) => route.fulfill({ json: {
    canEdit: !['Queued', 'Finalizing'].includes(s.state), skipped: [],
    changes: [{ line: 1, before: 'Tatle', after: s.edited ? 'Tatl is great' : 'Tatl', claudeAfter: 'Tatl', edit: s.edited ? 'edited' : null }] } }));
  await page.route('**/api/recordings/t1/corrections/1', async (route) => {
    s.puts++;
    await new Promise((r) => setTimeout(r, 150));
    if (put === 'abort') return route.abort();
    if (put === 200 || put === 204) { s.edited = true; s.outdated = true; }
    await route.fulfill({ status: put });
  });
  await page.route('**/api/recordings/t1/retry', (route) => { s.retries++; return route.fulfill({ status: 204 }); });
  await page.goto(`${base}/recording.html?id=t1`);
  if (state === 'Done') await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.locator('#corrections summary').click();
  return { context, page, s };
};
const typeAndSave = async (page, text) => {
  await page.getByRole('button', { name: 'Edit line 1' }).click();
  await page.getByRole('textbox', { name: 'Line 1 after text' }).fill(text);
  await page.locator('#correctionTable').getByRole('button', { name: 'Save', exact: true }).click();
};

test('A save that works says Saved. in the row and offers Write output again at the table', async () => {
  const { context, page, s } = await saving(204);
  await typeAndSave(page, 'Tatl is great');
  const row = page.locator('#correctionTable tbody tr').first();
  await row.getByText('Saved.').waitFor();
  assert.equal(await row.locator('.mark').count(), 1);
  assert.equal(await page.locator('#correctionNoteText').textContent(), 'The transcript is updated. The output still has the old text.');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/saved-phone.png` });
  await page.locator('#rewrite').click();
  await page.waitForTimeout(200);
  assert.equal(s.retries, 1);
  await context.close();
});

test('A refused save keeps the form and the text and gives the reason in the row', async () => {
  const { context, page } = await saving(409);
  await typeAndSave(page, 'My fix');
  const msg = page.locator('#correctionTable [role=alert]');
  await msg.waitFor();
  assert.equal(await msg.textContent(), 'Not saved. I am working on this recording. Try again when I am done.');
  assert.equal(await page.getByRole('textbox', { name: 'Line 1 after text' }).inputValue(), 'My fix');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/refused-phone.png` });
  await context.close();
});

test('A failed request without a response says Try again', async () => {
  const { context, page } = await saving('abort');
  await typeAndSave(page, 'My fix');
  await page.locator('#correctionTable [role=alert]').waitFor();
  assert.equal(await page.locator('#correctionTable [role=alert]').textContent(), 'Not saved. Try again.');
  assert.equal(await page.getByRole('textbox', { name: 'Line 1 after text' }).inputValue(), 'My fix');
  assert.equal(await page.locator('#correctionTable').getByRole('button', { name: 'Save', exact: true }).isEnabled(), true);
  await context.close();
});

test('Two fast presses on Save send one request', async () => {
  const { context, page, s } = await saving(204);
  await page.getByRole('button', { name: 'Edit line 1' }).click();
  await page.getByRole('textbox', { name: 'Line 1 after text' }).fill('Fast');
  const save = page.locator('#correctionTable').getByRole('button', { name: 'Save', exact: true });
  await save.evaluate((b) => { b.click(); b.click(); });
  await page.getByText('Saved.').waitFor();
  assert.equal(s.puts, 1);
  await context.close();
});

test('While Tatl works the pencils are disabled with a reason, and enable when the state changes', async () => {
  const { context, page, s } = await saving(204, 'Queued', undefined, true);
  const pencil = page.getByRole('button', { name: 'Edit line 1' });
  assert.equal(await pencil.isDisabled(), true);
  assert.equal(await page.locator('#correctionNoteText').textContent(), 'I am working on this recording. You can edit when I am done.');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/queued-phone.png` });
  s.state = 'Done';
  s.live.send(JSON.stringify({ type: 'state', id: 't1' })); // the server pushes a state change
  await pencil.waitFor();
  await page.waitForFunction(() => !document.querySelector('.edit-btn').disabled, null, { timeout: 15000 });
  assert.equal(await page.locator('#correctionNote').isHidden(), true);
  await context.close();
});

test('Use original sends revert, Undo my edit sends DELETE, Escape sends nothing', async () => {
  const { context, page, calls } = await editable({ width: 390, height: 844 });
  await page.locator('#corrections summary').click();
  await page.getByRole('button', { name: 'Edit line 1' }).click();
  await page.getByRole('textbox', { name: 'Line 1 after text' }).press('Escape');
  assert.equal(await page.locator('#correctionTable input').count(), 0);
  assert.deepEqual(calls, []);
  await page.getByRole('button', { name: 'Edit line 1' }).click();
  await page.getByRole('button', { name: 'Use original' }).click();
  await page.getByText('Reverted').waitFor();
  assert.deepEqual(calls[0].body, { revert: true });
  await page.getByRole('button', { name: 'Edit line 2' }).click();
  await page.getByRole('button', { name: 'Undo my edit' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.mark').length === 1 && !document.querySelector('.edit-form'));
  assert.equal(calls[1].method, 'DELETE');
  assert.equal(calls[1].url, '/api/recordings/t1/corrections/2/edit');
  await context.close();
});

test('Possible errors show as Not fixed rows; the pencil fixes a line and Undo removes the fix', async () => {
  const doubts = [
    { heard: 'Tattle', likely: 'Tatl', lines: [{ line: 7, before: 'Guest-1: the Tattle app', after: 'Guest-1: the Tattle app', edit: null }] },
    { heard: 'old', likely: '', lines: [] },
  ];
  const { context, page, calls } = await editable({ width: 390, height: 844 }, { colorScheme: 'dark', hasTouch: true }, doubts);
  const summary = page.locator('#corrections summary');
  assert.equal(await summary.textContent(), '2 corrections, 2 possible errors');
  await summary.click();
  const table = page.locator('#correctionTable');
  assert.equal(await table.locator('tbody tr').count(), 4);
  assert.equal(await table.locator('.mark', { hasText: 'Not fixed' }).count(), 2);
  assert.equal(await page.getByRole('button', { name: 'Edit line 7' }).count(), 1);
  assert.equal(await table.locator('.edit-btn').count(), 3); // the no-line doubt has no pencil
  assert.equal(await page.getByRole('button', { name: 'Edit line 7' }).evaluate((b) => getComputedStyle(b).opacity), '1'); // visible on touch
  await page.getByText('Heard “old”, likely Unclear').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.E2E_SHOTS) await table.screenshot({ path: `${process.env.E2E_SHOTS}/doubts-open-390-dark.png` });
  await page.getByRole('button', { name: 'Edit line 7' }).click();
  assert.equal(await page.getByRole('button', { name: 'Use original' }).count(), 0);
  const input = page.getByRole('textbox', { name: 'Line 7 after text' });
  await input.fill('the Tatl app');
  await input.press('Enter');
  await page.getByText('Fixed by you').waitFor();
  assert.deepEqual(calls, [{ method: 'PUT', url: '/api/recordings/t1/corrections/7', body: { after: 'Guest-1: the Tatl app' } }]);
  await page.waitForFunction(() => !document.getElementById('outdated').hidden);
  if (process.env.E2E_SHOTS) await table.screenshot({ path: `${process.env.E2E_SHOTS}/doubts-fixed-390-dark.png` });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.mark').length === 3 && !document.body.textContent.includes('Fixed by you'));
  assert.deepEqual(calls[1], { method: 'DELETE', url: '/api/recordings/t1/corrections/7/edit', body: null });
  if (process.env.E2E_SHOTS) {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await table.screenshot({ path: `${process.env.E2E_SHOTS}/table-1280-light.png` });
  }
  await context.close();
});

test('A Not fixed row has a play button that requests its line; a 409 hides the buttons', async () => {
  const doubts = [{ heard: 'Tattle', likely: 'Tatl', lines: [{ line: 7, before: 'Guest-1: the Tattle app', after: 'Guest-1: the Tattle app', edit: null }] }];
  const { context, page, calls } = await editable({ width: 390, height: 844 }, { hasTouch: true }, doubts);
  const posts = [];
  await page.route('**/api/recordings/t1/clips', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: 409, body: '' }); });
  await page.locator('#corrections summary').click();
  const play = page.getByRole('button', { name: 'Play line 7' });
  const box = await play.boundingBox();
  assert.deepEqual([box.width, box.height], [44, 44]);
  assert.equal(await page.locator('#correctionTable .play').count(), 3); // the no-line doubt has none
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.E2E_SHOTS) await page.locator('#correctionTable').screenshot({ path: `${process.env.E2E_SHOTS}/corrections-play-390.png` });
  await play.click();
  await page.locator('#correctionTable .play').first().waitFor({ state: 'hidden' });
  assert.deepEqual(posts, [{ purpose: 'corrections', line: 7 }]);
  assert.equal(await page.locator('#correctionTable .play:visible').count(), 0);
  await page.getByRole('button', { name: 'Edit line 7' }).click(); // the pencil still works
  assert.equal(await page.getByRole('textbox', { name: 'Line 7 after text' }).count(), 1);
  assert.deepEqual(calls, []);
  await context.close();
});
