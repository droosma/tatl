// Run: node web/e2e/blocked.e2e.mjs. The notice of a recording that stands still (no token, paused, failed), and the corrections of a done one. E2E_SHOTS=<dir> saves screenshots.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, until } from './harness.mjs';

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
  await page.getByRole('heading', { name: 'I need a Claude token' }).waitFor({ timeout: 5000 });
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
  const lines = (corrections.changes ?? []).map((c) => c.after);
  await page.route('**/artifacts/transcript.corrected.txt', (route) => route.fulfill({ body: lines.join('\n') || 'Guest-1: nothing changed here', contentType: 'text/plain' }));
  await page.goto(`${base}/recording.html?id=t1`);
  if (recording.state === 'Done') await page.getByRole('tab', { name: 'Word for word' }).click(); // the corrections are in this tab
  if (recording.state === 'Done') await page.locator('[data-filter="all"]').click();
  return { context, page };
};
test('Done shows both downloads and the corrections in the text as text', async () => {
  const changes = [{ line: 1, before: 'Vertimarkt', after: 'Vertimart' }, { line: 2, before: 'a', after: 'b' }, { line: 5, before: 'x', after: '<img src=x onerror=alert(1)>' }].map((c) => ({ ...c, claudeAfter: c.after, edit: null }));
  const { context, page } = await open(DONE, { changes, skipped: [] });
  await page.getByText('<img src=x onerror=alert(1)>').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#lines img').count(), 0);
  assert.equal(await page.locator('#lines .wline').count(), 3);
  const downloads = () => Promise.all(['Transcript, corrected', 'Transcript, as I heard it'].map((name) => page.getByRole('link', { name }).isVisible()));
  assert.deepEqual(await downloads(), [false, false]); // the side belongs to What was said, also on a phone
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-corrections.png` });
  await page.getByRole('tab', { name: 'What was said' }).click();
  assert.deepEqual(await downloads(), [true, true]);
  await context.close();
});

test('skipped lines show Corrected with gaps', async () => {
  const { context, page } = await open(DONE, { changes: [], skipped: [3, 4] });
  await page.getByText('Corrected with gaps: lines 3, 4 were not corrected.').waitFor({ timeout: 5000 });
  assert.equal(await page.getByText('No corrections').isVisible(), true);
  await context.close();
});

test('BlockedAuth shows Try again', async () => {
  const { context, page } = await open(RECORDING, {});
  await page.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#state').textContent(), 'Waiting for a Claude token');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/blocked-retry.png` });
  await context.close();
});

// A recording that stands still, at a desk and on a phone, in light and dark. The heading, the buttons and which one is filled.
const STILL = {
  failed: { recording: { state: 'Failed', failureReason: 'speech-auth' }, mood: 'trouble', heading: 'The Speech key was rejected', buttons: ['Open Settings', 'Try again'], filled: ['Open Settings'], words: ['Check the key and the endpoint, then try again.', 'Your recording is safe.'] },
  'failed-retry': { recording: { state: 'Failed', failureReason: 'ffmpeg-failed' }, mood: 'trouble', heading: 'The audio could not be converted', buttons: ['Try again'], filled: ['Try again'], words: ['The file may be damaged.', 'Your recording is safe.'] },
  'too-long': { recording: { state: 'Failed', failureReason: 'audio-too-long' }, mood: 'trouble', heading: 'The joined recording is too long', buttons: ['Add recordings', 'Try again'], filled: ['Add recordings'], words: ['Upload fewer or shorter parts.', 'Your recording is safe.'] },
  paused: { recording: { state: 'BlockedQuota', failureReason: 'claude-quota' }, mood: 'sleep', heading: 'Paused', buttons: ['Try now'], filled: [], words: ['Out of breath. I try again in about an hour.', 'You do not have to do anything.'] },
  'no-token': { recording: { state: 'BlockedAuth', failureReason: 'claude-not-configured' }, mood: 'sleep', heading: 'I need a Claude token', buttons: ['Open Settings', 'Try again'], filled: ['Open Settings'], words: ['I lost my voice.'] },
  'failed-far': { recording: { state: 'Failed', failureReason: 'claude-failed', artifacts: { raw: true, corrected: true }, namedTranscript: false }, mood: 'trouble', heading: 'Claude could not finish the step', buttons: ['Try again'], filled: ['Try again'], words: ['Your recording is safe.', 'I got as far as Correct.'] },
};
const VIEWS = [[{ width: 1440, height: 900 }, 'light'], [{ width: 390, height: 844 }, 'dark'], [{ width: 1440, height: 900 }, 'dark'], [{ width: 390, height: 844 }, 'light']];

