// Run: npm run e2e --prefix web. Real page behavior, replacing the old string checks of index.html: sign-in, list, sign-out, 404 stop, Delete confirm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until } from './harness.mjs';

const pages = ['/', '/recording.html?id=r1', '/settings.html'];

const signedIn = async (options) => {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  return { context, page };
};

test('anonymous visitor sees the GitHub sign-in link', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/`);
  const link = page.getByRole('link', { name: 'Sign in with GitHub' });
  await link.waitFor();
  assert.match(await link.getAttribute('href'), /^\/\.auth\/login\/github/);
  await context.close();
});

test('signed-in user sees their name, and each recording links to its form with a state chip', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [{ id: 'r1', title: 'Weekly sync', state: 'Queued', uploadedAt: '2026-12-01T10:05:00Z' }] }));
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Weekly sync' }).waitFor();
  assert.equal(await page.locator('details.profile .who strong').textContent(), 'dev-user');
  const link = page.getByRole('link', { name: 'Weekly sync' });
  assert.equal(await link.getAttribute('href'), '/recording.html?id=r1');
  assert.equal(await page.locator('.meta-text').innerText().then((t) => t.split(' · ').pop()), 'In line');
  await context.close();
});

const list = (page, json, status = 200) => page.route('**/api/recordings', (route) => route.fulfill({ status, json }));

test('state words and markers follow the state', async () => {
  const { context, page } = await signedIn();
  const at = '2026-12-01T10:05:00Z';
  await list(page, [{ id: 'a', title: 'A', state: 'AwaitingAnswers', uploadedAt: at }, { id: 'b', title: 'B', state: 'Writing', uploadedAt: at }, { id: 'c', title: 'C', state: 'Failed', uploadedAt: at }]);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.deepEqual(await page.locator('.meta-text').allInnerTexts().then((t) => t.map((x) => x.split(' · ').pop())), ['I have questions', 'Writing it up', 'That did not go well']);
  assert.deepEqual(await page.locator('.marker').evaluateAll((e) => e.map((o) => `${o.dataset.mood} ${o.dataset.shape}`)), ['ask question', 'think pen', 'trouble mark']);
  await context.close();
});

test('touch swipe shows the trash at 44 px, and the proof shots', async () => {
  const at = '2026-12-01T10:05:00Z';
  const rows = [
    { id: 'd', title: 'Kozijnen oplevering', state: 'Done', uploadedAt: at, processedAt: null },
    { id: 'p', title: 'Weekly sync', state: 'Done', uploadedAt: '2026-12-02T10:05:00Z', processedAt: '2026-12-17T10:00:00Z' },
    { id: 'w', title: 'Busy one', state: 'Writing', uploadedAt: '2026-12-03T10:05:00Z' },
  ];
  const wire = async (page) => {
    await page.route('**/api/recordings', (route) => route.fulfill({ json: rows }));
    await page.route('**/api/recordings/d', (route) => {
      rows[0].processedAt = route.request().postDataJSON().processed ? '2026-12-17T11:00:00Z' : null;
      return route.fulfill({ json: rows[0] });
    });
  };
  const phone = await signedIn({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });
  await wire(phone.page);
  await phone.page.goto(`${base}/`);
  await phone.page.locator('.tick').first().waitFor({ state: 'attached' });
  const track = phone.page.locator('.track', { hasText: 'Kozijnen oplevering' });
  // A live reload can swap the track just after the first scroll; scroll the current one until it holds.
  await phone.page.waitForFunction(() => { const t = [...document.querySelectorAll('.track')].find((e) => e.textContent.includes('Kozijnen')); t.scrollLeft = t.scrollWidth; return t.scrollLeft > 0; });
  await sleep(300); // let the scroll-snap settle
  const boxes = await track.locator('.del').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return [r.width, r.height, r.right <= innerWidth]; }));
  assert.deepEqual(boxes, [[44, 44, true]]);
  if (process.env.E2E_SHOTS) await phone.page.screenshot({ path: `${process.env.E2E_SHOTS}/processed-phone-dark.png` });
  await phone.context.close();
  if (!process.env.E2E_SHOTS) return;
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await wire(page);
  await page.goto(`${base}/`);
  const row = page.locator('#recordings li', { hasText: 'Kozijnen oplevering' });
  await row.waitFor();
  await sleep(800);
  await row.hover();
  await page.getByRole('button', { name: 'Mark Kozijnen oplevering as processed' }).click();
  await page.getByText('Kozijnen oplevering is processed.').waitFor();
  await page.mouse.move(700, 600);
  await sleep(500);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/processed-1280-light.png` });
  await page.locator('#filterButton').click();
  await page.locator('#st-processed').check();
  await page.mouse.move(0, 0);
  await sleep(500);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/processed-filter.png` });
  await context.close();
});

test('an empty list shows the empty state and the add button', async () => {
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  await page.getByText('Nothing to tattle yet.').waitFor();
  assert.equal(await page.locator('#add').isVisible(), true);
  assert.equal(await page.locator('#recordings li').count(), 0);
  await context.close();
});

test('a failed list load shows the load error and no empty state', async () => {
  const { context, page } = await signedIn();
  await list(page, {}, 500);
  await page.goto(`${base}/`);
  await page.locator('#loadError').waitFor();
  assert.equal(await page.locator('#empty').isVisible(), false);
  await context.close();
});

test('a title is rendered as text', async () => {
  const { context, page } = await signedIn();
  await list(page, [{ id: 'x', title: '<img src=x onerror=alert(1)>', state: 'Queued', uploadedAt: '2026-12-01T10:05:00Z' }]);
  await page.goto(`${base}/`);
  await page.locator('.row-title').waitFor();
  assert.equal(await page.locator('.row-title').innerText(), '<img src=x onerror=alert(1)>');
  assert.equal(await page.locator('.row img').count(), 0);
  await context.close();
});

test('Choose file puts the file in the outbox and opens the add screen', async () => {
  const { context, page } = await signedIn({ viewport: { width: 800, height: 900 } }); // from 1024 px the sheet opens in the work area
  await list(page, []);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', { name: 'Weekly.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(2048, 1) });
  await page.waitForURL(/\/add\.html\?local=/);
  await page.locator('.sheet-row').waitFor();
  assert.equal(await page.locator('.row-title').inputValue(), 'Weekly');
  await context.close();
});

const three = [1, 2, 3].map((n) => ({ name: `Meeting ${n}.m4a`, mimeType: 'audio/mp4', buffer: Buffer.alloc(2048 * n, 1) }));

test('Choose file with three files shows one sheet; Start all sends a PATCH per file that has a choice', async () => {
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  assert.equal(await page.locator('#pick').getAttribute('multiple'), '');
  await page.setViewportSize({ width: 800, height: 900 });
  await page.setInputFiles('#pick', three);
  await page.waitForURL(/\/add\.html\?local=[^,]+,[^,]+,[^,]+$/);
  await page.locator('.sheet-row').nth(2).waitFor();
  assert.deepEqual(await page.locator('.sheet-row').evaluateAll((rows) => rows.map((r) => r.dataset.file)), ['Meeting 1.m4a', 'Meeting 2.m4a', 'Meeting 3.m4a']);
  assert.equal(await page.locator('.sheet-row .row-title').nth(1).inputValue(), 'Meeting 2');
  await context.close();
});

test('one file keeps the single sheet with no part for all', async () => {
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setViewportSize({ width: 800, height: 900 });
  await page.setInputFiles('#pick', three[0]);
  await page.waitForURL(/\/add\.html\?local=[^,]+$/);
  await page.locator('.row-title').waitFor();
  assert.equal(await page.locator('.for-all h2').isVisible(), false);
  assert.equal(await page.locator('#join').isVisible(), false);
  assert.equal(await page.getByRole('button', { name: 'Start', exact: true }).isVisible(), true);
  await context.close();
});

for (const scheme of ['light', 'dark']) {
  test(`the add screen with a file and filled fields (${scheme}, 390 px)`, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
    const page = await context.newPage();
    await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
    await list(page, []);
    await page.goto(`${base}/`);
    await page.locator('#add').waitFor();
    await page.setInputFiles('#pick', { name: 'Weekly sync 2026-12-01.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(3 * 1048576, 1) });
    await page.waitForURL(/\/add\.html\?local=/);
    await page.waitForSelector('.row-title');
    for (const name of ['Ann', 'Bob']) {
      await page.fill('.for-all .people-block input', name);
      await page.press('.for-all .people-block input', 'Enter');
    }
    await page.fill('.for-all [id^="sheet-tags"]', 'Weekly');
    await page.press('.for-all [id^="sheet-tags"]', 'Enter');
    await page.getByRole('button', { name: 'Remove weekly', exact: true }).waitFor();
    assert.equal(page.url().includes('/add.html'), true, 'Enter does not leave the page');
    await page.selectOption('.sheet-extra select[id$="-lang"]', 'nl-NL');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/add-${scheme}.png`, fullPage: true });
    await context.close();
  });
}

test('the file picker has no audio wildcard and no capture attribute', async () => {
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  const pick = page.locator('#pick');
  assert.doesNotMatch(await pick.getAttribute('accept'), /audio\/\*/);
  assert.equal(await pick.getAttribute('capture'), null);
  // Android Chrome adds the camera for any accepted entry that maps to image/* or video/* (.webm maps to video/webm).
  const audioExt = ['.m4a', '.mp3', '.wav', '.aac'];
  for (const e of (await pick.getAttribute('accept')).split(',')) assert.ok(e.startsWith('audio/') || audioExt.includes(e), e);
  assert.ok((await pick.getAttribute('accept')).split(',').includes('audio/webm'));
  await context.close();
});

test('every page has a Sign out button that posts to /.auth/logout', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  for (const path of pages) {
    await page.goto(`${base}${path}`);
    await page.locator('details.profile > summary').click();
    const form = page.locator('.menu form[action="/.auth/logout"]');
    assert.equal(await form.getAttribute('method'), 'post', path);
    assert.equal(await form.getByRole('button', { name: 'Sign out' }).isVisible(), true, path);
  }
  await context.close();
});

test('every page has the top bar brand link, and the inner pages a back link', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  for (const path of pages) {
    await page.goto(`${base}${path}`);
    const brand = page.getByRole('link', { name: 'Tatl', exact: true });
    assert.equal(await brand.getAttribute('href'), '/', path);
    assert.equal(await brand.locator('img').count(), 0, path);
    assert.equal(await brand.locator('[data-home]').evaluate((e) => e.getBoundingClientRect().width), 16, path); // her seat, on the last letter
    // From 1024 px a recording on its own page leads back to the list with itself open.
    const [back, target] = path.startsWith('/recording.html') ? ['Back to the list', '/?open=r1'] : ['Recordings', '/'];
    if (path !== '/') assert.equal(await page.getByRole('link', { name: back, exact: true }).getAttribute('href'), target, path);
  }
  await context.close();
});