for (const [name, c] of Object.entries(STILL)) {
  test(`${name}: one notice says what is wrong, and only the button that helps is filled`, async () => {
    for (const [viewport, colorScheme] of VIEWS) {
      const context = await browser.newContext({ viewport, colorScheme });
      const page = await context.newPage();
      await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
      await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...RECORDING, ...c.recording } }));
      await page.goto(`${base}/recording.html?id=t1`);
      const notice = page.locator('#notice');
      await notice.getByRole('heading', { name: c.heading, exact: true }).waitFor();
      assert.equal(await notice.getAttribute('role'), 'status');
      assert.equal(await notice.getAttribute('data-mood'), c.mood);
      for (const text of c.words) assert.equal(await notice.getByText(text).isVisible(), true, text);
      assert.deepEqual(await page.locator('#pipeline :is(button, a):visible').allTextContents(), c.buttons);
      assert.deepEqual(await page.locator('#pipeline :is(button, a).primary:visible').allTextContents(), c.filled);
      for (const b of await page.locator('#pipeline :is(button, a):visible').all()) assert.ok((await b.boundingBox()).height >= 44);
      for (const gone of ['#state', '#steps', '#leave', '#tattle']) assert.equal(await page.locator(gone).isVisible(), false, gone);
      // She sits in the notice.
      await until(async () => assert.deepEqual(await page.evaluate(async () => { const s = (await import('/lib/light.js')).state(); return [s.mood, s.seat?.id]; }), [c.mood, 'haltSeat']));
      // With nothing finished the notice says nothing of how far it came.
      assert.equal(await notice.getByText('I got as far as').count(), c.words.some((w) => w.startsWith('I got as far')) ? 1 : 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.E2E_SHOTS) {
        await page.waitForTimeout(2500); // she has landed
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${viewport.width}-${colorScheme}.png` });
      }
      await context.close();
    }
  });
}

test('failed at 320: the line about how far it came stays inside the notice', async () => {
  const context = await browser.newContext({ viewport: { width: 320, height: 700 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...RECORDING, state: 'Failed', failureReason: 'claude-failed', artifacts: { raw: true } } }));
  await page.goto(`${base}/recording.html?id=t1`);
  const line = page.locator('#notice').getByText('I got as far as Write it down.');
  await line.waitFor();
  const [inner, outer] = [await line.boundingBox(), await page.locator('#notice').boundingBox()];
  assert.ok(inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width, `${JSON.stringify(inner)} in ${JSON.stringify(outer)}`);
  assert.equal(await line.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await context.close();
});

test('a live change with the same state says nothing again; a new state replaces the notice and then the card returns', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  let current = { ...RECORDING, state: 'BlockedQuota', failureReason: 'claude-quota' }, gets = 0, ws;
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  await page.route('**/api/recordings/t1', (route) => { gets++; return route.fulfill({ json: current }); });
  const change = async (next) => { current = { ...RECORDING, ...next }; const n = gets; ws.send(JSON.stringify({ type: 'state', id: 't1' })); while (gets === n) await page.waitForTimeout(20); await page.waitForTimeout(100); };
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByRole('heading', { name: 'Paused' }).waitFor();
  await page.evaluate(() => { window.__writes = 0; new MutationObserver(() => window.__writes++).observe(document.getElementById('notice'), { subtree: true, childList: true, characterData: true }); });
  await change({ state: 'BlockedQuota', failureReason: 'claude-quota' });
  assert.equal(await page.evaluate(() => window.__writes), 0);
  await change({ state: 'BlockedAuth', failureReason: 'claude-auth' });
  await page.getByRole('heading', { name: 'The Claude token was rejected or has expired' }).waitFor();
  assert.deepEqual(await page.locator('#pipeline .primary:visible').allTextContents(), ['Open Settings']);
  await change({ state: 'Correcting', failureReason: null });
  assert.equal(await page.locator('#notice').isHidden(), true);
  assert.equal(await page.locator('#state').textContent(), 'Correcting');
  assert.equal(await page.locator('#steps').isVisible(), true);
  await context.close();
});

const LINES = [
  { line: 1, before: 'Guest-1: Tatle is nice', after: 'Guest-1: Tatl is nice', claudeAfter: 'Guest-1: Tatl is nice', edit: null },
  { line: 2, before: 'Guest-1: the old plan stays here', after: 'Guest-1: the mine plan stays here', claudeAfter: 'Guest-1: the new plan stays here', edit: 'edited' },
];
const DOUBTS = [
  { heard: 'Tattle', likely: 'Tatl', lines: [{ line: 7, before: 'Guest-1: the Tattle app', after: 'Guest-1: the Tattle app', edit: null, state: 'open' }] },
  { heard: 'old', likely: '', lines: [] },
];
// The transcript the host would serve: the text after each correction, and a filler line everywhere else.
const transcriptOf = (changes, doubts = []) => {
  const all = [...changes, ...doubts.flatMap((d) => d.lines)];
  const last = Math.max(8, ...all.map((c) => c.line));
  return Array.from({ length: last }, (_, i) => all.find((c) => c.line === i + 1)?.after ?? `Guest-${(i % 2) + 1}: filler words for line ${i + 1}`).join('\n');
};
// Serves the made-up corrections; a PUT or DELETE is recorded and applied to the rows, and the recording turns outdated.
const editable = async (viewport, options = {}, doubts = []) => {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const rows = structuredClone(LINES);
  doubts = structuredClone(doubts);
  const calls = [];
  let outdated = false;
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...DONE, outputOutdated: outdated } }));
  await page.route('**/api/recordings/t1/corrections', (route) => route.fulfill({ json: { changes: rows, skipped: [], doubts } }));
  await page.route('**/api/recordings/t1/artifacts/transcript.corrected.txt', (route) => route.fulfill({ body: transcriptOf(rows, doubts), contentType: 'text/plain' }));
  await page.route('**/api/recordings/t1/corrections/**', async (route) => {
    const req = route.request();
    const line = Number(new URL(req.url()).pathname.split('/')[5]);
    const body = req.postDataJSON();
    calls.push({ method: req.method(), url: new URL(req.url()).pathname, body });
    const row = rows.find((r) => r.line === line) ?? doubts.flatMap((d) => d.lines).find((l) => l.line === line);
    if (req.method() === 'DELETE') Object.assign(row, { after: row.claudeAfter ?? row.before, edit: null });
    else if (body.revert) Object.assign(row, { after: row.before, edit: 'reverted' });
    else Object.assign(row, { after: body.after, edit: 'edited', ...(row.state && { state: 'changed' }) });
    outdated = true;
    await route.fulfill({ status: 204 });
  });
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.locator('[data-filter="all"]').click();
  await page.locator('#lines .wline').first().waitFor();
  return { context, page, calls };
};
const fix = (page, text) => page.locator('#lines .fix', { hasText: text });

test('Corrections show the old words crossed out and the new words, with a number and a summary above', async () => {
  const { context, page } = await editable({ width: 390, height: 844 }, { colorScheme: 'dark' });
  assert.equal(await page.locator('#correctionCount').textContent(), '2 corrections');
  assert.deepEqual(await page.locator('#lines .fix del').allTextContents(), ['Tatle', 'old']);
  assert.deepEqual(await page.locator('#lines .fix ins').allTextContents(), ['Tatl', 'mine']); // only the changed words
  assert.deepEqual(await page.locator('#lines .fix .wnum').allTextContents(), ['1', '2']);
  assert.deepEqual((await page.locator('#lines .wline .spk').allTextContents()).slice(0, 4), ['Guest-1', '', '', 'Guest-2'], 'one speaker in a row shows the name once');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/corrections-390-dark.png` });
  await context.close();
});

test('A press shows the buttons of the list; Put it back sends the revert, and Undo takes it back', async () => {
  const { context, page, calls } = await editable({ width: 1280, height: 800 }, { colorScheme: 'light' });
  await fix(page, 'Tatl').click();
  assert.equal(await fix(page, 'Tatl').getAttribute('aria-expanded'), 'true');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/corrections-open-1280-light.png` });
  for (const b of await page.locator('.wbox button').all()) assert.ok((await b.boundingBox()).height >= 44);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.wbox button').count(), 0);
  await fix(page, 'Tatl').click();
  await page.getByRole('button', { name: /^Put .*back$/ }).click();
  await page.locator('#lines ins', { hasText: 'Tatle' }).waitFor();
  assert.deepEqual(calls, [{ method: 'PUT', url: '/api/recordings/t1/corrections/1', body: { revert: true } }]);
  await page.waitForFunction(() => !document.getElementById('outdated').hidden);
  await page.locator('#lines .fix').first().click();
  await page.locator('.wbox').getByText('Put back', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.locator('#lines ins', { hasText: /^Tatl$/ }).waitFor();
  assert.equal(calls[1].method, 'DELETE');
  await context.close();
});

test('Change it opens a field with the text; Save sends the text after the label; Escape sends nothing', async () => {
  const { context, page, calls } = await editable({ width: 390, height: 844 }, { colorScheme: 'dark' });
  await fix(page, 'Tatl').click();
  await page.getByRole('button', { name: 'Change it' }).click();
  const input = page.getByRole('textbox', { name: 'Line 1 text' });
  assert.equal(await input.inputValue(), 'Tatl is nice');
  await input.press('Escape');
  assert.equal(await page.locator('#lines input').count(), 0);
  assert.deepEqual(calls, []);
  await page.getByRole('button', { name: 'Change it' }).click(); // the buttons stay under the line
  await input.fill('Tatl is great');
  await input.press('Enter');
  await page.locator('#lines ins', { hasText: 'great' }).waitFor();
  assert.deepEqual(calls, [{ method: 'PUT', url: '/api/recordings/t1/corrections/1', body: { after: 'Guest-1: Tatl is great' } }]);
  await page.waitForFunction(() => !document.getElementById('outdated').hidden);
  await context.close();
});

test('The owner\'s own change is marked and Undo sends DELETE', async () => {
  const { context, page, calls } = await editable({ width: 390, height: 844 });
  await fix(page, 'mine').click();
  await page.locator('.wbox').getByText('Changed', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.locator('#lines ins', { hasText: 'new' }).waitFor();
  assert.deepEqual(calls, [{ method: 'DELETE', url: '/api/recordings/t1/corrections/2/edit', body: null }]);
  await context.close();
});

test('A possible error has the dashed box of the list; a press shows its buttons, and Type saves the words', async () => {
  const { context, page, calls } = await editable({ width: 390, height: 844 }, { colorScheme: 'dark', hasTouch: true }, DOUBTS);
  assert.equal(await page.locator('#correctionCount').textContent(), '2 corrections, 2 possible errors');
  assert.equal(await page.locator('#looseDoubts li').textContent(), 'Heard “old”, likely UnclearNot fixed'); // no line: listed, no field
  const doubt = page.locator('[data-line="7"] .fix');
  assert.equal(await doubt.locator('.wl-heard').textContent(), 'Tattle');
  assert.equal(await doubt.locator('.wl-likely').textContent(), 'Tatl');
  assert.equal(await doubt.locator('.wl-likely').evaluate((e) => getComputedStyle(e).borderTopStyle), 'dashed');
  await doubt.click();
  assert.deepEqual(await page.locator('.wbox .wl-actions button').allTextContents(), ['Use “Tatl”', 'Keep “Tattle”', 'Type it']);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/doubt-open-390-dark.png` });
  await page.getByRole('button', { name: 'Type it' }).click();
  const input = page.getByRole('textbox', { name: 'Line 7 text' });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Line 7 text');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await input.fill('the Tatl app');
  await input.press('Enter');
  await page.locator('[data-line="7"] .fix ins').waitFor();
  assert.deepEqual(calls, [{ method: 'PUT', url: '/api/recordings/t1/corrections/7', body: { after: 'Guest-1: the Tatl app', checked: ['Tattle'] } }]);
  assert.equal(await page.locator('#lines .wl-likely').count(), 0);
  await context.close();
});