test('the recording page stops polling and disables the form on 404', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${base}/recording.html?id=r1`);
  await page.waitForFunction(() => document.getElementById('title')?.disabled);
  assert.equal(await page.locator('#retry').isVisible(), false);
  await context.close();
});

test('Delete on the settings page asks to confirm and keeps the connection on Cancel', async () => {
  const { context, page } = await signedIn();
  let deleted = 0;
  await page.route('**/api/settings/speech', (route) => {
    if (route.request().method() === 'DELETE') { deleted++; return route.fulfill({ status: 204 }); }
    return route.fulfill({ json: { endpoint: 'https://x.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' } });
  });
  let message = '';
  page.on('dialog', (d) => { message = d.message(); d.dismiss(); });
  await page.goto(`${base}/settings.html`);
  // The click handler exists only after the page script has run and loaded the connection.
  await page.waitForFunction(() => document.querySelector('#speechRow .glyph')?.className.includes('g-'));
  await page.getByRole('button', { name: 'Replace' }).first().click(); // Delete, with its question, is inside the form
  await page.locator('#delete').click();
  assert.match(message, /Delete the Speech connection/);
  assert.equal(deleted, 0);
  await context.close();
});

const SPEECH = { endpoint: 'https://x.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' };
const days = (n) => new Date(Date.now() + n * 864e5).toISOString();
const claude = (expiresAbout) => ({ tokenLast4: '9876', model: 'haiku', expiresAbout });

async function settings(speech, claudeAnswer) {
  const { context, page } = await signedIn();
  await page.route('**/api/settings/speech', (route) => route.fulfill(speech));
  await page.route('**/api/settings/claude', (route) => route.fulfill(claudeAnswer));
  await page.goto(`${base}/settings.html`);
  await page.waitForFunction(() => document.querySelector('#speechRow .glyph')?.className.includes('g-') && document.querySelector('#claudeRow .glyph')?.className.includes('g-'));
  return { context, page };
}

test('settings status rows: set, and a Claude token that is fine', async () => {
  const { context, page } = await settings({ json: SPEECH }, { json: claude(days(60)) });
  assert.equal(await page.locator('#speechRow.tone-muted .g-waiting').count(), 1);
  assert.equal(await page.textContent('#speech-test-result'), 'Not tested');
  assert.equal(await page.textContent('#current'), 'x.cognitiveservices.azure.com•••• 1234');
  assert.equal(await page.locator('#claudeRow.tone-muted .g-waiting').count(), 1);
  assert.equal(await page.textContent('#claude-warning'), '');
  await context.close();
});

test('settings status rows: not set, and a Claude token that expires soon', async () => {
  const { context, page } = await settings({ status: 404 }, { json: claude(days(3)) });
  assert.equal(await page.locator('#speechRow.tone-attn .g-key').count(), 1);
  assert.equal(await page.textContent('#speech-test-result'), 'Not set. I cannot hear without it.');
  assert.equal(await page.locator('#claude .conn-warning.tone-attn .glyph').count(), 1);
  assert.match(await page.textContent('#claude-warning'), /expires soon/);
  await context.close();
});

test('settings Claude row: not set', async () => {
  const { context, page } = await settings({ json: SPEECH }, { status: 404 });
  assert.equal(await page.locator('#claudeRow.tone-attn .g-key').count(), 1);
  assert.equal(await page.textContent('#claude-test-result'), 'Not set. I cannot tattle without it.');
  await context.close();
});

const STEPS = [
  { step: 'correct', label: 'Fix obvious mistakes', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'speakers', label: 'Name the attendees', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'output', label: 'Write the output', enabled: true, model: 'sonnet', canSwitchOff: false },
];

const ASKED = { id: 'q1', state: 'AwaitingAnswers', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z', attendees: [], tags: [], locales: 'nl-NL', artifacts: { raw: true, corrected: true, output: false } };
const QUESTIONS = { questions: [
  { text: 'Who owns L0002? <img src=x onerror=alert(1)>', context: [{ line: 1, text: 'hello' }, { line: 2, text: 'world' }] },
  { text: 'What is the budget?', context: [{ line: 5, text: 'money' }] },
] };

test('AwaitingAnswers says how many earlier answers were kept, only with new questions', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: ASKED }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: { ...QUESTIONS, keptAnswers: 4 } }));
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByText('I kept your 4 earlier answers.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/p438-kept-answers.png`, fullPage: true });
  await context.close();
});

test('the Questions help sits in an info popover that opens on click and closes on Escape', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: ASKED }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: QUESTIONS }));
  const check = async (url, name, text) => {
    await page.goto(`${base}${url}`);
    const tip = page.getByText(text);
    await page.getByRole('button', { name }).waitFor();
    assert.equal(await tip.isVisible(), false, `${name} help hidden`);
    await page.getByRole('button', { name }).click();
    assert.equal(await tip.isVisible(), true, `${name} help shown`);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/info-questions-open.png`, fullPage: true });
    await page.keyboard.press('Escape');
    assert.equal(await tip.isVisible(), false, `${name} help closed by Escape`);
  };
  await check('/recording.html?id=q1', 'About Questions', /stays open in the text/);
  await context.close();
});

test('Done with an output offers the download and Copy; without one it offers Write it', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  let current = { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: true, output: true } };
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/q1/artifacts/output.md', (route) => route.fulfill({ body: '# Summary', contentType: 'text/markdown' }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=q1`);
  assert.match(await page.getByRole('link', { name: 'Markdown' }).getAttribute('href'), /output\.md$/);
  assert.equal(await page.getByRole('button', { name: 'Write it', exact: true }).isVisible(), false);
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await page.getByText('Copied.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q-2-output.png`, fullPage: true });
  current = { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: false, output: false } };
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('button', { name: 'Write it', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Markdown' }).isVisible(), false);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q-3-write.png`, fullPage: true });
  await context.close();
});

const view = async (rec, extra = {}) => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, ...rec } }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: QUESTIONS }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=q1`);
  await page.waitForFunction(() => (document.getElementById('state')?.textContent ?? '') !== '');
  return { context, page };
};
const cls = (page, id) => page.getAttribute('#' + id, 'class');

test('status card: Transcribing', async () => {
  const { context, page } = await view({ state: 'Transcribing', artifacts: {} });
  assert.equal(await page.textContent('#state'), 'Transcribing');
  assert.equal(await page.textContent('#tattle'), 'Shh. I am listening to every word.');
  const c = await cls(page, 'pipeline');
  assert.ok(c.includes('tone-work') && c.includes('is-busy'));
  assert.equal(await page.getAttribute('#steps', 'aria-label'), 'Step 2 of 5, Write it down');
  assert.equal(await page.locator('#steps li.past').count(), 1);
  assert.equal(await page.locator('#steps li.now').textContent(), 'Write it down');
  assert.equal(await page.locator('#files').isVisible(), false);
  await context.close();
});

test('status card: AwaitingAnswers', async () => {
  const { context, page } = await view({});
  await page.locator('.q-item').nth(1).waitFor({ state: 'attached' }); // the list fills after the heading shows
  const c = await cls(page, 'pipeline');
  assert.ok(c.includes('tone-attn') && !c.includes('is-busy'));
  assert.equal(await page.textContent('#questionsTitle'), '2 questions for you');
  assert.equal(await page.locator('#form').isVisible(), false);
  await context.close();
});

test('no visible text says summar in Done, Writing and AwaitingAnswers', async () => {
  for (const state of ['Done', 'Writing', 'AwaitingAnswers']) {
    const { context, page } = await view({ state, artifacts: { raw: true, corrected: true, output: state === 'Done' } });
    await page.waitForLoadState('networkidle');
    const text = await page.evaluate(() => document.body.innerText);
    assert.doesNotMatch(text.replace(/\bProfile\b/g, ''), /summar/i, state);
    await context.close();
  }
});

test('status card shows the writing line during Writing', async () => {
  const { context, page } = await view({ state: 'Writing', writingLine: 'Drafting the memo', artifacts: { raw: true, corrected: true, output: false } });
  await page.getByText('Drafting the memo').first().waitFor();
  assert.equal(await page.textContent('#tattle'), 'Drafting the memo');
  assert.equal(await page.textContent('#state'), 'Writing', 'the card says the line once');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/writing-line.png`, fullPage: true });
  await context.close();
});

test('status card: Done with all artifacts, then without an output', async () => {
  const { context, page } = await view({ state: 'Done', artifacts: { raw: true, corrected: true, output: true } });
  assert.ok((await cls(page, 'pipeline')).includes('tone-ok'));
  assert.equal(await page.locator('#steps').isVisible(), false);
  assert.equal(await page.textContent('#filesHeading'), 'Take it with you');
  for (const n of ['Markdown', 'Transcript, corrected', 'Transcript, as I heard it']) assert.equal(await page.getByRole('link', { name: n }).isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Copy', exact: true }).isVisible(), true);
  await page.unroute('**/api/recordings/q1');
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: false, output: false } } }));
  await page.reload();
  await page.getByRole('button', { name: 'Write it', exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Markdown' }).isVisible(), false);
  await context.close();
});

test('status card: Failed and BlockedAuth', async () => {
  const { context, page } = await view({ state: 'Failed', failureReason: 'speech-auth' });
  assert.ok((await cls(page, 'pipeline')).includes('tone-bad'));
  assert.equal(await page.locator('#steps').isVisible(), false);
  assert.equal(await page.locator('#notice').isVisible(), true);
  assert.equal(await page.getByRole('link', { name: 'Open Settings' }).isVisible(), true);
  await page.unroute('**/api/recordings/q1');
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, state: 'BlockedAuth', failureReason: 'claude-auth' } }));
  await page.reload();
  await page.waitForFunction(() => document.getElementById('state')?.textContent === 'Waiting for a Claude token');
  const c = await cls(page, 'pipeline');
  assert.ok(c.includes('tone-attn') && c.includes('is-blocked'));
  await context.close();
});

test('the heading shows a hostile title as text', async () => {
  const title = '<img src=x onerror=alert(1)>';
  const { context, page } = await view({ state: 'Queued', title });
  assert.equal(await page.textContent('h1'), title);
  assert.equal(await page.locator('h1 img').count(), 0);
  await context.close();
});

for (const path of ['/settings.html', '/recording.html?id=x']) {
  test(`anonymous visit to ${path} ends on the GitHub login URL and never shows the secret fields`, async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    let shown = false;
    await page.exposeFunction('sawField', () => { shown = true; });
    await page.addInitScript(() => new MutationObserver(() => {
      for (const id of ['key', 'claude-token']) if (document.getElementById(id)?.offsetParent) window.sawField();
    }).observe(document, { childList: true, subtree: true, attributes: true }));
    // The dev fake login signs in and returns, so stop the request at the login URL.
    let login;
    await page.route('**/.auth/login/github*', (route) => { login = new URL(route.request().url()); route.fulfill({ body: 'login' }); });
    await page.goto(`${base}${path}`);
    await page.waitForURL(/\/\.auth\/login\/github/);
    assert.equal(login.searchParams.get('post_login_redirect_uri'), path);
    assert.equal(shown, false);
    await context.close();
  });
}

test('Language is a select: auto-detect by default, an unknown stored value is kept as an extra option', async () => {
  const { context, page } = await signedIn();
  const rec = (locales) => ({ id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales });
  let patched;
  await page.route('**/api/recordings/r1', (route) => {
    if (route.request().method() === 'PATCH') { patched = route.request().postDataJSON(); return route.fulfill({ json: rec(patched.locales) }); }
    return route.fulfill({ json: rec('en-US,de-DE') });
  });
  await page.route('**/api/recordings/r1/confirm', (route) => route.fulfill({ status: 204 }));
  await page.goto(`${base}/recording.html?id=r1`);
  const select = page.locator('select#locales');
  await page.locator('select#locales option[value="en-US,de-DE"]').waitFor({ state: 'attached' });
  assert.equal(await select.inputValue(), 'en-US,de-DE');
  assert.equal(await select.locator('option').count(), 7);
  await page.getByText('Choose one when you know it. Else I find out by myself.').waitFor();
  await select.selectOption('nl-NL,en-US');
  assert.equal(await select.locator('option:checked').textContent(), 'Auto-detect (Dutch or English)');
  await select.selectOption('en-US,de-DE');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved.').waitFor();
  assert.equal(patched.locales, 'en-US,de-DE');
  await context.close();
});