test('Next correction jumps to the next mark', async () => {
  const { context, page } = await editable({ width: 1280, height: 800 });
  for (const label of ['Correction 1: Tatle, now Tatl', 'Correction 2: old, now mine']) {
    await page.getByRole('button', { name: 'Next correction' }).click();
    assert.equal(await page.evaluate(() => document.activeElement.ariaLabel), label);
  }
  await context.close();
});

// One line, a PUT that answers as the test says, and a recording whose state the test can change.
const saving = async (put, state = 'Done', viewport = { width: 390, height: 844 }, live = false) => {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const s = { state, outdated: false, edited: false, puts: 0, retries: 0 };
  const row = () => ({ line: 1, before: 'Guest-1: Tatle', after: s.edited ? 'Guest-1: Tatl is great' : 'Guest-1: Tatl', claudeAfter: 'Guest-1: Tatl', edit: s.edited ? 'edited' : null });
  if (live) await page.routeWebSocket('**/api/live', (ws) => { s.live = ws; });
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...DONE, state: s.state, outputOutdated: s.outdated } }));
  await page.route('**/api/recordings/t1/corrections', (route) => route.fulfill({ json: { canEdit: !['Queued', 'Finalizing'].includes(s.state), skipped: [], changes: [row()] } }));
  await page.route('**/api/recordings/t1/artifacts/transcript.corrected.txt', (route) => route.fulfill({ body: row().after, contentType: 'text/plain' }));
  await page.route('**/api/recordings/t1/corrections/1', async (route) => {
    s.puts++;
    await new Promise((r) => setTimeout(r, 150));
    if (put === 'abort') return route.abort();
    if (put === 200 || put === 204) { s.edited = true; s.outdated = true; }
    await route.fulfill({ status: put });
  });
  await page.route('**/api/recordings/t1/retry', (route) => { s.retries++; return route.fulfill({ status: 204 }); });
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByRole('tab', { name: 'Word for word' }).click(); // before Done too: the tab opens when chosen
  await page.locator('[data-filter="all"]').click();
  await page.locator('#lines .fix').waitFor();
  return { context, page, s };
};
const typeAndSave = async (page, text) => {
  await page.locator('#lines .fix').click();
  await page.getByRole('button', { name: 'Change it' }).click();
  await page.getByRole('textbox', { name: 'Line 1 text' }).fill(text);
  await page.locator('#lines').getByRole('button', { name: 'Save', exact: true }).click();
};