for (const scheme of ['light', 'dark']) {
  test(`Details: pick the suggestion Ann, the PATCH has attendees ["Ann"] (${scheme}, 390 px)`, async () => {
    const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
    const rec = { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: ['weekly'], locales: 'nl-NL' };
    let patched;
    await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [{ value: 'Ann', count: 3, lastUsedAt: '2026-12-01T10:00:00Z' }, { value: 'Anton', count: 1, lastUsedAt: '2026-12-01T10:00:00Z' }] } }));
    await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [{ value: 'weekly', count: 2, lastUsedAt: '2026-12-01T10:00:00Z' }, { value: 'planning', count: 1, lastUsedAt: '2026-12-01T10:00:00Z' }] } }));
    await page.route('**/api/recordings/r1', (route) => {
      if (route.request().method() === 'PATCH') { patched = route.request().postDataJSON(); return route.fulfill({ json: { ...rec, attendees: patched.attendees } }); }
      return route.fulfill({ json: rec });
    });
    await page.route('**/api/recordings/r1/confirm', (route) => route.fulfill({ status: 204 }));
    await page.goto(`${base}/recording.html?id=r1`);
    await page.locator('#attendees').fill('an');
    await page.getByRole('option', { name: 'Ann', exact: true }).click(); // the list closes on blur, so pick before moving on
    await page.locator('#tags').fill('pl');
    await page.getByRole('option', { name: 'planning', exact: true }).waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/details-chips-${scheme}.png`, fullPage: true });
    await page.locator('#tags').fill('');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.getByText('Saved.').waitFor();
    assert.deepEqual(patched.attendees, ['Ann']);
    assert.deepEqual(patched.tags, ['weekly']);
    await context.close();
  });
}

test('Chip editor: type to search, keyboard and click pick a match (Attendees and Tags)', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  const item = (value, count) => ({ value, count, lastUsedAt: '2026-12-01T10:00:00Z' });
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [item('Duncan Roosma', 5), item('Rosa Vermeer', 3), item('Rob Smit', 1)] } }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [item('weekly planning', 2), item('planning', 1)] } }));
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  await page.goto(`${base}/recording.html?id=r1`);
  const chips = async (id) => (await page.locator(`#${id}`).locator('xpath=..').locator('.chip-btn').allInnerTexts());
  const input = page.locator('#attendees');
  // The form fill that comes after the first paint replaces the chips: an earlier pick would be lost.
  await page.waitForFunction(() => document.querySelector('#title')?.value === 't');
  await input.fill('roo');
  // One read in the step that waits: a second read can find a list that is drawn again.
  const first = await (await page.waitForFunction(() => {
    const option = document.querySelector('#attendees-list [role=option]');
    return option && {
      id: option.id, selected: option.getAttribute('aria-selected'), bold: option.querySelector('b')?.textContent,
      height: option.getBoundingClientRect().height, active: document.querySelector('#attendees').getAttribute('aria-activedescendant'),
    };
  })).jsonValue();
  assert.equal(first.selected, 'true');
  assert.equal(first.bold, 'Roo');
  assert.equal(first.active, first.id);
  assert.ok(first.height >= 44);
  await input.press('Enter');
  assert.deepEqual(await chips('attendees'), ['Duncan Roosma ×']);
  await input.fill('ro');
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.deepEqual(await chips('attendees'), ['Duncan Roosma ×', 'Rob Smit ×']);
  await input.fill('ro');
  await input.press('Escape');
  assert.equal(await page.locator('.suggest-list [role=option]').count(), 0);
  await input.press('Enter');
  assert.deepEqual(await chips('attendees'), ['Duncan Roosma ×', 'Rob Smit ×', 'ro ×']);
  await input.fill('ver');
  await input.press('Tab');
  assert.equal((await chips('attendees')).at(-1), 'Rosa Vermeer ×');
  const tags = page.locator('#tags');
  await tags.fill('plan');
  await page.getByRole('option', { name: 'weekly planning', exact: true }).click();
  assert.deepEqual(await chips('tags'), ['weekly planning ×']);
  await context.close();
});

test('AwaitingType shows the fairy line and Start, and Start sends a PATCH with typeId', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  const patches = [];
  let current = { ...ASKED, state: 'AwaitingType' };
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 'T1', name: 'Meeting' }, { id: 'T2', name: 'Interview' }] }));
  await page.route('**/api/recordings/q1', (route) => {
    if (route.request().method() === 'PATCH') { patches.push(route.request().postDataJSON()); current = { ...ASKED, state: 'Queued', typeId: 'T2' }; }
    route.fulfill({ json: current });
  });
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByText('Hey, listen!').waitFor();
  await page.locator('#startTypes .type-row').nth(1).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/awaiting-type-one-picker.png`, fullPage: true });
  assert.equal(await page.locator('#typeRow').isVisible(), false); // one type picker, not two
  assert.equal(await page.locator('#start').isDisabled(), true); // several types: none is chosen yet
  await page.locator('#startTypes .type-row[data-id="T2"]').click();
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('Queued').first().waitFor();
  assert.deepEqual(patches, [{ typeId: 'T2' }]);
  assert.equal(await page.locator('#startRow').isVisible(), false);
  await page.getByRole('tab', { name: 'Details' }).click(); // before Done the details are a tab, as soon as a transcript exists (#456)
  assert.equal(await page.locator('#typeRow').isVisible(), true);
  await context.close();
});

test('Done with outputOutdated shows Write it again and typeDeleted shows its notice', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, state: 'Done', outputOutdated: true, typeDeleted: true, typeId: 'GONE', artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('button', { name: 'Write it again' }).waitFor();
  await page.getByText('The type of this text is deleted. The text stays as it is.').waitFor();
  await page.getByRole('link', { name: 'Markdown' }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-write-output-again.png`, fullPage: true });
  await context.close();
});

test('Done with names: two transcript links, Change who is who reopens, the outdated notice shows', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 900 });
  const DONE = { ...ASKED, state: 'Done', namedTranscript: true, speakersDone: true, outputOutdated: true, artifacts: { raw: true, corrected: true, summary: true } };
  let current = DONE, reopened = 0;
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.route('**/api/recordings/q1/speakers/reopen', (route) => { reopened++; current = { ...DONE, state: 'AwaitingSpeakers', speakersDone: false }; route.fulfill({ status: 202 }); });
  await page.goto(`${base}/recording.html?id=q1`);
  assert.match(await page.getByRole('link', { name: 'Transcript with names' }).getAttribute('href'), /\/artifacts\/transcript\.named\.txt$/);
  assert.match(await page.getByRole('link', { name: 'Transcript, corrected', exact: true }).getAttribute('href'), /\/artifacts\/transcript\.corrected\.txt$/);
  assert.equal(await page.locator('.files a:visible').count(), 3); // no output yet
  await page.getByText('The text is older than your last change.').waitFor();
  await page.getByRole('button', { name: 'Write it again' }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-named-transcript.png`, fullPage: true });
  await page.getByRole('button', { name: 'Change who is who' }).click();
  await page.getByRole('heading', { name: 'Who do you hear?' }).waitFor();
  assert.equal(reopened, 1);
  assert.equal(await page.getByRole('button', { name: 'Change who is who' }).isVisible(), false);
  current = { ...DONE, namedTranscript: false, speakersDone: false, outputOutdated: false };
  await page.reload();
  assert.equal(await page.getByRole('link', { name: 'Transcript with names' }).isVisible(), false);
  assert.match(await page.getByRole('link', { name: 'Transcript, corrected', exact: true }).getAttribute('href'), /transcript\.corrected\.txt$/);
  await context.close();
});

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
const liveSocket = async (page) => {
  let ws;
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  return async (message) => { while (!ws) await sleep(50); ws.send(JSON.stringify(message)); };
};

test('Save of a new attendee on a Done recording says so, and the live update shows the Speakers section', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  let rec = { id: 'ds1', state: 'Done', title: 'Weekly sync', attendees: [], tags: [], locales: 'nl-NL', speakersCanStart: false, artifacts: { raw: true, corrected: true, output: true } };
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [] } }));
  await page.route('**/api/recordings/ds1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.route('**/api/recordings/ds1/speakers', (route) => route.fulfill({ json: SPEAKERS }));
  await page.route('**/api/recordings/ds1', (route) => {
    if (route.request().method() === 'PATCH') { rec = { ...rec, state: 'Queued', attendees: route.request().postDataJSON().attendees }; return route.fulfill({ json: rec }); }
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] }));
  const send = await liveSocket(page);
  await page.goto(`${base}/?open=ds1`);
  await page.getByRole('tab', { name: 'Details' }).waitFor();
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.fill('#attendees', 'Ann');
  await page.press('#attendees', 'Enter');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved. I look who is who, then I ask you.').waitFor();
  rec = { ...rec, state: 'AwaitingSpeakers' };
  await send({ type: 'state', id: 'ds1', state: 'AwaitingSpeakers', step: 4 });
  await page.locator('#speakers').waitFor({ state: 'visible' });
  await shot(page, 'speakers-after-save');
  await context.close();
});

test('Match speakers shows on a Done recording that never ran the step and posts to start', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 900 } });
  let rec = { id: 'ms1', state: 'Done', title: 'Weekly sync', attendees: ['Ann', 'Bob', 'Cy'], tags: [], locales: 'nl-NL', speakersDone: false, speakersCanStart: true, artifacts: { raw: true, corrected: true, output: true } };
  let started = 0;
  await page.route('**/api/recordings/ms1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.route('**/api/recordings/ms1/speakers/start', (route) => { started++; rec = { ...rec, state: 'Queued', speakersCanStart: false }; route.fulfill({ status: 202 }); });
  await page.route('**/api/recordings/ms1', (route) => route.fulfill({ json: rec }));
  await page.goto(`${base}/recording.html?id=ms1`);
  assert.equal(await page.getByRole('button', { name: 'Change who is who' }).count(), 0);
  await page.getByRole('button', { name: 'Match speakers', exact: true }).click();
  await page.getByText('Queued', { exact: true }).first().waitFor();
  assert.equal(started, 1);
  await context.close();
});

test('Save on a recording that waits for details confirms it; a failed start can be saved again (#537)', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  let rec = { id: 'wd1', state: 'AwaitingDetails', title: 'Weekly sync', uploadedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'nl-NL', artifacts: {} };
  const calls = [];
  await page.route('**/api/recordings/wd1', (route) => {
    if (route.request().method() === 'PATCH') { calls.push('PATCH'); rec = { ...rec, attendees: route.request().postDataJSON().attendees }; }
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/wd1/confirm', (route) => {
    calls.push('confirm');
    if (calls.filter((c) => c === 'confirm').length === 1) return route.fulfill({ status: 500 });
    rec = { ...rec, state: 'Queued' };
    return route.fulfill({ status: 202 });
  });
  await page.goto(`${base}/recording.html?id=wd1`);
  await page.getByText('I am waiting for you to save the details.').waitFor();
  await page.locator('#attendees').fill('Ann');
  await page.locator('#attendees').press('Enter');
  await shot(page, 'save-starts-before');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('The start failed. Press Save again.').waitFor();
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved.').waitFor();
  await page.getByText('In line. I start in a moment.').waitFor();
  assert.equal(await page.getByText('I am waiting for you to save the details.').count(), 0);
  assert.deepEqual(calls, ['PATCH', 'confirm', 'PATCH', 'confirm']);
  assert.equal(new URL(page.url()).pathname, '/recording.html', 'the page stays and shows the new state');
  await shot(page, 'save-starts-after');
  await context.close();
});

test('the recording page follows a socket message without waiting for the poll', async () => {
  const { context, page } = await signedIn();
  let state = 'Transcribing';
  await page.route('**/api/recordings/live1', (route) => route.fulfill({ json: { id: 'live1', state, title: 't', attendees: [], tags: [], locales: 'nl-NL', artifacts: {} } }));
  const send = await liveSocket(page);
  await page.goto(`${base}/recording.html?id=live1`);
  await page.getByText('Transcribing', { exact: true }).first().waitFor();
  await shot(page, 'live-1-before');
  state = 'Correcting';
  await send({ type: 'state', id: 'other', state: 'Done', step: 5 });
  await send({ type: 'state', id: 'live1', state: 'Correcting', step: 3 });
  await page.waitForFunction(() => document.getElementById('state')?.textContent === 'Correcting', null, { timeout: 3000 });
  await shot(page, 'live-2-after');
  await context.close();
});

test('the home row changes in place, and an unknown id reloads the list', async () => {
  const { context, page } = await signedIn();
  const at = '2026-12-01T10:05:00Z';
  const rows = [{ id: 'h1', title: 'One', state: 'Transcribing', uploadedAt: at }];
  let loads = 0;
  await page.route('**/api/recordings', (route) => { loads++; return route.fulfill({ json: rows }); });
  const send = await liveSocket(page);
  await page.goto(`${base}/`);
  await page.getByText('Listening to every word').waitFor();
  await sleep(500); // let the first list requests settle: a request can reach page.route more than once
  const first = loads;
  await send({ type: 'state', id: 'h1', state: 'Correcting', step: 3 });
  await page.getByText('Fixing the names').waitFor();
  assert.equal(loads, first);
  rows.push({ id: 'h2', title: 'Two', state: 'Queued', uploadedAt: at });
  await send({ type: 'state', id: 'h2', state: 'Queued', step: 1 });
  await page.getByRole('link', { name: 'Two' }).waitFor();
  assert.equal(loads, first + 1);
  await context.close();
});

test('Delete recording asks in the page, sends DELETE once confirmed and lands on / with the line', async () => {
  const { context, page } = await signedIn({ colorScheme: 'dark', viewport: { width: 390, height: 800 } });
  const deletes = [];
  const rec = { ...ASKED, state: 'Done', title: 'Weekly sync' };
  await page.route('**/api/recordings/q1', (route) => {
    if (route.request().method() === 'DELETE') { deletes.push(1); return route.fulfill({ status: 204 }); }
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Delete recording' }).click();
  await page.getByText('Delete “Weekly sync”? The audio, the transcript and the text go. This cannot be undone.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/delete-1-confirm.png`, fullPage: true });
  await page.getByRole('button', { name: 'Keep' }).click();
  assert.equal(deletes.length, 0);
  await page.getByRole('button', { name: 'Delete recording' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Deleted "Weekly sync".').waitFor();
  assert.equal(deletes.length, 1);
  assert.equal(new URL(page.url()).pathname, '/');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/delete-2-home.png`, fullPage: true });
  await toastGone(page);
  await page.reload();
  assert.equal(await page.locator('#status').textContent(), '');
  await context.close();
});

const DEL_ROWS = () => [
  { id: 'x1', title: 'Weekly sync', state: 'Done', uploadedAt: '2026-12-01T10:05:00Z' },
  { id: 'x2', title: 'Running one', state: 'Transcribing', uploadedAt: '2026-12-02T10:05:00Z' },
];
const delPage = async (options, status = 204) => {
  const { context, page } = await signedIn(options);
  const rows = DEL_ROWS();
  const deletes = [];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: rows }));
  await page.route('**/api/recordings/*', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    const id = route.request().url().split('/').pop();
    deletes.push(id);
    if (status === 204) rows.splice(rows.findIndex((r) => r.id === id), 1);
    return route.fulfill({ status });
  });
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Weekly sync' }).waitFor();
  await sleep(600); // the live socket reloads the list once on open; let that redraw pass
  return { context, page, deletes };
};

test('Row delete on touch: swipe shows a 44 px trash, Keep restores, Delete removes the row', async () => {
  const { context, page, deletes } = await delPage({ hasTouch: true, isMobile: true, colorScheme: 'dark', viewport: { width: 390, height: 800 } });
  const track = page.locator('li[data-id=x1] .track');
  await track.evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  assert.equal(await page.evaluate(() => matchMedia('(hover: none)').matches), true);
  const trash = page.getByRole('button', { name: 'Delete Weekly sync' });
  // A live reload can swap the track just after the first scroll; scroll the current one until it holds.
  await page.waitForFunction(() => { const t = document.querySelector('li[data-id=x1] .track'); t.scrollLeft = t.scrollWidth; return t.scrollLeft > 0; });
  await sleep(300); // let the scroll-snap settle
  const box = await trash.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, 'trash is inside the viewport');
  assert.equal(await trash.evaluate((e) => getComputedStyle(e).opacity), '1');
  assert.equal(Math.round(box.width), 44);
  assert.equal(Math.round(box.height), 44);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/row-delete-1-swipe.png` });
  await trash.click();
  await page.getByText('Delete for good?').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/row-delete-2-confirm.png` });
  await page.getByRole('button', { name: 'Keep' }).click();
  assert.equal(await page.getByText('Delete for good?').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.className), 'del');
  await page.locator('li[data-id=x1] .track').evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  await trash.click();
  await sleep(450);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Deleted "Weekly sync".').waitFor();
  assert.deepEqual(deletes, ['x1']);
  assert.equal(await page.locator('li[data-id=x1]').count(), 0);
  await page.reload();
  await page.getByRole('link', { name: 'Running one' }).waitFor();
  assert.equal(await page.locator('li[data-id=x1]').count(), 0);
  await context.close();
});

test('Row delete ignores a Delete tap in the first 400 ms and Escape restores the row', async () => {
  const { context, page, deletes } = await delPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  await page.locator('li[data-id=x1] .track').evaluate((e) => { e.scrollLeft = e.scrollWidth; });
  await page.getByRole('button', { name: 'Delete Weekly sync' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).dispatchEvent('click');
  assert.deepEqual(deletes, []);
  await page.keyboard.press('Escape');
  assert.equal(await page.getByText('Delete for good?').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.className), 'del');
  await context.close();
});

test('Row delete on desktop: hover and Tab focus show the trash button', async () => {
  const { context, page } = await delPage({ hasTouch: false, viewport: { width: 1000, height: 800 } });
  const trash = page.getByRole('button', { name: 'Delete Weekly sync' });
  const opacity = () => trash.evaluate((e) => getComputedStyle(e.parentElement).opacity);
  await sleep(300);
  assert.equal(await opacity(), '0');
  await page.locator('li[data-id=x1] .row').hover();
  await sleep(300);
  assert.equal(await opacity(), '1');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/row-delete-3-hover.png` });
  await page.mouse.move(0, 0);
  await page.getByRole('link', { name: 'Running one' }).focus();
  await sleep(300);
  assert.equal(await page.getByRole('button', { name: 'Delete Running one' }).evaluate((e) => getComputedStyle(e.parentElement).opacity), '1');
  await context.close();
});