test('A save that works shows the text and offers Update the text now', async () => {
  const { context, page, s } = await saving(204);
  await typeAndSave(page, 'Tatl is great');
  await page.locator('#lines ins', { hasText: 'great' }).waitFor();
  await page.getByText('1 change. I update the text when you are done.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/saved-phone.png` });
  await page.getByRole('button', { name: 'Update the text now' }).click();
  await page.waitForTimeout(200);
  assert.equal(s.retries, 1);
  await context.close();
});

test('A refused save keeps the form and the text and gives the reason', async () => {
  const { context, page } = await saving(409);
  await typeAndSave(page, 'My fix');
  const msg = page.locator('#lines [role=alert]');
  await msg.waitFor();
  assert.equal(await msg.textContent(), 'Not saved. I am working on this recording. Try again when I am done.');
  assert.equal(await page.getByRole('textbox', { name: 'Line 1 text' }).inputValue(), 'My fix');
  await context.close();
});

test('A failed request without a response says Try again', async () => {
  const { context, page } = await saving('abort');
  await typeAndSave(page, 'My fix');
  await page.locator('#lines [role=alert]').waitFor();
  assert.equal(await page.locator('#lines [role=alert]').textContent(), 'Not saved. Try again.');
  assert.equal(await page.getByRole('textbox', { name: 'Line 1 text' }).inputValue(), 'My fix');
  assert.equal(await page.locator('#lines').getByRole('button', { name: 'Save', exact: true }).isEnabled(), true);
  await context.close();
});

test('Two fast presses on Save send one request', async () => {
  const { context, page, s } = await saving(204);
  await page.locator('#lines .fix').click();
  await page.getByRole('button', { name: 'Change it' }).click();
  await page.getByRole('textbox', { name: 'Line 1 text' }).fill('Fast');
  await page.locator('#lines').getByRole('button', { name: 'Save', exact: true }).evaluate((b) => { b.click(); b.click(); });
  await page.locator('#lines ins', { hasText: 'great' }).waitFor();
  assert.equal(s.puts, 1);
  await context.close();
});

test('While Tatl works the edit buttons are disabled with a reason, and enable when the state changes', async () => {
  const { context, page, s } = await saving(204, 'Queued', undefined, true);
  await page.locator('#lines .fix').click();
  assert.equal(await page.getByRole('button', { name: 'Change it' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: /^Put .*back$/ }).isDisabled(), true);
  assert.equal(await page.locator('#correctionNoteText').textContent(), 'I am working on this recording. You can edit when I am done.');
  s.state = 'Done';
  s.live.send(JSON.stringify({ type: 'state', id: 't1' })); // the server pushes a state change
  await page.waitForFunction(() => !document.querySelector('.wbox button').disabled, null, { timeout: 15000 });
  assert.equal(await page.locator('#correctionNote').isHidden(), true);
  await context.close();
});

test('Play on another line stops the first; only the second plays, on a gold line', async () => {
  const { context, page } = await editable({ width: 390, height: 844 }, { hasTouch: true });
  const posts = [];
  await page.route('**/api/recordings/t1/clips', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: 200, body: '' }); });
  await page.route('**/api/recordings/t1/clips/**', (route) => route.fulfill({ status: 200, body: 'x', contentType: 'audio/wav' }));
  await page.evaluate(() => { window.__audio = []; HTMLMediaElement.prototype.play = function play() { window.__audio.push('play ' + this.src.split('/').pop()); return Promise.resolve(); }; HTMLMediaElement.prototype.pause = function pause() { window.__audio.push('pause'); }; });
  const play = page.getByRole('button', { name: 'Play line 2' });
  const box = await play.boundingBox();
  assert.deepEqual([box.width, box.height], [44, 44]);
  await play.click();
  await page.getByRole('button', { name: 'Stop line 2' }).waitFor();
  await page.getByRole('button', { name: 'Play line 5' }).click();
  await page.getByRole('button', { name: 'Stop line 5' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Play line 2' }).count(), 1, 'line 2 is back to play');
  assert.equal(await page.locator('#lines .wline.playing').count(), 1);
  assert.equal(await page.locator('.wline.playing').getAttribute('data-line'), '5');
  assert.notEqual(await page.locator('.wline.playing').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)');
  assert.deepEqual(posts, [{ purpose: 'transcript', line: 2 }, { purpose: 'transcript', line: 5 }]);
  assert.equal((await page.evaluate(() => window.__audio)).filter((a) => a.startsWith('play')).at(-1), 'play 5');
  await context.close();
});