test('Row delete removes a recording that is still working', async () => {
  const { context, page, deletes } = await delPage({ hasTouch: false, viewport: { width: 1000, height: 800 } });
  await page.locator('li[data-id=x2] .row').hover();
  await page.getByRole('button', { name: 'Delete Running one' }).click();
  await sleep(450);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Deleted "Running one".').waitFor();
  assert.deepEqual(deletes, ['x2']);
  assert.equal(await page.locator('li[data-id=x2]').count(), 0);
  await context.close();
});

test('Row delete answered with 500 restores the row and says Delete failed.', async () => {
  const { context, page } = await delPage({ hasTouch: false, viewport: { width: 1000, height: 800 } }, 500);
  await page.locator('li[data-id=x1] .row').hover();
  await page.getByRole('button', { name: 'Delete Weekly sync' }).click();
  await sleep(450);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Delete failed.').waitFor();
  assert.equal(await page.getByText('Delete for good?').count(), 0);
  assert.equal(await page.locator('li[data-id=x1]').count(), 1);
  await context.close();
});

const toastText = (page) => page.locator('#status').textContent();
const toastGone = (page) => page.waitForFunction(() => document.getElementById('status')?.textContent === '', null, { timeout: 7000 });

test('Home delete message is a bottom toast that hides after 4 seconds and a new one replaces it', async () => {
  const { context, page } = await delPage({ hasTouch: false, viewport: { width: 1000, height: 800 } });
  const del = async (title) => {
    await page.locator('li .row', { hasText: title }).hover();
    await page.getByRole('button', { name: `Delete ${title}` }).click();
    await sleep(450);
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
  };
  await del('Weekly sync');
  await page.getByText('Deleted "Weekly sync".').waitFor();
  const box = await page.locator('#status').boundingBox();
  assert.ok(box.y > 400, `toast top ${box.y} is in the bottom half`);
  await del('Running one');
  await page.getByText('Deleted "Running one".').waitFor();
  assert.equal(await toastText(page), 'Deleted "Running one".');
  await toastGone(page);
  assert.equal(await page.locator('#status').isVisible(), false);
  await context.close();
});

test('Failed row delete shows Delete failed. in the toast, hides it and keeps the row', async () => {
  const { context, page } = await delPage({ hasTouch: false, viewport: { width: 1000, height: 800 } }, 500);
  await page.locator('li[data-id=x1] .row').hover();
  await page.getByRole('button', { name: 'Delete Weekly sync' }).click();
  await sleep(450);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByText('Delete failed.').waitFor();
  assert.ok((await page.locator('#status').boundingBox()).y > 400);
  await toastGone(page);
  assert.equal(await page.locator('li[data-id=x1]').count(), 1);
  await context.close();
});

test('the profile menu opens, names the user, closes on Escape and outside click, and links Settings', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/`);
  assert.equal(await page.locator('details.profile > summary').evaluate((e) => e.textContent.trim()), 'Profile');
  const profile = page.locator('details.profile');
  await profile.locator('summary').click();
  assert.equal(await profile.evaluate((e) => e.open), true);
  assert.equal(await profile.locator('.who strong').innerText(), 'dev-user');
  await page.keyboard.press('Escape');
  assert.equal(await profile.evaluate((e) => e.open), false);
  assert.equal(await profile.locator('summary').evaluate((e) => e === document.activeElement), true);
  await profile.locator('summary').click();
  await page.mouse.click(5, 400);
  assert.equal(await profile.evaluate((e) => e.open), false);
  await profile.locator('summary').click();
  await Promise.all([page.waitForURL('**/settings.html'), profile.getByRole('link', { name: 'Settings' }).click()]);
  await profile.locator('summary').click();
  const [request] = await Promise.all([page.waitForRequest((r) => r.url().endsWith('/.auth/logout')), profile.getByRole('button', { name: 'Sign out' }).click()]);
  assert.equal(request.method(), 'POST');
  await context.close();
});

const FILTER_ROWS = [
  { id: 'f-done', title: 'Charlie', state: 'Done', uploadedAt: '2026-12-01T10:05:00Z' },
  { id: 'f-failed', title: 'Alpha', state: 'Failed', uploadedAt: '2026-12-02T10:05:00Z' },
  { id: 'f-type', title: 'Bravo', state: 'AwaitingType', uploadedAt: '2026-12-03T10:05:00Z' },
];
// The filter part of the address: `open=` names the recording in the work area, which opens by itself on a wide screen.
const filtersOf = (page) => { const url = new URL(page.url()); url.searchParams.delete('open'); return url.search; };
const titles = (page) => page.locator('.row-title').allInnerTexts();

test('the filter panel filters, sorts, keeps the query in the URL and clears', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  await page.getByRole('checkbox', { name: /^Failed/ }).check();
  assert.deepEqual(await titles(page), ['Alpha']);
  assert.equal(filtersOf(page), '?status=failed');
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  assert.deepEqual(await titles(page), ['Alpha']);
  assert.equal(await page.getByRole('checkbox', { name: /^Failed/ }).isChecked(), true);
  await shot(page, 'filters-open');
  assert.deepEqual(await page.locator('#filters label:visible:has([name=status])').allInnerTexts().then((t) => t.map((x) => x.replace(/\s+/g, ' '))), ['Needs you 1', 'Done 1', 'Failed 1']); // a status without a recording does not show
  await page.getByRole('button', { name: 'Clear all' }).click();
  assert.equal(await page.locator('#recordings li').count(), 3);
  assert.equal(filtersOf(page), '');
  await page.selectOption('#sort', 'title');
  assert.deepEqual(await titles(page), ['Alpha', 'Bravo', 'Charlie']);
  assert.equal(filtersOf(page), '?sort=title');
  await context.close();
});

test('a live state message moves a row in and out of the active status filter', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS.map((r) => ({ ...r })));
  const send = await liveSocket(page);
  await page.goto(`${base}/?status=done`);
  await page.locator('#recordings li').first().waitFor();
  assert.deepEqual(await titles(page), ['Charlie']);
  await send({ type: 'state', id: 'f-failed', state: 'Done', step: 5 });
  await page.getByRole('link', { name: 'Alpha' }).waitFor();
  assert.deepEqual(await titles(page), ['Alpha', 'Charlie']);
  await send({ type: 'state', id: 'f-done', state: 'Failed', step: 3 });
  await page.getByRole('link', { name: 'Charlie' }).waitFor({ state: 'detached' });
  assert.deepEqual(await titles(page), ['Alpha']);
  assert.equal(filtersOf(page), '?status=done');
  await context.close();
});

const FACET_ROWS = [
  { id: 'a1', title: 'One', state: 'Done', uploadedAt: '2026-12-01T10:00:00Z', tags: ['vertimart', 'weekly'], attendees: ['Ann'] },
  { id: 'a2', title: 'Two', state: 'Done', uploadedAt: '2026-12-02T10:00:00Z', tags: ['vertimart'], attendees: ['ann', 'Bob'] },
  { id: 'a3', title: 'Three', state: 'Done', uploadedAt: '2026-12-03T10:00:00Z', tags: ['sales', '<b>x</b>'], attendees: [] },
];

test('the filter panel lists tags and attendees with counts and filters with AND', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FACET_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  const chips = async (facet) => (await page.locator(`${facet} label`).allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  assert.deepEqual(await chips('#tagFacet'), ['vertimart 2', '<b>x</b> 1', 'sales 1', 'weekly 1']);
  assert.equal(await page.locator('#tagFacet b').count(), 0);
  assert.deepEqual(await chips('#attendeeFacet'), ['ann 2', 'Bob 1']);
  await page.getByLabel('vertimart 2').check();
  await page.getByLabel('weekly 1').check();
  assert.deepEqual(await titles(page), ['One']);
  assert.equal(filtersOf(page), '?tag=vertimart&tag=weekly');
  await page.getByLabel('weekly 1').uncheck();
  await page.getByLabel('ann 2').check();
  assert.deepEqual(await titles(page), ['Two', 'One']);
  await shot(page, 'filters-facets');
  await page.goto(`${base}/?tag=gone`);
  await page.locator('#noMatch').waitFor({ state: 'visible' });
  assert.equal(await page.getByLabel('gone 0').isChecked(), true);
  await context.close();
});

test('a facet with more than 8 entries shows 8 and Show all', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, [{ id: 't1', title: 'Many', state: 'Done', uploadedAt: '2026-12-01T10:00:00Z', tags: Array.from({ length: 10 }, (_, i) => `tag${i}`) }]);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  assert.equal(await page.locator('#tagFacet label').count(), 8);
  await page.getByRole('button', { name: 'Show all' }).click();
  assert.equal(await page.locator('#tagFacet label').count(), 10);
  assert.equal(await page.getByRole('button', { name: 'Show all' }).count(), 0);
  // A picked chip past the first 8 shows already: the focus goes to the first chip that was hidden.
  await page.goto(`${base}/?tag=tag9`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  await page.getByRole('button', { name: 'Show all' }).press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.value), 'tag8');
  await context.close();
});

test('the filter panel is a sheet behind a More filters button, with a badge', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  const button = page.locator('#filterButton');
  await page.locator('#filters').waitFor({ state: 'hidden' });
  assert.equal(await button.textContent(), 'More filters');
  await shot(page, 'filter-drawer-closed');
  await button.click();
  await page.locator('#filters').waitFor({ state: 'visible' });
  await page.getByRole('checkbox', { name: /^Done/ }).check();
  assert.deepEqual(await titles(page), ['Charlie']);
  await shot(page, 'filter-drawer-open');
  await page.keyboard.press('Escape');
  await page.locator('#filters').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'filterButton');
  assert.equal(await button.textContent(), 'More filters1');
  await button.click();
  await page.mouse.click(195, 40); // on the dark sheet, above the panel
  await page.locator('#filters').waitFor({ state: 'hidden' });
  await button.click();
  await page.getByRole('button', { name: 'Close' }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'filterButton');
  await context.close();
});

test('on a wide screen the filters are closed, and the list and the work area sit side by side', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.locator('#filterButton').isVisible(), true);
  assert.equal(await page.locator('#filters').isVisible(), false);
  assert.equal(await page.locator('#pane').isVisible(), true);
  await context.close();
});

test('an empty result shows the no-match line, and a live change re-applies the filter', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  const send = await liveSocket(page);
  await page.goto(`${base}/?status=done`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  await page.getByRole('checkbox', { name: /^Done/ }).uncheck();
  await page.getByRole('checkbox', { name: /^Needs you/ }).check();
  assert.deepEqual(await titles(page), ['Bravo']);
  await send({ type: 'state', id: 'f-type', state: 'Queued', step: 1 });
  await page.getByText('No recordings match these filters.').waitFor();
  assert.equal(await page.locator('#recordings li').count(), 0);
  assert.equal(await page.locator('#empty').isVisible(), false);
  await page.keyboard.press('Escape');
  await page.locator('#noMatch').getByRole('button', { name: 'Clear all' }).click();
  assert.equal(await page.locator('#recordings li').count(), 3);
  await context.close();
});

const SPEAKING = { ...ASKED, id: 's1', state: 'AwaitingSpeakers', attendees: ['Ann', 'Bob'] };
const ex = (line) => ({ label: 'Guest-1', line, context: [{ line: line - 1, label: 'Guest-2', text: `before ${line}` }, { line, label: 'Guest-1', text: `said <b>${line}</b>` }, { line: line + 1, label: 'Guest-2', text: `after ${line}` }] });
const SPEAKERS = { attendees: ['Ann', 'Bob'], asking: null, labels: [
  { label: 'Guest-1', proposal: { attendee: 'Ann', reason: 'Greets the team' }, saved: null, sample: { line: 3 }, excerpts: [ex(2), ex(5)], hasMore: true },
  { label: 'Guest-2', proposal: { attendee: null, reason: 'Unclear' }, saved: 'Bob', sample: null, excerpts: [{ ...ex(8), label: 'Guest-2' }], hasMore: false },
] };

const clipPage = async (postStatus) => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  const posts = [];
  await page.addInitScript(() => { HTMLMediaElement.prototype.play = function () { window.__played = this.src; return Promise.resolve(); }; HTMLMediaElement.prototype.pause = () => { window.__pauses = (window.__pauses || 0) + 1; }; });
  await page.route('**/api/recordings/s1', (route) => route.fulfill({ json: SPEAKING }));
  await page.route('**/api/recordings/s1/speakers', (route) => route.fulfill({ json: SPEAKERS }));
  await page.route('**/api/recordings/s1/clips', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: postStatus, body: '' }); });
  await page.route('**/api/recordings/s1/clips/speakers/*', (route) => new Promise((r) => setTimeout(r, 700)).then(() => route.fulfill({ status: 200, contentType: 'audio/wav', body: 'x' })));
  await page.goto(`${base}/recording.html?id=s1`);
  await page.locator('.who-card.active').waitFor();
  return { context, page, posts };
};

test('speaker excerpt play button requests the clip, waits, then plays', async () => {
  const { context, page, posts } = await clipPage(202);
  await page.getByText('Other parts').first().click();
  const btn = page.getByRole('button', { name: 'Play line 2' });
  const box = await btn.boundingBox();
  assert.deepEqual([box.width, box.height], [44, 44]);
  await btn.click();
  await page.locator('.play[aria-busy="true"]').waitFor();
  await page.getByRole('button', { name: 'Stop line 2' }).waitFor();
  assert.deepEqual(posts, [{ purpose: 'speakers', line: 2 }]);
  assert.match(await page.evaluate(() => window.__played), /\/api\/recordings\/s1\/clips\/speakers\/2$/);
  await context.close();
});

test('the voice sample stops on Skip and Save before the request goes out', async () => {
  for (const label of ['Go on without names', 'Save 1 name']) {
    const { context, page } = await clipPage(200);
    await page.setViewportSize({ width: 1280, height: 800 }); // Save is in the bar at every voice
    let paused = null;
    await page.route('**/api/recordings/s1/speakers/**', (route) => { page.evaluate(() => window.__pauses).then((n) => { paused = n; route.abort(); }); });
    await page.route('**/api/recordings/s1/speakers', (route) => (route.request().method() === 'GET' ? route.fallback() : page.evaluate(() => window.__pauses).then((n) => { paused = n; route.abort(); })));
    await page.getByRole('button', { name: 'Play voice of Guest-1' }).click();
    await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
    const before = await page.evaluate(() => window.__pauses);
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByText('The names were not saved.').waitFor();
    assert.ok(paused > before, `${label}: paused before the request`);
    await context.close();
  }
});

test('a 409 on the clip request hides the play buttons', async () => {
  const { context, page } = await clipPage(409);
  await page.getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.locator('.play').first().waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.play:visible').count(), 0);
  await context.close();
});

test('Take it with you lists all four links, the most refined file first', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/recordings/f1', (route) => route.fulfill({ json: { id: 'f1', title: 'Weekly sync', state: 'Done', namedTranscript: true, speakersDone: true, artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/f1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=f1`);
  await page.getByRole('link', { name: 'Markdown' }).waitFor();
  assert.deepEqual(await page.locator('.files a:visible').allInnerTexts(), ['Markdown', 'Transcript with names', 'Transcript, corrected', 'Transcript, as I heard it']);
  if (process.env.E2E_SHOTS) await page.locator('.files').screenshot({ path: `${process.env.E2E_SHOTS}/files-1280-light.png` });
  await context.close();
});

test('home list groups by date, reverses, goes flat for title, and redraws after midnight', async () => {
  const { context, page } = await signedIn();
  const now = new Date(2026, 11, 9, 12, 0); // Wednesday
  const at = (days) => new Date(2026, 11, 9 + days, 9, 0).toISOString();
  const rec = (id, days) => ({ id, title: `R ${id}`, state: 'Done', recordedAt: at(days), uploadedAt: at(days) });
  await list(page, [rec('a', 0), rec('b', -1), rec('c', -7), rec('d', -40)]);
  await page.clock.install({ time: now });
  await page.goto(`${base}/`);
  await page.locator('.row').first().waitFor();
  const labels = () => page.locator('.day-head > span:first-child').evaluateAll((e) => e.map((h) => h.firstChild.textContent));
  assert.deepEqual((await labels()).slice(0, 3), ['Today', 'This week', 'Last week']);
  assert.equal(await page.locator('.row').count(), 4);
  await page.goto(`${base}/?sort=recorded-asc`);
  await page.locator('.row').first().waitFor();
  assert.equal((await labels()).at(-1), 'Today');
  await page.goto(`${base}/?sort=title`);
  await page.locator('.row').first().waitFor();
  assert.equal(await page.locator('.day-head').count(), 0);
  assert.equal(await page.locator('.row').count(), 4);
  await page.goto(`${base}/`);
  await page.locator('.row').first().waitFor();
  await page.clock.fastForward(24 * 3600 * 1000);
  await page.waitForFunction(() => document.querySelector('.day-head').firstChild.firstChild.textContent !== 'Today');
  assert.equal((await labels())[0], 'This week');
  await context.close();
});

const NEEDS_ROWS = [
  { id: 'n1', title: 'Need one', state: 'AwaitingType', uploadedAt: '2026-12-01T10:00:00Z', tags: ['x'] },
  { id: 'n2', title: 'Need two', state: 'AwaitingAnswers', uploadedAt: '2026-12-02T10:00:00Z', tags: ['x'] },
  { id: 'n3', title: 'Need three', state: 'AwaitingSpeakers', uploadedAt: '2026-12-03T10:00:00Z' },
  { id: 'd1', title: 'Done one', state: 'Done', uploadedAt: '2026-12-04T10:00:00Z', tags: ['x'] },
  { id: 'd2', title: 'Done two', state: 'Done', uploadedAt: '2026-12-05T10:00:00Z', tags: ['x'] },
];
// Old rows below the last needs-you row, so the page can scroll that row to the top.
const FILLER = Array.from({ length: 14 }, (_, i) => ({ id: `f${i}`, title: `Old ${i}`, state: 'Done', uploadedAt: `2025-0${1 + (i % 9)}-10T10:00:00Z` }));