test('A 409 on a clip hides the play buttons and the fix still opens', async () => {
  const { context, page, calls } = await editable({ width: 390, height: 844 }, { hasTouch: true });
  await page.route('**/api/recordings/t1/clips', (route) => route.fulfill({ status: 409, body: '' }));
  await page.getByRole('button', { name: 'Play line 1' }).click();
  await page.locator('#lines .play').first().waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#lines .play:visible').count(), 0);
  await fix(page, 'Tatl').click();
  assert.equal(await page.getByRole('button', { name: 'Change it' }).count(), 1);
  assert.deepEqual(calls, []);
  await context.close();
});

test('Find marks and counts the matches, and Next match moves to the next one', async () => {
  const { context, page } = await editable({ width: 1280, height: 800 });
  await page.getByRole('searchbox', { name: 'Find in this transcript' }).fill('filler');
  await page.getByText('6 matches').waitFor();
  assert.equal(await page.locator('mark.hit').count(), 6);
  await page.getByRole('button', { name: 'Next match' }).click();
  assert.equal(await page.locator('mark.hit.now').count(), 1);
  await page.getByRole('searchbox', { name: 'Find in this transcript' }).fill('zzz');
  await page.getByText('No matches').waitFor();
  assert.equal(await page.locator('mark.hit').count(), 0);
  await context.close();
});