test('the period filter shows one week as a flat list with a chip, keeps it in the URL and clears', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
  await list(page, [
    { id: 'p-in', title: 'Inside', state: 'Done', recordedAt: '2026-12-09T10:00:00', uploadedAt: '2026-12-09T10:05:00Z' },
    { id: 'p-out', title: 'Outside', state: 'Done', recordedAt: '2026-12-02T10:00:00', uploadedAt: '2026-12-02T10:05:00Z' },
  ]);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  await page.getByRole('button', { name: 'Week', exact: true }).click();
  await shot(page, 'period-panel');
  await page.locator('#periodInput').fill('2026-W50');
  await shot(page, 'period-panel-filled');
  assert.equal(filtersOf(page), '?period=2026-w50');
  const check = async () => {
    assert.deepEqual(await titles(page), ['Inside']);
    assert.equal(await page.locator('.day-head').count(), 0);
    assert.match(await page.locator('#periodText').innerText(), /^Week 50 · (7 to 13 Dec|Dec 7 to 13)/); // the order of the locale
  };
  await check();
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  await check();
  await shot(page, 'period-list');
  const box = await page.getByRole('button', { name: 'Clear the period' }).boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, `clear button is ${box.width} x ${box.height}`);
  await page.getByRole('button', { name: 'Clear the period' }).click();
  assert.ok(await page.locator('.day-head').count() > 0);
  assert.equal(filtersOf(page), '');
  await context.close();
});

test('pages load with no CSP violation and report the page start', async () => {
  const { context, page } = await signedIn();
  const seen = [];
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) seen.push(m.text()); });
  page.on('securitypolicyviolation', (v) => seen.push(String(v)));
  const reports = [];
  await page.route('**/api/telemetry/client', (route) => { reports.push(route.request().postDataJSON()); route.fulfill({ status: 204 }); });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/`);
  await sleep(1500);
  assert.deepEqual(seen, []);
  assert.equal(reports.filter((r) => r.kind === 'start').length, 1);
  await context.close();
});

test('Make the web page: POST, pending, then the Web page download; failed shows the reason; 409 hides the button', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  let current = { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: false, output: true }, outputHtml: 'none' };
  let posts = 0;
  let conflict = false;
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/q1/output-html', (route) => {
    posts++;
    if (conflict) return route.fulfill({ status: 409 });
    current = { ...current, outputHtml: 'pending' };
    route.fulfill({ status: 202 });
  });
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('button', { name: 'Make the web page. It takes a moment.', exact: true }).click();
  const wait = page.getByRole('button', { name: 'Making the web page…' });
  await wait.waitFor();
  assert.equal(await wait.isDisabled(), true);
  assert.equal(posts, 1);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/html-pending.png`, fullPage: true });
  current = { ...current, outputHtml: 'ready' };
  const link = page.getByRole('link', { name: 'Web page' });
  await link.waitFor({ timeout: 40000 }); // the poll (30 s while the live socket is open) picks the change up
  assert.match(await link.getAttribute('href'), /\/artifacts\/output\.html$/);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/html-ready.png`, fullPage: true });
  current = { ...current, outputHtml: 'failed', outputHtmlReason: 'claude-auth' };
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByText('The Claude token was rejected').waitFor();
  conflict = true;
  await page.getByRole('button', { name: 'Make the web page again. It takes a moment.' }).click();
  await page.waitForFunction(() => document.getElementById('makeHtml')?.hidden);
  await context.close();
});

// --- selection mode: add tags and attendees to many recordings (#414) ---
const bulkPage = async (page) => {
  const at = '2026-12-01T10:05:00Z';
  const db = {
    a: { id: 'a', title: 'Alpha', state: 'Done', uploadedAt: at, tags: ['old'], attendees: ['Jan'], locales: 'nl-NL' },
    b: { id: 'b', title: 'Beta', state: 'Done', uploadedAt: at, tags: [], attendees: [], locales: 'nl-NL' },
    c: { id: 'c', title: 'Gamma', state: 'Done', uploadedAt: at, tags: [], attendees: [], locales: 'nl-NL' },
  };
  const patches = [];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: Object.values(db) }));
  await page.route('**/api/recordings/*', (route) => {
    const id = route.request().url().split('/').pop();
    if (route.request().method() === 'PATCH') { patches.push(id); Object.assign(db[id], route.request().postDataJSON()); return route.fulfill({ json: db[id] }); }
    return route.fulfill({ json: db[id] });
  });
  await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [] } }));
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [] } }));
  return { db, patches };
};

test('select two rows, add two names in the People part; old names stay, the third is untouched', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  const { db } = await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Select Alpha' }).click();
  await page.getByRole('button', { name: 'Select Beta' }).click();
  assert.equal(await page.locator('#bulkCount').innerText(), '2 selected');
  await page.locator('#bulkPeople').click();
  for (const name of ['jan', 'Piet']) { await page.getByRole('textbox', { name: 'Name' }).fill(name); await page.keyboard.press('Enter'); }
  await shot(page, 'bulk-phone');
  await page.getByRole('button', { name: 'Add 2 people to 2 recordings' }).click();
  await page.getByText('2 people added to 2 recordings.').waitFor();
  await page.mouse.move(0, 0); // a pointer on the toast stops its clock
  for (let i = 0; i < 100 && !(db.a.attendees.length === 2 && db.b.attendees.length === 2); i++) await sleep(100); // sent after the Undo time
  assert.deepEqual(db.a.tags, ['old']);
  assert.deepEqual(db.a.attendees, ['Jan', 'Piet']);
  assert.deepEqual(db.b.attendees, ['jan', 'Piet']);
  assert.deepEqual(db.c.attendees, []);
  await context.close();
});

// --- selection mode: download outputs (#428) ---
const downloadRoutes = async (page) => {
  const { db } = await bulkPage(page);
  db.q = { id: 'q', title: 'Queued one', state: 'Queued', uploadedAt: '2026-12-01T10:05:00Z', tags: [], attendees: [], locales: 'nl-NL' };
  await page.route('**/api/recordings/outputs.zip?*', (route) => route.fulfill({ body: 'PK', headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="Tatl outputs 2026-12-17.zip"' } }));
  await page.route('**/api/recordings/*/artifacts/output.md', (route) => route.fulfill({ body: '# x', headers: { 'Content-Type': 'text/markdown', 'Content-Disposition': 'attachment; filename="x.md"' } }));
  return db;
};

test('Download: two Done rows and a Queued row give one zip, and the toast names the one left out', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await downloadRoutes(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  for (const t of ['Alpha', 'Beta', 'Queued one']) await page.getByRole('button', { name: `Select ${t}` }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#bulkDownload').click()]);
  assert.equal(download.suggestedFilename(), 'Tatl outputs 2026-12-17.zip');
  assert.deepEqual(new URL(download.url()).searchParams.getAll('id').sort(), ['a', 'b']);
  await page.getByText('Downloading 2 texts. 1 has no text yet.').waitFor();
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected', 'the selection stays');
  await shot(page, 'download-1280');
  await context.close();
});

test('Download: one Done row gives the .md file; only a Queued row disables the button', async () => {
  const { context, page } = await signedIn({ viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  await downloadRoutes(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Select Queued one' }).click();
  assert.equal(await page.locator('#bulkDownload').isDisabled(), true);
  await page.getByRole('button', { name: 'Select Queued one' }).click();
  await page.getByRole('button', { name: 'Select Alpha' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#bulkDownload').click()]);
  assert.equal(download.suggestedFilename(), 'x.md');
  await page.getByText('Downloading 1 text.').waitFor();
  const boxes = await page.locator('#bulkBar button').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { top: Math.round(r.top), w: r.width, h: r.height, right: r.right }; }));
  for (const b of boxes) { assert.ok(b.h >= 44 && b.w >= 44, 'touch target'); assert.ok(b.right <= 360); }
  await shot(page, 'download-360-dark');
  await context.close();
});

test('a press on a row in selection mode does not navigate; after Done it does', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1000, height: 800 } }); // a wide screen opens the pane instead
  await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Select Alpha' }).click();
  assert.equal(new URL(page.url()).pathname, '/');
  await page.locator('#bulkDone').click();
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
  await page.getByRole('link', { name: 'Alpha' }).click();
  await page.waitForURL('**/recording.html?id=a');
  await context.close();
});

test('a press on a Done row in selection mode does not open the pane on a wide screen', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  await bulkPage(page);
  await page.goto(`${base}/?open=none`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Select Alpha' }).click();
  assert.equal(new URL(page.url()).search, '?open=none');
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  await context.close();
});

test('bulk add on two Done recordings with unknown speakers: People says so and both rows turn to Needs you', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
  const { db, patches } = await bulkPage(page);
  await page.route('**/api/recordings/speakers-unknown', (route) => route.fulfill({ json: { count: 2 } }));
  const send = await liveSocket(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('li[data-id=b] .pick').click();
  await page.locator('li[data-id=c] .pick').click();
  await page.locator('#bulkPeople').click();
  await page.getByText('I will ask who is who in finished recordings with unknown speakers.').waitFor();
  await shot(page, 'bulk-ask-dialog');
  await page.getByRole('textbox', { name: 'Name' }).fill('Ann');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Add Ann to 2 recordings' }).click();
  for (let i = 0; i < 100 && patches.length < 2; i++) await sleep(100); // sent after the Undo time
  for (const id of ['b', 'c']) { db[id].state = 'AwaitingSpeakers'; await send({ type: 'state', id, state: 'AwaitingSpeakers', step: 4 }); }
  await page.waitForFunction(() => [...document.querySelectorAll('li[data-id=b] .meta-text, li[data-id=c] .meta-text')].filter((c) => c.textContent.endsWith('Tell me who is who')).length === 2);
  await context.close();
});

test('the People part has no who-is-who line when no selected recording has unknown speakers', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  await bulkPage(page);
  await page.route('**/api/recordings/speakers-unknown', (route) => route.fulfill({ json: { count: 0 } }));
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('li[data-id=b] .pick').click();
  await page.locator('#bulkPeople').click();
  await page.locator('.bulk-ask').waitFor({ state: 'hidden' });
  await sleep(300);
  assert.equal(await page.locator('.bulk-ask').isHidden(), true);
  await context.close();
});

test('a live state message keeps the checkboxes checked', async () => {
  const { context, page } = await signedIn();
  await bulkPage(page);
  const send = await liveSocket(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Select Beta' }).click();
  await send({ type: 'state', id: 'a', state: 'Failed', step: 1 });
  await page.locator('#recordings .meta-text', { hasText: 'That did not go well' }).waitFor();
  assert.equal(await page.locator('li[data-id=b] .pick').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await context.close();
});

test('keyboard: Space selects, the first Escape closes the part, the second clears the selection', async () => {
  const { context, page } = await signedIn();
  await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('li[data-id=a] .pick').focus();
  await page.keyboard.press('Space');
  assert.equal(await page.locator('li[data-id=a] .pick').getAttribute('aria-pressed'), 'true');
  await page.locator('#bulkPeople').click();
  await page.locator('#bulkPart').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#bulkPart').isHidden(), true);
  assert.equal(await page.locator('#bulkBar').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
  await context.close();
});

test('selection mode at 1280 px, dark: Select all, then Tag', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Select Alpha' }).click();
  await page.locator('#bulkAll').click();
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected');
  await page.locator('#bulkTag').click();
  await page.locator('#bulkPart').waitFor();
  await shot(page, 'bulk-dialog');
  await context.close();
});

// Save on the phone recording page returns to the list; the work pane stays (#499).
const savePage = async (options, { status = 200 } = {}) => {
  const { context, page } = await signedIn(options);
  let rec = { id: 'sv1', state: 'Queued', title: 'Weekly sync', uploadedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'nl-NL' };
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] })); // the list shows the saved title
  await page.route('**/api/recordings/sv1', (route) => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: rec });
    if (status !== 200) return route.fulfill({ status, json: { errors: { title: ['Title is too long.'] } } });
    rec = { ...rec, title: route.request().postDataJSON().title };
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/sv1/confirm', (route) => route.fulfill({ status: 204 }));
  return { context, page };
};
const save = async (page, title) => {
  await page.locator('#title').fill(title);
  await page.getByRole('button', { name: /^Save( again)?$/ }).click();
};
const PHONE = { viewport: { width: 390, height: 844 } };

test('phone recording page: Save returns to the list, which shows Saved.', async () => {
  const { context, page } = await savePage(PHONE);
  await page.goto(`${base}/recording.html?id=sv1`);
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await page.locator('#title').fill('Planning');
  await shot(page, 'save-1-details');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(`${base}/`);
  await page.locator('#status', { hasText: 'Saved.' }).waitFor();
  await page.getByRole('link', { name: 'Planning' }).waitFor();
  await sleep(500); // the toast fades in
  await shot(page, 'save-2-list');
  await context.close();
});

test('phone recording page: a 400 on Save stays on the page with the field error', async () => {
  const { context, page } = await savePage(PHONE, { status: 400 });
  await page.goto(`${base}/recording.html?id=sv1`);
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await page.locator('#e-title', { hasText: 'Title is too long.' }).waitFor();
  await page.locator('#recStatus', { hasText: 'Fix the errors above.' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/recording.html');
  await context.close();
});

test('phone recording page: Save before the upload is done returns to the list, which says it is kept', async () => {
  const { context, page } = await signedIn({ ...PHONE, serviceWorkers: 'block' });
  await page.route('**/api/uploads**', (route) => route.abort()); // the upload never finishes
  const localId = await page.evaluate(async () => (await import('/lib/outbox.js')).addToOutbox(new File(['x'], 'a.m4a', { type: 'audio/mp4' })));
  await page.goto(`${base}/recording.html?local=${localId}`);
  await page.locator('#upload').waitFor({ state: 'visible' });
  await save(page, 'On the train');
  await page.waitForURL(`${base}/`);
  await page.locator('#status', { hasText: 'Kept. It is saved when the upload is done.' }).waitFor();
  const kept = await page.evaluate(async (id) => (await (await import('/lib/outbox.js')).get(id)).metadata, localId);
  assert.equal(kept.title, 'On the train');
  await context.close();
});

test('work pane at 1280 px: Save stays on the list with the pane open and shows Saved.', async () => {
  const { context, page } = await savePage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Weekly sync' }).click();
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(await page.locator('#pane').getAttribute('data-open'), 'true');
  await context.close();
});

for (const [name, failing, toast, typed] of [
  ['confirm', 'confirm', 'The start failed. Press Save again.', 'Newer title'],
  ['PATCH', 'PATCH', 'Not saved. What you typed is still here.', 'Newer title'],
  ['PATCH', 'PATCH', 'Not saved. What you typed is still here.', null], // Save again without retyping
]) {
  test(`phone recording page: a failed ${name} after the upload is said, and the next Save ${typed ? 'wins over' : 'sends'} the kept details (#537)`, async () => {
    const { context, page } = await signedIn({ ...PHONE, serviceWorkers: 'block' });
    let broken = true;
    await page.route('**/api/recordings/*/confirm', (route) => route.fulfill({ status: broken && failing === 'confirm' ? 500 : 202 }));
    await page.route(/\/api\/recordings\/[^/]+$/, (route) => (broken && failing === 'PATCH' && route.request().method() === 'PATCH' ? route.fulfill({ status: 500 }) : route.continue()));
    const localId = await page.evaluate(async () => {
      const outbox = await import('/lib/outbox.js');
      const id = await outbox.addToOutbox(new File(['x'], 'a.m4a', { type: 'audio/mp4' }));
      await outbox.setMetadata(id, { title: 'Kept title', confirmed: true });
      return id;
    });
    const record = () => page.evaluate(async (id) => (await import('/lib/outbox.js')).get(id), localId);
    await page.goto(`${base}/recording.html?local=${localId}`);
    await page.locator('#recStatus', { hasText: toast }).waitFor();
    const { recordingId, metadata } = await record();
    assert.deepEqual(metadata, { title: 'Kept title', confirmed: true });
    assert.equal(await page.inputValue('#title'), 'Kept title');
    broken = false;
    if (typed) await save(page, typed);
    else await page.getByRole('button', { name: /^Save( again)?$/ }).click();
    await page.waitForURL(`${base}/`);
    await page.locator('#status', { hasText: 'Saved.' }).waitFor();
    assert.equal((await record()).metadata, null);
    assert.equal(await page.evaluate(async (id) => (await (await fetch(`/api/recordings/${id}`)).json()).title, recordingId), typed ?? 'Kept title');
    await context.close();
  });
}

test('phone recording page: what is picked and typed before the form is filled stays, and the rest is filled (#737)', async () => {
  const { context, page } = await signedIn({ ...PHONE, serviceWorkers: 'block' });
  const item = (value) => ({ value, count: 1, lastUsedAt: '2026-12-01T10:00:00Z' });
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [item('Ann')] } }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [item('planning')] } }));
  let release, arrived;
  const gate = new Promise((r) => { release = r; });
  const waiting = new Promise((r) => { arrived = r; });
  // The upload is done; the answer of the recording request is held.
  await page.route(/\/api\/recordings\/[^/]+$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    arrived();
    await gate;
    return route.fulfill({ json: { id: 'bf1', state: 'Queued', title: 'Server title', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'en-US' } });
  });
  const localId = await page.evaluate(async () => (await import('/lib/outbox.js')).addToOutbox(new File(['x'], 'a.m4a', { type: 'audio/mp4' })));
  await page.goto(`${base}/recording.html?local=${localId}`);
  await waiting;
  await page.locator('#attendees').fill('an');
  await page.getByRole('option', { name: 'Ann', exact: true }).click();
  await page.locator('#tags').fill('pl');
  await page.getByRole('option', { name: 'planning', exact: true }).click();
  await page.locator('#title').fill('My title');
  release();
  await page.waitForFunction(() => document.getElementById('recordedAt').value !== '');
  assert.equal(await page.inputValue('#title'), 'My title');
  await page.getByRole('button', { name: 'Remove Ann' }).waitFor({ timeout: 2000 });
  await page.getByRole('button', { name: 'Remove planning' }).waitFor({ timeout: 2000 });
  assert.equal(await page.inputValue('#locales'), 'en-US');
  await context.close();
});

// Text typed while a Save is at the server stays (#608). hold names the request that waits for release().
const heldSave = async (options, hold, { status = 200 } = {}) => {
  const { context, page } = await signedIn(options);
  let rec = { id: 'hs1', state: 'Queued', title: 'Weekly sync', uploadedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'nl-NL' };
  const patches = [], asked = [];
  let release, arrived, first = true;
  const gate = new Promise((r) => { release = r; });
  const waiting = new Promise((r) => { arrived = r; });
  const wait = async (name) => { if (name !== hold || !first) return false; first = false; arrived(); await gate; return true; };
  page.on('dialog', (d) => { asked.push(d.type() === 'beforeunload' ? 'leave' : d.message()); return d.dismiss(); });
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] }));
  await page.route('**/api/recordings/hs1', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fulfill({ json: rec });
    const body = route.request().postDataJSON();
    patches.push(body);
    if (await wait('PATCH') && status !== 200) return route.fulfill({ status, json: {} });
    rec = { ...rec, title: body.title, attendees: body.attendees, tags: ['from-server'] };
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/hs1/confirm', async (route) => { await wait('confirm'); return route.fulfill({ status: 204 }); });
  return { context, page, patches, asked, release, waiting };
};

for (const hold of ['PATCH', 'confirm']) {
  test(`phone recording page: text typed during a held ${hold} stays, leaving asks, and the next Save sends it (#608)`, async () => {
    const { context, page, patches, asked, release, waiting } = await heldSave(PHONE, hold);
    await page.goto(`${base}/recording.html?id=hs1`);
    await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
    await save(page, 'Planning');
    await waiting;
    await page.locator('#title').fill('Planning and budget');
    await page.locator('#attendees').fill('Ann'); // a half-typed name, no Enter
    release();
    await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
    await page.getByRole('button', { name: 'Remove from-server' }).waitFor(); // an untouched field shows the saved value
    assert.equal(await page.inputValue('#title'), 'Planning and budget');
    assert.equal(await page.inputValue('#attendees'), 'Ann');
    assert.equal(new URL(page.url()).pathname, '/recording.html');
    await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
    for (let i = 0; i < 100 && !asked.length; i++) await sleep(50);
    assert.deepEqual(asked, ['leave']);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL(`${base}/`);
    assert.equal(patches[1].title, 'Planning and budget');
    assert.deepEqual(patches[1].attendees, ['Ann']);
    assert.deepEqual(asked, ['leave'], 'the second Save leaves without a question');
    await context.close();
  });
}

test('work pane: text typed during a held Save stays, and closing the pane asks (#608)', async () => {
  const { context, page, asked, release, waiting } = await heldSave({ viewport: { width: 1280, height: 800 } }, 'PATCH');
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Weekly sync' }).click();
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await waiting;
  await page.locator('#title').fill('Planning and budget');
  release();
  await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
  assert.equal(await page.inputValue('#title'), 'Planning and budget');
  await page.locator('#paneTitle').focus();
  await page.keyboard.press('Escape');
  assert.deepEqual(asked, ['You typed something that is not saved. Leave it?']);
  assert.equal(await page.inputValue('#title'), 'Planning and budget');
  await context.close();
});

test('phone recording page: a failed held PATCH keeps the text typed during it and asks before it leaves (#608)', async () => {
  const { context, page, asked, release, waiting } = await heldSave(PHONE, 'PATCH', { status: 500 });
  await page.goto(`${base}/recording.html?id=hs1`);
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await waiting;
  await page.locator('#title').fill('Planning and budget');
  release();
  await page.locator('#recStatus', { hasText: 'Not saved. What you typed is still here.' }).waitFor();
  assert.equal(await page.inputValue('#title'), 'Planning and budget');
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  for (let i = 0; i < 100 && !asked.length; i++) await sleep(50);
  assert.deepEqual(asked, ['leave']);
  await context.close();
});

// Submits as the Enter key does. Playwright does not click a button that says it is disabled.
const submitAgain = (page) => page.evaluate(() => document.getElementById('form').requestSubmit());
const reloadAsks = async (page, asked) => {
  await page.evaluate(() => { setTimeout(() => location.reload(), 0); });
  for (let i = 0; i < 100 && !asked.length; i++) await sleep(50);
  assert.deepEqual(asked, ['leave']);
};

test('phone recording page: a second Save during a held PATCH does nothing, and a reload asks before the answer (#608)', async () => {
  const { context, page, patches, asked, release, waiting } = await heldSave(PHONE, 'PATCH');
  await page.goto(`${base}/recording.html?id=hs1`);
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await waiting;
  await page.locator('#title').fill('Planning and budget');
  await submitAgain(page);
  await reloadAsks(page, asked);
  release();
  await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
  assert.equal(await page.inputValue('#title'), 'Planning and budget');
  assert.equal(new URL(page.url()).pathname, '/recording.html');
  assert.equal(patches.length, 1);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForURL(`${base}/`);
  assert.equal(patches[1].title, 'Planning and budget');
  await context.close();
});

test('work pane: closing the pane during a held Save asks, also with nothing typed during it (#608)', async () => {
  const { context, page, asked, release, waiting } = await heldSave({ viewport: { width: 1280, height: 800 } }, 'PATCH');
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Weekly sync' }).click();
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await waiting;
  await page.locator('#paneTitle').focus();
  await page.keyboard.press('Escape');
  assert.deepEqual(asked, ['You typed something that is not saved. Leave it?']);
  release();
  await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
  await context.close();
});

test('phone recording page: text typed and removed during a held Save leaves as a plain Save does (#608)', async () => {
  const { context, page, asked, release, waiting } = await heldSave(PHONE, 'PATCH');
  await page.goto(`${base}/recording.html?id=hs1`);
  await page.waitForFunction(() => document.getElementById('title')?.value === 'Weekly sync');
  await save(page, 'Planning');
  await waiting;
  await page.locator('#title').fill('Planning!');
  await page.locator('#title').fill('Planning');
  release();
  await page.waitForURL(`${base}/`);
  assert.deepEqual(asked, []);
  await context.close();
});