// Opens the tab of a transcript of `count` lines. `open` is the time of the page to show it, `draw` the time to build the lines,
// `plain` the time to build as many bare rows.
const openLines = async (count) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const text = Array.from({ length: count }, (_, i) => `Guest-${(i % 2) + 1}: this is invented line number ${i + 1} of the long talk${i === count - 1 ? ' with the needle' : ''}`).join('\n');
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: DONE }));
  await page.route('**/api/recordings/t1/corrections', (route) => route.fulfill({ json: { changes: [{ line: 10, before: 'Guest-1: Tatle', after: 'Guest-1: Tatl', claudeAfter: 'Guest-1: Tatl', edit: null }], skipped: [] } }));
  await page.route('**/api/recordings/t1/artifacts/transcript.corrected.txt', (route) => route.fulfill({ body: text, contentType: 'text/plain' }));
  await page.goto(`${base}/recording.html?id=t1`);
  await page.locator('#tab-words').waitFor();
  await page.locator('#lines .wline').first().waitFor({ state: 'attached' });
  const ms = await page.evaluate(async () => {
    const tab = document.getElementById('tab-words');
    await new Promise((r) => setTimeout(r, 300)); // the lines are built when the data is there, also in a tab that is not shown
    const t0 = performance.now();
    tab.click();
    document.querySelector('[data-filter="all"]').click();
    void document.body.offsetHeight; // the layout now: a wait for a frame would measure the load of the machine
    const open = performance.now() - t0;
    // A yardstick that shares no code with the page: as many bare rows, each with a few parts.
    const t1 = performance.now();
    const rows = document.createDocumentFragment();
    for (let i = document.querySelectorAll('#lines .wline').length; i > 0; i--) {
      const row = document.createElement('div');
      for (const tag of ['button', 'strong', 'div', 'div', 'div']) row.appendChild(document.createElement(tag)).textContent = `part ${i}`;
      rows.append(row);
    }
    document.createElement('div').append(rows);
    return { open, draw: performance.getEntriesByName('words-draw')[0].duration, plain: performance.now() - t1 };
  });
  assert.equal(await page.locator('#lines .wline').count(), count);
  return { context, page, ms };
};

test('3000 lines cost little more to open than 100 lines, and Find reaches the last line', async () => {
  // A time in milliseconds tests the machine. So the long list is compared with a short one, in turns, and the best time of each counts.
  const best = { 100: { open: Infinity, draw: Infinity, plain: Infinity }, 3000: { open: Infinity, draw: Infinity, plain: Infinity } };
  let last;
  for (const count of [100, 3000, 100, 3000, 100, 3000]) {
    await last?.context.close();
    last = await openLines(count);
    for (const key of ['open', 'draw', 'plain']) best[count][key] = Math.min(best[count][key], last.ms[key]);
  }
  const { 100: short, 3000: long } = best;
  // The lines off the screen are not laid out: about 4 times, and over 10 times when each line is.
  assert.ok(long.open < 7 * short.open, `the tab opened in ${long.open} ms, with 100 lines in ${short.open} ms`);
  // 30 times the lines: building them must not grow faster than their number.
  assert.ok(long.draw < 90 * short.draw, `3000 lines were built in ${long.draw} ms, 100 lines in ${short.draw} ms`);
  // The ratio above misses a line that is slow at any length. A line of the page costs about 5 bare rows; 25 leaves room for noise.
  assert.ok(long.draw < 25 * long.plain, `3000 lines were built in ${long.draw} ms, as many bare rows in ${long.plain} ms`);
  const { context, page } = last;
  await page.getByRole('searchbox', { name: 'Find in this transcript' }).fill('needle');
  await page.getByText('1 match').waitFor();
  await page.getByRole('button', { name: 'Next match' }).click();
  assert.equal(await page.locator('mark.hit.now').isVisible(), true);
  await context.close();
});

test('The tab shows before the recording is done, as soon as a transcript exists', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: { ...DONE, state: 'Queued', artifacts: { raw: true } } }));
  await page.route('**/api/recordings/t1/artifacts/transcript.raw.txt', (route) => route.fulfill({ body: 'Guest-1: Tatl is nice\nGuest-2: yes', contentType: 'text/plain' }));
  await page.goto(`${base}/recording.html?id=t1`);
  await page.getByRole('tab', { name: 'Word for word' }).waitFor();
  assert.equal(await page.getByRole('tab', { name: 'What was said', includeHidden: true }).count(), 1);
  assert.equal(await page.getByRole('tab', { name: 'What was said', includeHidden: true }).isHidden(), true);
  await page.getByRole('tab', { name: 'Word for word' }).click();
  await page.getByText('Tatl is nice').waitFor();
  assert.equal(await page.locator('#nextFix').isHidden(), true);
  await context.close();
});