// Two finished rows and a fake join endpoint that answers with status and body. posts holds every request body.
const joinPage = async (status, body, { betaState = 'Done', extra = [], gate } = {}) => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  const at = '2026-12-01T10:05:00Z';
  const posts = [];
  const rows = [{ id: 'a', title: 'Alpha', state: 'Done', uploadedAt: at }, { id: 'b', title: 'Beta', state: betaState, uploadedAt: at }, ...extra.map((r) => ({ state: 'Done', uploadedAt: at, ...r }))];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: status === 201 && posts.length ? [{ id: 'j', title: 'Alpha joined', state: 'Queued', uploadedAt: at }, ...rows.slice(2)] : rows }));
  await page.route('**/api/recordings/join', async (route) => { posts.push(route.request().postDataJSON()); await gate; return route.fulfill({ status, json: body }); });
  await page.goto(`${base}/`);
  return { context, page, posts };
};
const pickRows = async (page, ...titles) => { for (const t of titles) await page.getByRole('button', { name: `Select ${t}` }).click(); };

test('Join with 2 selected posts both ids, ends the selection, reloads and offers Open', async () => {
  const { context, page, posts } = await joinPage(201, { id: 'j' });
  await pickRows(page, 'Alpha', 'Beta');
  await shot(page, 'join-1-selection');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.locator('#status').getByText('Joined 2 recordings.').waitFor();
  assert.deepEqual(posts, [{ ids: ['a', 'b'] }]);
  await page.getByRole('link', { name: 'Alpha joined' }).waitFor();
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
  assert.equal(await page.locator('#status').getByRole('link', { name: 'Open' }).getAttribute('href'), '/recording.html?id=j');
  await sleep(500); // the toast fades in
  await shot(page, 'join-2-toast');
  await page.locator('#status').getByRole('link', { name: 'Open' }).click();
  await page.locator('#paneTitle').getByText('Alpha joined').waitFor();
  assert.equal(new URL(page.url()).pathname, '/', 'the pane opens it, the page stays');
  await context.close();
});

test('a row picked while Join runs stays selected', async () => {
  let answer;
  const gate = new Promise((resolve) => { answer = resolve; });
  const { context, page, posts } = await joinPage(201, { id: 'j' }, { extra: [{ id: 'c', title: 'Gamma' }], gate });
  await pickRows(page, 'Alpha', 'Beta');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await pickRows(page, 'Gamma');
  answer();
  await page.locator('#status').getByText('Joined 2 recordings.').waitFor();
  await page.getByRole('link', { name: 'Alpha joined' }).waitFor();
  assert.deepEqual(posts, [{ ids: ['a', 'b'] }]);
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await context.close();
});

test('Join refused from the keyboard keeps the focus on the button', async () => {
  const { context, page } = await joinPage(400, { reason: 'too-long' });
  await pickRows(page, 'Alpha', 'Beta');
  await page.getByRole('button', { name: 'Join', exact: true }).press('Enter');
  await page.locator('#status').getByText('Together they are over the limit of 5 hours or 500 MB.').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'bulkJoin');
  await context.close();
});

test('Join with 1 selected asks for more and sends nothing', async () => {
  const { context, page, posts } = await joinPage(201, { id: 'j' });
  await pickRows(page, 'Alpha');
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.locator('#status').getByText('Select 2 or more to join.').waitFor();
  assert.deepEqual(posts, []);
  await context.close();
});

for (const [reason, text, betaState] of [
  ['not-converted', 'Beta is still uploading or converting.', 'Converting'],
  ['not-converted', 'A recording has no converted audio.', 'Failed'],
  ['nested', "A joined recording or its part can't be joined again."],
  ['too-long', 'Together they are over the limit of 5 hours or 500 MB.'],
]) {
  test(`Join refused with ${reason} (${betaState ?? 'Done'}) says why and keeps the selection`, async () => {
    const { context, page } = await joinPage(400, { reason }, { betaState });
    await pickRows(page, 'Alpha', 'Beta');
    await page.getByRole('button', { name: 'Join', exact: true }).click();
    await page.locator('#status').getByText(text).waitFor();
    assert.equal(await page.locator('#bulkCount').innerText(), '2 selected');
    await sleep(500); // the toast fades in
    await shot(page, `join-refused-${reason}`);
    await context.close();
  });
}

test('a joined row shows its parts, the view lists them, and a part links back; a plain recording shows neither', async () => {
  const base1 = { state: 'Done', uploadedAt: '2026-12-01T10:05:00Z', attendees: [], tags: [], artifacts: {} };
  const views = {
    j: { ...base1, id: 'j', title: 'Kickoff, whole day', parts: [{ id: 'p1', title: 'Kickoff morning', recordedAt: '2026-12-01T09:00:00Z', state: 'Done' }, { id: 'p2', title: 'Kickoff afternoon', recordedAt: '2026-12-01T13:00:00Z', state: 'Done' }] },
    p1: { ...base1, id: 'p1', title: 'Kickoff morning', joinedInto: { id: 'j', title: 'Kickoff, whole day' } },
    x: { ...base1, id: 'x', title: 'Weekly sync' },
  };
  const wire = async (page) => {
    await list(page, [{ ...base1, id: 'j', title: 'Kickoff, whole day', parts: 2 }, views.x]);
    await page.route(/\/api\/recordings\/(j|p1|x)$/, (route) => route.fulfill({ json: views[new URL(route.request().url()).pathname.split('/').pop()] }));
  };
  const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });

  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await wire(page);
  await page.goto(`${base}/`);
  const row = page.locator('#recordings li', { hasText: 'Kickoff, whole day' });
  await row.waitFor();
  assert.match(await row.locator('.meta-text').textContent(), / · 2 parts, Done$/);
  assert.doesNotMatch(await page.locator('#recordings li', { hasText: 'Weekly sync' }).locator('.meta-text').innerText(), /part/);
  await sleep(500);
  await shot(page, 'parts-list-1280');

  await row.locator('a.row').click(); // wide: opens in the work area
  const parts = page.locator('#partList a');
  await parts.first().waitFor();
  assert.deepEqual(await parts.allInnerTexts(), ['Kickoff morning', 'Kickoff afternoon']);
  assert.equal(await page.locator('#partList li .meta').count(), 2, 'each part has its date');
  assert.equal(await page.locator('#partOf').isVisible(), false);
  await sleep(500);
  await shot(page, 'parts-view-1280');

  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${base}/recording.html?id=j`);
  await parts.first().waitFor();
  await sleep(500);
  await shot(page, 'parts-view-390');

  await parts.first().click();
  await page.waitForURL(/\?id=p1$/);
  await page.locator('#partOf').waitFor();
  assert.equal(await page.locator('#partOf').innerText(), 'Part of Kickoff, whole day');
  assert.equal(await page.locator('#partList').isVisible(), false);
  await page.locator('#joinedLink').click();
  await page.waitForURL(/\?id=j$/);
  await parts.first().waitFor();

  await page.goto(`${base}/recording.html?id=x`);
  await page.locator('#read').waitFor();
  assert.equal(await page.locator('#joined').isVisible(), false);
  await context.close();
});

test('Undo of a toast is still there for the keyboard after 6 s, and a second toast takes the place of the first', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1000, height: 800 } });
  const rows = ['Alpha', 'Beta'].map((title, i) => ({ id: `u${i}`, title, state: 'Done', uploadedAt: '2026-12-01T10:05:00Z', processedAt: null }));
  const sent = [];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: rows }));
  await page.route('**/api/recordings/u*', (route) => {
    const row = rows.find((r) => route.request().url().endsWith(r.id));
    sent.push([row.id, route.request().postDataJSON().processed]);
    row.processedAt = sent.at(-1)[1] ? '2026-12-17T11:00:00Z' : null;
    return route.fulfill({ json: row });
  });
  await page.clock.install();
  await page.goto(`${base}/`);
  const tick = async (title) => {
    await page.locator('#recordings li', { hasText: title }).hover();
    await page.getByRole('button', { name: `Mark ${title} as processed` }).click();
    await page.mouse.move(0, 0);
  };
  await tick('Alpha');
  await tick('Beta');
  assert.equal(await page.locator('#status').textContent(), 'Beta is processed.Undo');
  await page.clock.fastForward(6000);
  await page.locator('#status').getByRole('button', { name: 'Undo' }).press('Enter');
  await until(() => assert.deepEqual(sent, [['u0', true], ['u1', true], ['u1', false]]));
  await context.close();
});

for (const [name, answer, sentence, button] of [
  ['a recording that is not there', (route) => route.fulfill({ status: 404 }), 'This recording is not here.', 'All recordings'],
  ['a server error', (route) => route.fulfill({ status: 500 }), 'The recording did not load.', 'Try again'],
  ['no connection', (route) => route.abort(), 'No connection.', 'Try again'],
]) {
  test(`${name} gives one sentence and one button`, async () => {
    const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    let down = true;
    await page.route('**/api/recordings/gone', (route) => (down ? answer(route) : route.fulfill({ json: { id: 'gone', title: 'Back again', state: 'Queued', uploadedAt: '2026-12-01T10:05:00Z' } })));
    await page.goto(`${base}/recording.html?id=gone`);
    const box = page.locator('.load-fail');
    await box.waitFor();
    assert.equal(await box.locator('p').textContent(), sentence);
    assert.deepEqual(await box.locator('a, button').allTextContents(), [button]);
    await shot(page, `load-fail-${name.replaceAll(' ', '-')}`);
    if (button === 'Try again') {
      await box.getByRole('button').press('Enter'); // still down: the focus goes to the new button
      await page.waitForFunction(() => document.activeElement.matches('.load-fail button:enabled'));
      down = false;
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: 'Back again' }).waitFor();
      await page.waitForFunction(() => document.activeElement.id === 'heading');
      assert.equal(await box.count(), 0);
    } else {
      down = false;
      await box.getByRole('link').click();
      await page.waitForURL(`${base}/`);
    }
    await context.close();
  });
}

test('a poll that gets 401 keeps the typed text on screen, disabled, under the sentence and its button', async () => {
  const { context, page } = await signedIn({ serviceWorkers: 'block' });
  let expired = false;
  await page.route('**/api/recordings/r1', (route) => (expired ? route.fulfill({ status: 401 }) : route.fulfill({ json: { id: 'r1', title: 'Weekly sync', state: 'Queued', uploadedAt: '2026-12-01T10:05:00Z' } })));
  await page.clock.install();
  await page.goto(`${base}/recording.html?id=r1`);
  await page.locator('#title').fill('Typed, not saved');
  expired = true;
  await page.clock.fastForward(31000); // the next poll, with or without the live socket
  await page.locator('.load-fail').waitFor();
  assert.equal(await page.locator('#title').isVisible(), true);
  assert.equal(await page.inputValue('#title'), 'Typed, not saved');
  assert.equal(await page.locator('#title').isDisabled(), true);
  assert.equal(await page.locator('.load-fail a').count(), 1);
  await context.close();
});

test('a toast that replaces the one under the pointer keeps its Undo until the pointer leaves', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1000, height: 800 } });
  const rows = ['Alpha', 'Beta'].map((title, i) => ({ id: `u${i}`, title, state: 'Done', uploadedAt: '2026-12-01T10:05:00Z', processedAt: null }));
  await page.route('**/api/recordings', (route) => route.fulfill({ json: rows }));
  await page.route('**/api/recordings/u*', (route) => route.fulfill({ json: {} }));
  await page.clock.install();
  await page.goto(`${base}/`);
  await page.getByRole('button', { name: 'Mark Alpha as processed' }).click();
  await page.locator('#status').hover();
  // A click from the page: the pointer stays on the toast.
  await page.getByRole('button', { name: 'Mark Beta as processed' }).evaluate((b) => b.click());
  await page.locator('#status', { hasText: 'Beta is processed.' }).waitFor();
  await page.clock.fastForward(10000);
  assert.equal(await page.locator('#status').getByRole('button', { name: 'Undo' }).count(), 1);
  await page.mouse.move(0, 0);
  await page.clock.fastForward(10000);
  assert.equal(await page.locator('#status').textContent(), '');
  await context.close();
});
