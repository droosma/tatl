// Run: npm run e2e --prefix web. Real page behavior, replacing the old string checks of index.html: sign-in, list, 403, sign-out, 404 stop, Delete confirm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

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
  assert.equal(await page.getByText('Signed in as').count(), 1, 'only inside the menu');
  assert.equal(await page.locator('p#user').innerText(), '', 'no Signed in as meta line');
  const link = page.getByRole('link', { name: 'Weekly sync' });
  assert.equal(await link.getAttribute('href'), '/recording.html?id=r1');
  assert.equal(await page.locator('.chip').innerText(), 'Queued');
  await context.close();
});

const list = (page, json, status = 200) => page.route('**/api/recordings', (route) => route.fulfill({ status, json }));

test('chips and orbs follow the state tone', async () => {
  const { context, page } = await signedIn();
  const at = '2026-12-01T10:05:00Z';
  await list(page, [{ id: 'a', title: 'A', state: 'AwaitingAnswers', uploadedAt: at }, { id: 'b', title: 'B', state: 'Writing', uploadedAt: at }, { id: 'c', title: 'C', state: 'Failed', uploadedAt: at }]);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.deepEqual(await page.locator('.chip').allInnerTexts(), ['Needs you', 'Tattling', 'Failed']);
  assert.deepEqual(await page.locator('.orb').evaluateAll((e) => e.map((o) => o.className)), ['orb tone-attn needs-you', 'orb tone-work', 'orb tone-bad']);
  await context.close();
});

test('the mark button shows on hover for a Done row only, toggles the chip, and a reload keeps it', async () => {
  const { context, page } = await signedIn();
  const at = '2026-12-01T10:05:00Z';
  const server = [{ id: 'd', title: 'Done one', state: 'Done', uploadedAt: at, processedAt: null }, { id: 'w', title: 'Busy one', state: 'Writing', uploadedAt: at }];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: server }));
  await page.route('**/api/recordings/d', (route) => {
    server[0].processedAt = route.request().postDataJSON().processed ? '2026-12-17T10:00:00Z' : null;
    return route.fulfill({ json: server[0] });
  });
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.getByRole('button', { name: /^Mark Busy one/ }).count(), 0, 'only Done rows have it');
  const row = page.locator('#recordings li', { hasText: 'Done one' });
  const mark = page.getByRole('button', { name: 'Mark Done one as processed' });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.mark-btn').parentElement).opacity === '0'); // the list redraws on load, so poll
  await row.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.mark-btn').parentElement).opacity === '1');
  await mark.click();
  await page.getByText('Marked as processed.').waitFor();
  assert.equal(await row.locator('.chip').innerText(), 'Processed');
  await page.reload();
  await page.locator('.chip', { hasText: 'Processed' }).waitFor();
  const unmark = page.getByRole('button', { name: 'Mark Done one as not processed' });
  await unmark.focus(); // the keyboard works: focus shows the button, Enter presses it
  await page.keyboard.press('Enter');
  await page.getByText('Marked as not processed.').waitFor();
  assert.equal(await row.locator('.chip').innerText(), 'Done');
  await context.close();
});

test('mark button: touch swipe shows the buttons at 44 px, and the proof shots', async () => {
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
  await phone.page.locator('.mark-btn').first().waitFor({ state: 'attached' });
  const track = phone.page.locator('.track', { hasText: 'Kozijnen oplevering' });
  // A live reload can swap the track just after the first scroll; scroll the current one until it holds.
  await phone.page.waitForFunction(() => { const t = [...document.querySelectorAll('.track')].find((e) => e.textContent.includes('Kozijnen')); t.scrollLeft = t.scrollWidth; return t.scrollLeft > 0; });
  await sleep(300); // let the scroll-snap settle
  const boxes = await track.locator('.mark-btn, .del').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return [r.width, r.height, r.right <= innerWidth]; }));
  assert.deepEqual(boxes, [[44, 44, true], [44, 44, true]]);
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
  await page.getByText('Marked as processed.').waitFor();
  await page.mouse.move(700, 600);
  await sleep(500);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/processed-1280-light.png` });
  await page.locator('#st-processed').check();
  await page.mouse.move(0, 0);
  await sleep(500);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/processed-filter.png` });
  await context.close();
});

test('an empty list shows the empty state and the add card', async () => {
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
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', { name: 'Weekly.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(2048, 1) });
  await page.waitForURL(/\/add\.html\?local=/);
  await page.locator('#fileName').waitFor();
  assert.equal(await page.locator('#title').inputValue(), 'Weekly');
  await context.close();
});

const three = [1, 2, 3].map((n) => ({ name: `Meeting ${n}.m4a`, mimeType: 'audio/mp4', buffer: Buffer.alloc(2048 * n, 1) }));

test('Choose file with three files shows three cards; Save on card 2 sends its PATCH only and collapses it', async () => {
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  assert.equal(await page.locator('#pick').getAttribute('multiple'), '');
  await page.setInputFiles('#pick', three);
  await page.waitForURL(/\/add\.html\?local=[^,]+,[^,]+,[^,]+$/);
  await page.locator('#c3-form').waitFor();
  assert.deepEqual(await page.locator('.file strong[id$="fileName"]').allInnerTexts(), ['Meeting 1.m4a', 'Meeting 2.m4a', 'Meeting 3.m4a']);
  assert.deepEqual(await page.locator('[id$="badge"]').allInnerTexts(), ['1 of 3', '2 of 3', '3 of 3']);
  assert.equal(await page.locator('.file:has(#c2-fileName) #c2-form').count(), 1, 'file header and details share one card');
  assert.equal(await page.locator('#c2-title').inputValue(), 'Meeting 2');
  await page.fill('#c2-title', 'Second');
  await page.click('#c2-form button[type=submit]');
  await page.locator('#c2-saved').waitFor();
  assert.match(await page.locator('#c2-saved').innerText(), /Meeting 2\.m4a · Second · Saved/);
  assert.equal(await page.locator('#c2-form').isVisible(), false);
  assert.equal(await page.locator('#c1-form').isVisible(), true);
  assert.equal(await page.locator('#c3-form').isVisible(), true);
  await page.click('#c2-reopen');
  assert.equal(await page.locator('#c2-form').isVisible(), true);
  assert.equal(await page.getByRole('link', { name: 'Done' }).isVisible(), true);
  await context.close();
});

test('one file keeps the single card with no badge', async () => {
  const { context, page } = await signedIn();
  await list(page, []);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', three[0]);
  await page.waitForURL(/\/add\.html\?local=[^,]+$/);
  await page.locator('#title').waitFor();
  assert.equal(await page.locator('#badge').isVisible(), false);
  assert.equal(await page.getByRole('link', { name: 'Done' }).isVisible(), false);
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
    await page.fill('#attendees', 'Ann');
    await page.press('#attendees', 'Enter');
    await page.fill('#attendees', 'Bob');
    await page.press('#attendees', 'Enter');
    await page.fill('#tags', 'Weekly');
    await page.press('#tags', 'Enter');
    await page.getByRole('button', { name: 'Remove weekly' }).waitFor();
    assert.equal(page.url().includes('/add.html'), true, 'Enter does not submit the form');
    await page.selectOption('#locales', 'nl-NL');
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

test('a 403 shows the allow-list message', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings', (route) => route.fulfill({ status: 403 }));
  await page.goto(`${base}/`);
  await page.getByText('not on the allow-list').waitFor();
  await page.locator('details.profile > summary').click();
  assert.equal(await page.getByRole('button', { name: 'Sign out' }).isVisible(), true);
  await context.close();
});

test('every page has a Sign out button that posts to /.auth/logout', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  for (const path of pages) {
    await page.goto(`${base}${path}`);
    await page.locator('details.profile > summary').click();
    const form = page.locator('form[action="/.auth/logout"]');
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
    assert.equal(await brand.locator('img[alt=""]').count(), 1, path);
    if (path !== '/') assert.equal(await page.getByRole('link', { name: 'Recordings', exact: true }).getAttribute('href'), '/', path);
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
  assert.equal(await page.locator('#speechRow.tone-ok .g-done').count(), 1);
  assert.match(await page.textContent('#current'), /^https:\/\/x\.cognitiveservices\.azure\.com\/ ••••1234$/);
  assert.equal(await page.locator('#claudeRow.tone-ok .g-done').count(), 1);
  assert.equal(await page.textContent('#claude-warning'), '');
  await context.close();
});

test('settings status rows: not set, and a Claude token that expires soon', async () => {
  const { context, page } = await settings({ status: 404 }, { json: claude(days(3)) });
  assert.equal(await page.locator('#speechRow.tone-attn .g-blocked').count(), 1);
  assert.equal(await page.textContent('#current'), 'Not set. I cannot hear without it.');
  assert.equal(await page.locator('#claudeRow.tone-attn .g-blocked').count(), 1);
  assert.match(await page.textContent('#claude-warning'), /expires soon/);
  await context.close();
});

test('settings Claude row: not set', async () => {
  const { context, page } = await settings({ json: SPEECH }, { status: 404 });
  assert.equal(await page.locator('#claudeRow.tone-attn .g-blocked').count(), 1);
  assert.equal(await page.textContent('#claude-current'), 'Not set. I cannot tattle without it.');
  await context.close();
});

const STEPS = [
  { step: 'correct', label: 'Fix obvious mistakes', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'speakers', label: 'Name the attendees', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'output', label: 'Write the output', enabled: true, model: 'sonnet', canSwitchOff: false },
];

test('settings shows three pipeline steps, the Output row has no switch, the token form has no model', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/settings/speech', (route) => route.fulfill({ json: SPEECH }));
  await page.route('**/api/settings/claude', (route) => route.fulfill({ json: claude(days(60)) }));
  await page.route('**/api/settings/steps', (route) => route.fulfill({ json: STEPS }));
  await page.goto(`${base}/settings.html`);
  await page.locator('form.step').nth(2).waitFor();
  assert.equal(await page.locator('form.step').count(), 3);
  assert.equal(await page.locator('form.step input[type=checkbox]').count(), 2);
  assert.equal(await page.locator('form.step').nth(2).locator('input[type=checkbox]').count(), 0);
  assert.equal(await page.locator('#model-suggestions option').count(), 3);
  assert.equal(await page.locator('#claude-model').count(), 0);
  await context.close();
});

test('switching Correct off and Save puts the step; a 400 shows the error under the model field', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/settings/speech', (route) => route.fulfill({ json: SPEECH }));
  await page.route('**/api/settings/claude', (route) => route.fulfill({ json: claude(days(60)) }));
  await page.route('**/api/settings/steps', (route) => route.fulfill({ json: STEPS }));
  const puts = [];
  await page.route('**/api/settings/steps/*', (route) => {
    puts.push({ url: route.request().url(), body: route.request().postDataJSON() });
    return puts.length === 1 ? route.fulfill({ status: 204 }) : route.fulfill({ status: 400, json: { errors: ['model: use a lowercase model name such as haiku.'] } });
  });
  await page.goto(`${base}/settings.html`);
  const correct = page.locator('form.step').first();
  await correct.getByLabel('On').uncheck();
  await correct.getByRole('button', { name: 'Save' }).click();
  await page.waitForFunction(() => document.getElementById('steps-status').textContent.startsWith('Saved'));
  assert.match(puts[0].url, /\/api\/settings\/steps\/correct$/);
  assert.deepEqual(puts[0].body, { enabled: false, model: 'haiku' });
  await correct.getByLabel('Model').fill('Bad Model');
  await correct.getByRole('button', { name: 'Save' }).click();
  await correct.locator('[role=alert]:not(:empty)').waitFor();
  assert.match(await correct.locator('[role=alert]').textContent(), /lowercase model name/);
  assert.equal(await correct.getByLabel('Model').getAttribute('aria-describedby'), 'step-correct-err');
  await context.close();
});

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

test('AwaitingAnswers shows only the questions as text and sends one POST with 2 answers', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  const posts = [];
  let current = ASKED;
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: QUESTIONS }));
  await page.route('**/api/recordings/q1/answers', (route) => {
    posts.push(route.request().postDataJSON());
    current = { ...ASKED, state: 'Finalizing' };
    route.fulfill({ status: 200, body: '' });
  });
  await page.goto(`${base}/recording.html?id=q1`);
  await page.locator('#answer1').waitFor({ state: 'attached' }); // the list fills after the heading shows
  assert.equal(await page.locator('textarea').count(), 2);
  assert.equal(await page.getByLabel('What is the budget?').count(), 1);
  assert.equal(await page.locator('#form').isVisible(), false);
  assert.equal(await page.locator('#questionList img').count(), 0);
  await page.locator('.ctx-line', { hasText: 'L0002' }).getByText('world').waitFor();
  await page.getByText('<img src=x onerror=alert(1)>', { exact: false }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q-1-questions.png`, fullPage: true });
  await page.locator('textarea').first().fill('Ann');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Save answers and finish' }).click();
  await page.getByText('Writing it up').first().waitFor();
  assert.deepEqual(posts, [{ answers: ['Ann', null] }]);
  await context.close();
});

test('the Language and Questions help sits in an info popover that opens on click and closes on Escape', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: ASKED }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: QUESTIONS }));
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  const check = async (url, name, text) => {
    await page.goto(`${base}${url}`);
    const tip = page.getByText(text);
    await page.getByRole('button', { name }).waitFor();
    assert.equal(await tip.isVisible(), false, `${name} help hidden`);
    if (process.env.E2E_SHOTS && name === 'About Language') await page.screenshot({ path: `${process.env.E2E_SHOTS}/info-closed.png`, fullPage: true });
    await page.getByRole('button', { name }).click();
    assert.equal(await tip.isVisible(), true, `${name} help shown`);
    if (process.env.E2E_SHOTS && name === 'About Language') await page.screenshot({ path: `${process.env.E2E_SHOTS}/info-open.png`, fullPage: true });
    if (process.env.E2E_SHOTS && name !== 'About Language') await page.screenshot({ path: `${process.env.E2E_SHOTS}/info-questions-open.png`, fullPage: true });
    await page.keyboard.press('Escape');
    assert.equal(await tip.isVisible(), false, `${name} help closed by Escape`);
  };
  await check('/recording.html?id=r1', 'About Language', /Auto-detect lets Azure pick/);
  await check('/recording.html?id=q1', 'About Questions', /Leave a field empty/);
  await context.close();
});

const TRANSCRIPT = Array.from({ length: 12 }, (_, i) => `${i % 2 ? 'Ruben' : 'Sanne'}: line ${i + 1}`).join('\n') + '\n';
const THREE = { questions: [[5], [8, 9], [12]].map((lines, i) => ({ text: `Question about L${lines[0]}?`, kind: 'material', changes: 'owner', why: 'It matters.', lines, context: [{ line: 1, text: 'fallback: from questions' }] })) };

const carousel = async (transcriptStatus, rec = ASKED) => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  const posts = [];
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: rec }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: THREE }));
  await page.route('**/api/recordings/q1/artifacts/transcript.named.txt', (route) => route.fulfill({ body: TRANSCRIPT.replace(/Sanne/g, 'Ann'), contentType: 'text/plain' }));
  await page.route('**/api/recordings/q1/artifacts/transcript.corrected.txt', (route) => (transcriptStatus === 200
    ? route.fulfill({ body: TRANSCRIPT, contentType: 'text/plain' }) : route.fulfill({ status: transcriptStatus, body: '' })));
  await page.route('**/api/recordings/q1/answers', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: 200, body: '' }); });
  await page.goto(`${base}/recording.html?id=q1`);
  await page.locator('#slideLabel', { hasText: 'Question 1 of 3' }).waitFor();
  return { context, page, posts };
};
const labels = (page) => page.locator('.slide:not([hidden]) .ctx-line > span').allTextContents();

test('carousel: Next and Back keep typed text, the last slide saves 3 answers in order', async () => {
  const { context, page, posts } = await carousel(200);
  assert.equal(await page.getByRole('button', { name: 'Back' }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Save answers and finish' }).isVisible(), false);
  assert.equal(await page.locator('.dots .dot').count(), 3);
  await page.locator('#answer0').fill('one');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.locator('#slideLabel', { hasText: 'Question 2 of 3' }).waitFor();
  assert.equal(await page.locator('#slideLive').textContent(), 'Question 2 of 3');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'answer1'); // Next focuses the answer
  assert.equal(await page.locator('.dot.done').count(), 1);
  await page.keyboard.type('x');
  assert.equal(await page.inputValue('#answer1'), 'x');
  await page.locator('#answer1').fill('two');
  await page.getByRole('button', { name: 'Back' }).click();
  assert.equal(await page.inputValue('#answer0'), 'one');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'answer0');
  await page.locator('#answer0').blur();
  await page.keyboard.press('ArrowRight'); // focus is on the label, not the textarea
  await page.locator('#slideLabel', { hasText: 'Question 2 of 3' }).waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  assert.equal(await page.getByRole('button', { name: 'Next' }).isVisible(), false);
  assert.equal(await page.getByRole('button', { name: 'Skip all' }).isVisible(), true);
  await page.locator('#answer2').fill('three');
  await page.getByRole('button', { name: 'Save answers and finish' }).click();
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  await page.waitForTimeout(200);
  assert.deepEqual(posts, [{ answers: ['one', 'two', 'three'] }]);
  await context.close();
});

test('carousel: context shows the named transcript when speakers are named, else the corrected one', async () => {
  const named = await carousel(200, { ...ASKED, namedTranscript: true });
  const speakers = (page) => page.locator('.slide:not([hidden]) .ctx-line .speaker').allTextContents();
  assert.ok((await speakers(named.page)).some((t) => t.includes('Ann')));
  if (process.env.E2E_SHOTS) { await named.page.emulateMedia({ colorScheme: 'dark' }); await named.page.screenshot({ path: `${process.env.E2E_SHOTS}/named-context.png`, fullPage: true }); }
  await named.context.close();
  const plain = await carousel(200);
  const got = (await speakers(plain.page)).join();
  assert.ok(got.includes('Sanne') && !got.includes('Ann'));
  await plain.context.close();
});

test('carousel: swipe moves, arrow keys in the textarea do not', async () => {
  const { context, page } = await carousel(200);
  const box = await page.locator('.slide:not([hidden]) label').boundingBox();
  await page.mouse.move(box.x + 200, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 100, box.y + 5, { steps: 4 });
  await page.mouse.up();
  await page.locator('#slideLabel', { hasText: 'Question 2 of 3' }).waitFor();
  await page.locator('#answer1').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('#slideLabel'), 'Question 2 of 3');
  await context.close();
});

test('carousel: one snippet per cited line, More around widens it, text stays text', async () => {
  const { context, page } = await carousel(200);
  assert.deepEqual(await labels(page), ['L0004', 'L0005', 'L0006']);
  assert.equal(await page.locator('.slide:not([hidden]) .ctx-line.ref').count(), 1);
  assert.equal(await page.locator('.slide:not([hidden]) .speaker').first().textContent(), 'Ruben');
  assert.equal(await page.locator('.slide:not([hidden]) .q-kind').textContent(), 'Changes the owner');
  assert.equal(await page.locator('.slide:not([hidden]) .q-why').textContent(), 'Psst. It matters.');
  assert.equal(await page.locator('.slide:not([hidden]) .ctx-box').getAttribute('aria-label'), 'Transcript lines');
  assert.ok(await page.locator('.slide:not([hidden]) .ctx-box').evaluate((el) => parseFloat(getComputedStyle(el).maxHeight) > 0));
  await page.getByRole('button', { name: 'More around L0005' }).click();
  assert.equal((await labels(page)).length, 9);
  await context.close();
});

test('carousel: Ctrl+Enter goes to the next question and saves on the last', async () => {
  const { context, page, posts } = await carousel(200);
  await page.locator('#answer0').fill('one');
  await page.keyboard.press('Control+Enter');
  await page.locator('#slideLabel', { hasText: 'Question 2 of 3' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'answer1');
  if (process.env.E2E_SHOTS) { await page.emulateMedia({ colorScheme: 'dark' }); await page.screenshot({ path: `${process.env.E2E_SHOTS}/q2-focus-390-dark.png` }); await page.emulateMedia({ colorScheme: 'light' }); }
  await page.keyboard.type('hi');
  assert.equal(await page.inputValue('#answer1'), 'hi');
  await page.keyboard.press('Control+Enter');
  await page.locator('#slideLabel', { hasText: 'Question 3 of 3' }).waitFor();
  await page.locator('#answer2').focus();
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.getElementById('answersStatus') !== null);
  while (!posts.length) await page.waitForTimeout(50);
  assert.deepEqual(posts, [{ answers: ['one', 'hi', null] }]);
  await context.close();
});

test('carousel: ArrowRight moves only after the textarea loses focus', async () => {
  const { context, page } = await carousel(200);
  await page.locator('#answer0').focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('#slideLabel'), 'Question 1 of 3');
  await page.locator('#answer0').blur();
  await page.keyboard.press('ArrowRight');
  await page.locator('#slideLabel', { hasText: 'Question 2 of 3' }).waitFor();
  await context.close();
});

test('carousel: a failed transcript fetch still shows the context, without More around', async () => {
  const { context, page } = await carousel(500);
  await page.locator('.slide:not([hidden]) .ctx-line').getByText('from questions').waitFor();
  assert.equal(await page.getByRole('button', { name: /More around/ }).count(), 0);
  await context.close();
});

test('Skip all sends only nulls', async () => {
  const { context, page } = await signedIn();
  const posts = [];
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: ASKED }));
  await page.route('**/api/recordings/q1/questions', (route) => route.fulfill({ json: QUESTIONS }));
  await page.route('**/api/recordings/q1/answers', (route) => { posts.push(route.request().postDataJSON()); route.fulfill({ status: 500, body: '' }); });
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('button', { name: 'Skip all' }).click();
  await page.getByText('The answers were not saved. Try again.').waitFor();
  assert.deepEqual(posts, [{ answers: [null, null] }]);
  await context.close();
});

test('Done with an output offers the download and Copy output; without one it offers Write output', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  let current = { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: true, output: true } };
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/q1/artifacts/output.md', (route) => route.fulfill({ body: '# Summary', contentType: 'text/markdown' }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=q1`);
  assert.match(await page.getByRole('link', { name: 'Download output' }).getAttribute('href'), /output\.md$/);
  assert.equal(await page.getByRole('button', { name: 'Write output' }).isVisible(), false);
  await page.getByRole('button', { name: 'Copy output' }).click();
  await page.getByText('Copied.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/q-2-output.png`, fullPage: true });
  current = { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: false, output: false } };
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('button', { name: 'Write output' }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Download output' }).isVisible(), false);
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
  assert.equal(await page.getAttribute('#steps', 'aria-label'), 'Step 2 of 5');
  assert.equal(await page.locator('#steps li.on').count(), 2);
  assert.equal(await page.locator('#files').isVisible(), false);
  await context.close();
});

test('status card: AwaitingAnswers', async () => {
  const { context, page } = await view({});
  await page.locator('#answer1').waitFor({ state: 'attached' }); // the list fills after the heading shows
  const c = await cls(page, 'pipeline');
  assert.ok(c.includes('tone-attn') && !c.includes('is-busy'));
  await page.locator('.slide').nth(1).waitFor({ state: 'attached' });
  assert.equal(await page.textContent('#questionCount'), '2');
  assert.equal(await page.locator('.slide').count(), 2);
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
  assert.equal(await page.textContent('#state'), 'Drafting the memo');
  assert.doesNotMatch(await page.textContent('#tattle'), /who said what|promised/);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/writing-line.png`, fullPage: true });
  await context.close();
});

test('status card: Done with all artifacts, then without an output', async () => {
  const { context, page } = await view({ state: 'Done', artifacts: { raw: true, corrected: true, output: true } });
  assert.ok((await cls(page, 'pipeline')).includes('tone-ok'));
  assert.equal(await page.locator('#steps li.on').count(), 5);
  assert.equal(await page.textContent('#filesHeading'), 'The tattle');
  for (const n of ['Download output', 'Download corrected transcript', 'Download raw transcript']) assert.equal(await page.getByRole('link', { name: n }).isVisible(), true);
  assert.deepEqual(await page.locator('.files .n:visible').allTextContents(), ['3', '2', '1']);
  assert.equal(await page.getByRole('button', { name: 'Copy output' }).isVisible(), true);
  await page.unroute('**/api/recordings/q1');
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, state: 'Done', artifacts: { raw: true, corrected: false, output: false } } }));
  await page.reload();
  await page.getByRole('button', { name: 'Write output' }).waitFor();
  assert.equal(await page.textContent('#filesHeading'), 'Files');
  assert.equal(await page.getByRole('link', { name: 'Download output' }).isVisible(), false);
  await context.close();
});

test('status card: Failed and BlockedAuth', async () => {
  const { context, page } = await view({ state: 'Failed', failureReason: 'speech-auth' });
  assert.ok((await cls(page, 'pipeline')).includes('tone-bad'));
  assert.equal(await page.locator('#steps').isVisible(), false);
  assert.equal(await page.locator('#reason').isVisible(), true);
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

for (const path of ['/settings.html', '/types.html', '/recording.html?id=x']) {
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
  await page.goto(`${base}/recording.html?id=r1`);
  const select = page.locator('select#locales');
  await page.locator('select#locales option[value="en-US,de-DE"]').waitFor({ state: 'attached' });
  assert.equal(await select.inputValue(), 'en-US,de-DE');
  assert.equal(await select.locator('option').count(), 7);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Saved.').waitFor();
  assert.equal(patched.locales, 'en-US,de-DE');
  await select.selectOption('nl-NL,en-US');
  assert.equal(await select.locator('option:checked').textContent(), 'Auto-detect (Dutch or English)');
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
  await input.fill('roo');
  const first = page.locator('.suggest-list [role=option]').first();
  await first.waitFor();
  assert.equal(await first.getAttribute('aria-selected'), 'true');
  assert.equal(await first.locator('b').textContent(), 'Roo');
  assert.equal(await input.getAttribute('aria-activedescendant'), await first.getAttribute('id'));
  assert.ok((await first.boundingBox()).height >= 44);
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

test('Types page: list, add, copy and a refused delete', async () => {
  const { context, page } = await signedIn();
  let types = [{ id: 't1', name: 'Meeting', instructions: '\nSummarise the meeting.\nSecond line' }];
  await page.route('**/api/types**', (route) => {
    const r = route.request();
    if (r.method() === 'POST' && r.url().endsWith('/copy')) { types.push({ id: 't2', name: 'Meeting (copy)', instructions: types[0].instructions }); return route.fulfill({ status: 201, json: types[1] }); }
    if (r.method() === 'POST') { types.push({ id: 't3', ...r.postDataJSON() }); return route.fulfill({ status: 201, json: types.at(-1) }); }
    if (r.method() === 'DELETE') return route.fulfill({ status: 409, json: { error: 'in-use', recordings: 2 } });
    return route.fulfill({ json: types });
  });
  await page.goto(`${base}/types.html`);
  await page.getByRole('heading', { name: 'Meeting', exact: true }).waitFor();
  await page.getByText('Summarise the meeting.').waitFor();
  await page.getByRole('button', { name: 'Add type' }).click();
  await page.fill('#f-name', 'Interview');
  await page.fill('#f-instr', 'Questions asked');
  await page.fill('#f-status', 'Drafting the memo');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/types-status-line.png`, fullPage: true });
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('heading', { name: 'Interview' }).waitFor();
  await page.getByRole('button', { name: 'Copy' }).first().click();
  await page.getByRole('heading', { name: 'Meeting (copy)' }).waitFor();
  page.once('dialog', (d) => { assert.equal(d.message(), 'Delete Meeting?'); d.accept(); });
  await page.getByRole('button', { name: 'Delete' }).first().click();
  await page.getByText('Used by 2 waiting recordings').waitFor();
  await context.close();
});

test('Settings links to the Types page', async () => {
  const { context, page } = await signedIn();
  await page.goto(`${base}/settings.html`);
  assert.equal(await page.getByRole('link', { name: 'Manage output types' }).getAttribute('href'), '/types.html');
  await context.close();
});

test('the Types form stops the name at 60 characters, as the API does', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/types.html`);
  await page.getByRole('button', { name: 'Add type' }).click();
  await page.locator('#f-name').pressSequentially('n'.repeat(70));
  assert.equal((await page.inputValue('#f-name')).length, 60);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/types-name-limit.png`, fullPage: true });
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
  await page.locator('#startType option').nth(1).waitFor({ state: 'attached' });
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/awaiting-type-one-picker.png`, fullPage: true });
  assert.equal(await page.locator('#typeRow').isVisible(), false); // one type picker, not two
  await page.selectOption('#startType', 'T2');
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('Queued').first().waitFor();
  assert.deepEqual(patches, [{ typeId: 'T2' }]);
  assert.equal(await page.locator('#startRow').isVisible(), false);
  assert.equal(await page.locator('#typeRow').isVisible(), true);
  await context.close();
});

test('Done with outputOutdated shows Write output again and typeDeleted shows its text', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: { ...ASKED, state: 'Done', outputOutdated: true, typeDeleted: true, typeId: 'GONE', artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByRole('button', { name: 'Write output again' }).waitFor();
  await page.getByText('Type deleted, the output keeps its text.').waitFor();
  await page.getByRole('link', { name: 'Download output' }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-write-output-again.png`, fullPage: true });
  await context.close();
});

test('Done with names: two transcript links, Match speakers again reopens, the outdated notice shows', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 900 });
  const DONE = { ...ASKED, state: 'Done', namedTranscript: true, speakersDone: true, outputOutdated: true, artifacts: { raw: true, corrected: true, summary: true } };
  let current = DONE, reopened = 0;
  await page.route('**/api/recordings/q1', (route) => route.fulfill({ json: current }));
  await page.route('**/api/recordings/q1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.route('**/api/recordings/q1/speakers/reopen', (route) => { reopened++; current = { ...DONE, state: 'AwaitingSpeakers', speakersDone: false }; route.fulfill({ status: 202 }); });
  await page.goto(`${base}/recording.html?id=q1`);
  assert.match(await page.getByRole('link', { name: 'Download corrected transcript with names' }).getAttribute('href'), /\/artifacts\/transcript\.named\.txt$/);
  assert.match(await page.getByRole('link', { name: 'Download corrected transcript', exact: true }).getAttribute('href'), /\/artifacts\/transcript\.corrected\.txt$/);
  assert.deepEqual(await page.locator('.files li:not(:has(> [hidden])) .n').allTextContents(), ['3', '2', '1']); // no output yet
  await page.getByText('The output is outdated').waitFor();
  await page.getByRole('button', { name: 'Write output again' }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/done-named-transcript.png`, fullPage: true });
  await page.getByRole('button', { name: 'Match speakers again' }).click();
  await page.getByText('Waiting for speaker names').first().waitFor();
  assert.equal(reopened, 1);
  assert.equal(await page.getByRole('button', { name: 'Match speakers again' }).isVisible(), false);
  current = { ...DONE, namedTranscript: false, speakersDone: false, outputOutdated: false };
  await page.reload();
  assert.equal(await page.getByRole('link', { name: 'Download corrected transcript with names' }).isVisible(), false);
  assert.match(await page.getByRole('link', { name: 'Download corrected transcript', exact: true }).getAttribute('href'), /transcript\.corrected\.txt$/);
  await context.close();
});

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
const liveSocket = async (page) => {
  let ws;
  await page.routeWebSocket('**/api/live', (route) => { ws = route; });
  return async (message) => { while (!ws) await sleep(50); ws.send(JSON.stringify(message)); };
};

test('Save of a new attendee on a Done recording says so, and the live update shows the Speakers section', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 900 }, colorScheme: 'dark' });
  let rec = { id: 'ds1', state: 'Done', title: 'Weekly sync', attendees: [], tags: [], locales: 'nl-NL', speakersCanStart: false, artifacts: { raw: true, corrected: true, output: true } };
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [] } }));
  await page.route('**/api/recordings/ds1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.route('**/api/recordings/ds1/speakers', (route) => route.fulfill({ json: SPEAKERS }));
  await page.route('**/api/recordings/ds1', (route) => {
    if (route.request().method() === 'PATCH') { rec = { ...rec, state: 'Queued', attendees: route.request().postDataJSON().attendees }; return route.fulfill({ json: rec }); }
    return route.fulfill({ json: rec });
  });
  const send = await liveSocket(page);
  await page.goto(`${base}/recording.html?id=ds1`);
  await page.getByText('Done', { exact: true }).first().waitFor();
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
  assert.equal(await page.getByRole('button', { name: 'Match speakers again' }).count(), 0);
  await page.getByRole('button', { name: 'Match speakers', exact: true }).click();
  await page.getByText('Queued', { exact: true }).first().waitFor();
  assert.equal(started, 1);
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
  await page.getByText('Transcribing', { exact: true }).waitFor();
  await sleep(500); // let the first list requests settle: a request can reach page.route more than once
  const first = loads;
  await send({ type: 'state', id: 'h1', state: 'Correcting', step: 3 });
  await page.getByText('Correcting', { exact: true }).waitFor();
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
  await page.getByRole('button', { name: 'Delete recording' }).click();
  await page.getByText('Delete "Weekly sync"? The audio, the transcript and the output are removed. This cannot be undone.').waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/delete-1-confirm.png`, fullPage: true });
  await page.getByRole('button', { name: 'Cancel' }).click();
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
const titles = (page) => page.locator('.row-title').allInnerTexts();

test('the filter panel filters, sorts, keeps the query in the URL and clears', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByLabel('Failed').check();
  assert.deepEqual(await titles(page), ['Alpha']);
  assert.equal(new URL(page.url()).search, '?status=failed');
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  assert.deepEqual(await titles(page), ['Alpha']);
  assert.equal(await page.getByLabel('Failed').isChecked(), true);
  await shot(page, 'filters-open');
  const [first, second] = await Promise.all(['#st-needs', '#st-working'].map((id) => page.locator(id).evaluate((e) => e.getBoundingClientRect().top)));
  assert.ok(second - first <= 48, `status rows are ${second - first} px apart`);
  await page.getByRole('link', { name: 'Clear filters' }).click();
  assert.equal(await page.locator('#recordings li').count(), 3);
  assert.equal(new URL(page.url()).search, '');
  await page.selectOption('#sort', 'title');
  assert.deepEqual(await titles(page), ['Alpha', 'Bravo', 'Charlie']);
  assert.equal(new URL(page.url()).search, '?sort=title');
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
  assert.equal(new URL(page.url()).search, '?status=done');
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
  assert.deepEqual(await page.locator('#tagFacet label').allInnerTexts(), ['vertimart (2)', '<b>x</b> (1)', 'sales (1)', 'weekly (1)']);
  assert.equal(await page.locator('#tagFacet b').count(), 0);
  assert.deepEqual(await page.locator('#attendeeFacet label').allInnerTexts(), ['ann (2)', 'Bob (1)']);
  await page.getByLabel('vertimart (2)').check();
  await page.getByLabel('weekly (1)').check();
  assert.deepEqual(await titles(page), ['One']);
  assert.equal(new URL(page.url()).search, '?tag=vertimart&tag=weekly');
  await page.getByLabel('weekly (1)').uncheck();
  await page.getByLabel('ann (2)').check();
  assert.deepEqual(await titles(page), ['Two', 'One']);
  await shot(page, 'filters-facets');
  await page.goto(`${base}/?tag=gone`);
  await page.locator('#noMatch').waitFor({ state: 'visible' });
  assert.equal(await page.getByLabel('gone (0)').isChecked(), true);
  await context.close();
});

test('a facet with more than 8 entries shows 8 and Show all', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, [{ id: 't1', title: 'Many', state: 'Done', uploadedAt: '2026-12-01T10:00:00Z', tags: Array.from({ length: 10 }, (_, i) => `tag${i}`) }]);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.locator('#tagFacet label').count(), 8);
  await page.getByRole('button', { name: 'Show all' }).click();
  assert.equal(await page.locator('#tagFacet label').count(), 10);
  assert.equal(await page.getByRole('button', { name: 'Show all' }).count(), 0);
  await context.close();
});

test('the filter panel collapses and remembers it', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByRole('button', { name: 'Filters' }).click();
  assert.equal(await page.locator('#filtersBody').isVisible(), false);
  assert.equal(await page.getByRole('button', { name: 'Filters' }).getAttribute('aria-expanded'), 'false');
  await shot(page, 'filters-collapsed');
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.locator('#filtersBody').isVisible(), false);
  await context.close();
});

test('on a phone the filter panel is a drawer behind a Filter button', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  const button = page.locator('#filterButton');
  await page.locator('#filters').waitFor({ state: 'hidden' });
  assert.equal(await button.textContent(), 'Filter');
  await shot(page, 'filter-drawer-closed');
  await button.click();
  await page.locator('#filters').waitFor({ state: 'visible' });
  await page.getByLabel('Done').check();
  assert.deepEqual(await titles(page), ['Charlie']);
  await shot(page, 'filter-drawer-open');
  await page.keyboard.press('Escape');
  await page.locator('#filters').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'filterButton');
  assert.equal(await button.textContent(), 'Filter · 1');
  await button.click();
  await page.mouse.click(380, 400);
  await page.locator('#filters').waitFor({ state: 'hidden' });
  await button.click();
  await page.getByRole('button', { name: 'Close' }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'filterButton');
  await context.close();
});

test('on a wide screen the Filter button is hidden and the side panel shows', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.locator('#filterButton').isVisible(), false);
  assert.equal(await page.locator('#filters').isVisible(), true);
  await context.close();
});

test('an empty result shows the no-match line, and a live change re-applies the filter', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 } });
  await list(page, FILTER_ROWS);
  const send = await liveSocket(page);
  await page.goto(`${base}/?status=done`);
  await page.locator('#recordings li').first().waitFor();
  await page.getByLabel('Done').uncheck();
  await page.getByLabel('Needs you', { exact: true }).check();
  assert.deepEqual(await titles(page), ['Bravo']);
  await send({ type: 'state', id: 'f-type', state: 'Queued', step: 1 });
  await page.getByText('No recordings match these filters.').waitFor();
  assert.equal(await page.locator('#recordings li').count(), 0);
  assert.equal(await page.locator('#empty').isVisible(), false);
  await page.locator('#noMatch').getByRole('link', { name: 'Clear filters' }).click();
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
  await page.locator('#labelTitle', { hasText: 'Speaker 1 of 2' }).waitFor();
  return { context, page, posts };
};

test('speaker excerpt play button requests the clip, waits, then plays', async () => {
  const { context, page, posts } = await clipPage(202);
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

test('Play voice is the first control, plays a cut sample at once and is hidden without a sample', async () => {
  const { context, page, posts } = await clipPage(200);
  const voice = page.getByRole('button', { name: 'Play voice of Guest-1' });
  assert.equal(await voice.innerText(), 'Play voice');
  assert.equal(await page.locator('.slide:not([hidden]) button, .slide:not([hidden]) select').first().getAttribute('aria-label'), 'Play voice of Guest-1');
  if (process.env.E2E_SHOTS) {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/voice-phone-dark.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/voice-1280-light.png`, fullPage: true });
  }
  await voice.click();
  await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
  assert.deepEqual(posts, [{ purpose: 'speakers', line: 3 }]);
  assert.match(await page.evaluate(() => window.__played), /\/clips\/speakers\/3$/);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.locator('#labelTitle', { hasText: 'Speaker 2 of 2' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /Play voice/ }).count(), 0);
  await context.close();
});

const sampleStops = async (leave, postStatus = 200) => {
  const { context, page } = await clipPage(postStatus);
  const voice = page.getByRole('button', { name: 'Play voice of Guest-1' });
  await voice.click();
  if (postStatus === 200) await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
  const before = await page.evaluate(() => window.__pauses);
  const shot = (n) => process.env.E2E_SHOTS && leave.name === 'next' && page.screenshot({ path: `${process.env.E2E_SHOTS}/p439-${n}.png` });
  await shot(1);
  await leave(page);
  await shot(2);
  assert.ok(await page.evaluate(() => window.__pauses) > before, 'the audio is paused');
  return { context, page, voice };
};

for (const [name, leave] of [
  ['Next', function next(page) { return page.getByRole('button', { name: 'Next', exact: true }).click(); }],
  ['Ctrl+Enter', async (page) => { await page.locator('.slide:not([hidden]) select').focus(); await page.keyboard.press('Control+Enter'); }],
]) {
  test(`the voice sample stops and rests on ${name}`, async () => {
    const { context, page, voice } = await sampleStops(leave);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    if (process.env.E2E_SHOTS && name === 'Next') await page.screenshot({ path: `${process.env.E2E_SHOTS}/p439-3.png` });
    assert.equal(await voice.innerText(), 'Play voice');
    assert.equal(await voice.getAttribute('aria-busy'), null);
    await context.close();
  });
}

test('the voice sample stops on Skip and Save before the request goes out', async () => {
  for (const label of ['Skip', 'Save names and finish']) {
    const { context, page } = await clipPage(200);
    let paused = null;
    await page.route('**/api/recordings/s1/speakers/**', (route) => { page.evaluate(() => window.__pauses).then((n) => { paused = n; route.abort(); }); });
    await page.route('**/api/recordings/s1/speakers', (route) => (route.request().method() === 'GET' ? route.fallback() : page.evaluate(() => window.__pauses).then((n) => { paused = n; route.abort(); })));
    await page.getByRole('button', { name: 'Play voice of Guest-1' }).click();
    await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
    const before = await page.evaluate(() => window.__pauses);
    if (label !== 'Skip') await page.getByRole('button', { name: 'Next', exact: true }).click();
    const mid = await page.evaluate(() => window.__pauses);
    await page.getByRole('button', { name: label, exact: true }).click();
    await page.getByText('The names were not saved.').waitFor();
    assert.ok(paused > (label === 'Skip' ? before : mid - 1), `${label}: paused before the request`);
    await context.close();
  }
});

test('a sample that still loads does not start after Next', async () => {
  const { context, page } = await clipPage(202);
  await page.getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.locator('.play[aria-busy="true"]').waitFor();
  await page.evaluate(() => { window.__played = null; });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.waitForTimeout(1800);
  assert.equal(await page.evaluate(() => window.__played), null);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Play voice of Guest-1' }).innerText(), 'Play voice');
  await context.close();
});

test('changing the attendee does not stop the voice sample', async () => {
  const { context, page } = await clipPage(200);
  await page.getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
  const before = await page.evaluate(() => window.__pauses);
  await page.locator('.slide:not([hidden]) select').selectOption('Bob');
  assert.equal(await page.evaluate(() => window.__pauses), before);
  await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
  await context.close();
});

test('a 409 on the clip request hides the play buttons', async () => {
  const { context, page } = await clipPage(409);
  await page.getByRole('button', { name: 'Play line 2' }).click();
  await page.locator('.play').first().waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.play:visible').count(), 0);
  await context.close();
});

test('AwaitingSpeakers shows the carousel and calls the speakers API', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 390, height: 800 });
  const posts = [];
  await page.route('**/api/recordings/s1', (route) => route.fulfill({ json: SPEAKING }));
  await page.route('**/api/recordings/s1/speakers', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: SPEAKERS });
    posts.push(['names', route.request().postDataJSON()]);
    route.fulfill({ status: 200, body: '' });
  });
  await page.route('**/api/recordings/s1/speakers/excerpts?**', (route) => route.fulfill({ json: { excerpts: [ex(9)], hasMore: false } }));
  await page.route('**/api/recordings/s1/speakers/ask', (route) => { posts.push(['ask', route.request().postDataJSON()]); route.fulfill({ status: 202, body: '' }); });
  await page.route('**/api/recordings/s1/speakers/skip', (route) => { posts.push(['skip']); route.fulfill({ status: 200, body: '' }); });
  await page.goto(`${base}/recording.html?id=s1`);
  await page.locator('#labelTitle', { hasText: 'Speaker 1 of 2' }).waitFor();
  assert.equal(await page.locator('#labelDots .dot').count(), 2);
  assert.equal(await page.getByLabel('Who is Guest-1?').inputValue(), 'Ann');
  assert.equal(await page.getByText('Greets the team').isVisible(), false, 'reason hidden until the info button opens it');
  await page.getByRole('button', { name: 'Why Claude chose this name for Guest-1' }).click();
  await page.getByText('Greets the team').waitFor();
  const [ib, tb] = await Promise.all([page.locator('.slide:not([hidden]) .info').boundingBox(), page.locator('#tip-who-0').boundingBox()]);
  assert.ok(Math.abs(tb.y - (ib.y + ib.height)) < 40 && tb.x < ib.x + 300, 'popover next to its button');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#labelList b').count(), 0, 'text only');
  assert.equal(await page.locator('.ctx-line.ref').first().innerText().then((t) => t.includes('said <b>2</b>')), true);
  await page.getByText('Excerpt 1 of 2').waitFor();
  await page.getByRole('button', { name: 'Next excerpt' }).click();
  await page.getByText('Excerpt 2 of 2').waitFor();
  assert.equal(await page.locator('.slide:not([hidden]) .pager .count').innerText(), '2 / 2');
  await page.getByRole('button', { name: 'More excerpts' }).click();
  await page.getByText('Excerpt 2 of 3').waitFor();
  assert.equal(await page.locator('.slide:not([hidden]) .pager .count').innerText(), '2 / 3', 'total grows after More');
  const [sel, askBox] = await Promise.all([page.locator('.slide:not([hidden]) select').boundingBox(), page.getByRole('button', { name: 'Ask Claude again' }).boundingBox()]);
  assert.ok(Math.abs(sel.y - askBox.y) < 8 && askBox.width === 44 && askBox.height === 44, 'select and Ask share one row');
  await page.getByRole('button', { name: 'Ask Claude again' }).click();
  await page.getByRole('button', { name: 'Asking Claude…' }).waitFor();
  assert.equal(await page.locator('#speakersStatus').innerText(), 'Asking Claude…');
  assert.equal(await page.evaluate(() => { const s = document.querySelector('.slide:not([hidden])'); const w = s.getBoundingClientRect().width; return [...s.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().width > w + 1).length; }), 0, 'nothing wider than the card');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.locator('#labelTitle', { hasText: 'Speaker 2 of 2' }).waitFor();
  assert.equal(await page.locator('#labelDots .dot.done').count(), 2, 'Next confirms speaker 1; speaker 2 is saved');
  assert.equal(await page.getByLabel('Who is Guest-2?').inputValue(), 'Bob');
  assert.equal(posts.filter((p) => p[0] === 'names').length, 0, 'nothing sent before the last slide');
  await page.getByRole('button', { name: 'Save names and finish' }).click();
  await page.getByRole('button', { name: 'Skip' }).click();
  await page.waitForFunction(() => document.getElementById('skipNames') && !document.getElementById('skipNames').disabled);
  assert.deepEqual(posts, [['ask', { label: 'Guest-1', lines: [2, 5, 9] }], ['names', { names: { 'Guest-1': 'Ann', 'Guest-2': 'Bob' } }], ['skip']]);
  await context.close();
});

test('Speakers: choosing A on slide 1 pre-selects B on slide 2; keys and Ctrl+Enter', async () => {
  const { context, page } = await signedIn();
  const posts = [];
  const labels = ['Guest-1', 'Guest-2', 'Guest-3'].map((label) => ({ label, proposal: { attendee: 'Ann', reason: 'r ' + label }, saved: null, excerpts: [], hasMore: false }));
  await page.route('**/api/recordings/s1', (route) => route.fulfill({ json: SPEAKING }));
  await page.route('**/api/recordings/s1/speakers', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { attendees: ['Ann', 'Bob'], asking: null, labels } });
    posts.push(route.request().postDataJSON());
    route.fulfill({ status: 200, body: '' });
  });
  await page.goto(`${base}/recording.html?id=s1`);
  await page.locator('#labelTitle', { hasText: 'Speaker 1 of 3' }).waitFor();
  await page.getByLabel('Who is Guest-1?').focus();
  await page.keyboard.press('ArrowRight'); // the select takes the key: it picks Bob, the slide stays
  await page.locator('#labelTitle', { hasText: 'Speaker 1 of 3' }).waitFor();
  assert.equal(await page.getByLabel('Who is Guest-1?').inputValue(), 'Bob');
  await page.getByLabel('Who is Guest-1?').selectOption('Ann');
  await page.keyboard.press('Control+Enter');
  await page.locator('#labelTitle', { hasText: 'Speaker 2 of 3' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), await page.getByLabel('Who is Guest-2?').getAttribute('id'));
  assert.equal(await page.getByLabel('Who is Guest-2?').inputValue(), 'Bob');
  assert.equal(await page.getByLabel('Who is Guest-3?', { includeHidden: true }).inputValue(), 'Ann');
  await page.keyboard.press('Control+Enter');
  await page.locator('#labelTitle', { hasText: 'Speaker 3 of 3' }).waitFor();
  await page.getByRole('button', { name: 'Save names and finish' }).waitFor();
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.getElementById('saveNames'));
  await page.waitForTimeout(300);
  assert.deepEqual(posts, [{ names: { 'Guest-1': 'Ann', 'Guest-2': 'Bob', 'Guest-3': 'Ann' } }]);
  await context.close();
});

test('Files card numbers all four links, the most refined file first', async () => {
  const { context, page } = await signedIn();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('**/api/recordings/f1', (route) => route.fulfill({ json: { id: 'f1', title: 'Weekly sync', state: 'Done', namedTranscript: true, speakersDone: true, artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/f1/corrections', (route) => route.fulfill({ json: { changes: [], skipped: [] } }));
  await page.goto(`${base}/recording.html?id=f1`);
  await page.getByRole('link', { name: 'Download output' }).waitFor();
  assert.deepEqual(await page.locator('.files li a:visible').allInnerTexts(), ['4\nDownload output', '3\nDownload corrected transcript with names', '2\nDownload corrected transcript', '1\nDownload raw transcript']);
  assert.equal(await page.locator('.files .n').first().getAttribute('aria-hidden'), 'true');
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

test('the needs-you button clears the filters and cycles through the recordings that need you', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  await list(page, [...NEEDS_ROWS, ...FILLER]);
  await page.goto(`${base}/?tag=x`);
  const button = page.locator('#needs');
  await button.waitFor();
  assert.equal(await button.innerText(), '3');
  assert.equal(await button.getAttribute('aria-label'), 'Go to the next recording that needs you. 3 need you.');
  const box = await button.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, `${box.width}x${box.height}`);
  await page.goto(`${base}/?tag=x`);
  await button.waitFor();
  assert.deepEqual(await titles(page), ['Done two', 'Done one', 'Need two', 'Need one']);
  const seen = [];
  for (const expected of ['Need three', 'Need two', 'Need one', 'Need three']) {
    await button.click();
    seen.push(await button.innerText());
    assert.equal(new URL(page.url()).search, '');
    assert.equal(await page.evaluate(() => document.activeElement.querySelector('.row-title').textContent), expected);
    await page.waitForFunction(() => document.querySelector('.row.flash'));
    await sleep(150);
    const gap = await page.evaluate(() => {
      const row = document.activeElement.getBoundingClientRect();
      const head = document.activeElement.closest('.group').querySelector('.day-head').getBoundingClientRect();
      return row.top - head.bottom;
    });
    assert.ok(Math.abs(gap) <= 4, `${expected} is ${gap} px under its label`);
  }
  assert.deepEqual(seen, ['1/3', '2/3', '3/3', '1/3']);
  await context.close();
});

test('the needs-you button is hidden without a recording that needs you', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await list(page, NEEDS_ROWS.filter((r) => r.state === 'Done'));
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.locator('#needs').isVisible(), false);
  await context.close();
});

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
  assert.equal(new URL(page.url()).search, '?period=2026-w50');
  const check = async () => {
    assert.deepEqual(await titles(page), ['Inside']);
    assert.equal(await page.locator('.day-head').count(), 0);
    assert.match(await page.locator('#periodText').innerText(), /^Week 50 · 7 to 13 /);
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
  assert.equal(new URL(page.url()).search, '');
  await context.close();
});

test('settings attendees: rename, merge note, delete with confirm, and filter', async () => {
  const { context, page } = await signedIn();
  let attendees = [{ value: 'piet', count: 3 }, { value: 'Anna', count: 4 }, { value: 'Bob', count: 1 }];
  const posts = [];
  await page.route('**/api/settings/**', (route) => route.fulfill({ status: 404 }));
  await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [] } }));
  await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees } }));
  await page.route('**/api/attendees/*', (route) => {
    const body = route.request().postDataJSON();
    posts.push({ url: route.request().url().split('/').pop(), body });
    if (body.to) attendees = attendees.map((a) => (a.value === body.from ? { ...a, value: body.to } : a));
    else attendees = attendees.filter((a) => a.value !== body.value);
    return route.fulfill({ json: { changed: 3 } });
  });
  page.on('dialog', () => assert.fail('no window.confirm'));
  await page.goto(`${base}/settings.html`);
  const row = (name) => page.locator('#labels li', { hasText: name });
  await row('piet').waitFor();
  assert.match(await row('piet').innerText(), /in 3 recordings/);
  await row('piet').getByRole('button', { name: 'Rename piet' }).click();
  await page.locator('#labels li form input').fill('anna');
  assert.equal(await page.locator('#labels li form button[type=submit]').innerText(), 'Merge');
  assert.match(await page.locator('#labels li form').innerText(), /become one/);
  await page.locator('#labels li form input').fill('Piet');
  await page.locator('#labels li form button[type=submit]').click();
  await row('Piet').waitFor();
  assert.deepEqual(posts[0], { url: 'rename', body: { from: 'piet', to: 'Piet' } });
  assert.equal(await page.locator('#attendees-status').innerText(), 'Renamed in 3 recordings.');
  await row('Bob').getByRole('button', { name: 'Remove Bob' }).click();
  assert.match(await row('Bob').innerText(), /Remove Bob from 1 recording\?/);
  await row('Bob').getByRole('button', { name: 'Remove', exact: true }).click();
  await row('Bob').waitFor({ state: 'detached' });
  assert.deepEqual(posts[1], { url: 'delete', body: { value: 'Bob' } });
  await page.locator('#attendees-filter').fill('an');
  assert.equal(await page.locator('#labels li').count(), 1);
  await context.close();
});

test('settings labels: rename row shows Merge on a phone, delete confirm shows on desktop', async () => {
  const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
  const open = async (colorScheme, viewport) => {
    const { context, page } = await signedIn({ colorScheme, viewport });
    await page.route('**/api/settings/**', (route) => route.fulfill({ status: 404 }));
    await page.route('**/api/attendees', (route) => route.fulfill({ json: { attendees: [{ value: 'piet', count: 3 }, { value: 'Anna', count: 4 }, { value: 'Bob', count: 1 }] } }));
    await page.route('**/api/tags', (route) => route.fulfill({ json: { tags: [{ value: 'budget', count: 7 }, { value: 'planning', count: 2 }, { value: 'retro', count: 5 }] } }));
    await page.goto(`${base}/settings.html`);
    await page.locator('#labels li').first().waitFor();
    return { context, page };
  };
  const phone = await open('dark', { width: 390, height: 844 });
  await phone.page.getByRole('button', { name: 'Rename piet' }).click();
  await phone.page.locator('#labels li form input').fill('anna');
  assert.equal(await phone.page.locator('#labels li form button[type=submit]').innerText(), 'Merge');
  const y = (sel) => phone.page.locator(sel).first().evaluate((e) => e.getBoundingClientRect().top);
  await phone.page.getByRole('button', { name: 'Rename Bob' }).waitFor();
  assert.ok(Math.abs((await y('[aria-label="Rename Bob"]')) - (await y('[aria-label="Remove Bob"]'))) < 4, 'pencil and remove share a line');
  await shot(phone.page, 'attendees-rename-merge-390-dark');
  assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
  await phone.context.close();
  const desk = await open('light', { width: 1280, height: 900 });
  await desk.page.getByRole('button', { name: 'Remove retro' }).click();
  assert.match(await desk.page.locator('#labels li', { hasText: 'Remove retro' }).innerText(), /Remove retro from 5 recordings\?/);
  await shot(desk.page, 'tags-delete-confirm-1280-light');
  await desk.context.close();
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

test('Make HTML page: POST, pending, then Download HTML; failed shows the reason; 409 hides the button', async () => {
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
  await page.getByRole('button', { name: 'Make HTML page', exact: true }).click();
  const wait = page.getByRole('button', { name: 'Making the HTML page…' });
  await wait.waitFor();
  assert.equal(await wait.isDisabled(), true);
  assert.equal(posts, 1);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/html-pending.png`, fullPage: true });
  current = { ...current, outputHtml: 'ready' };
  const link = page.getByRole('link', { name: 'Download HTML' });
  await link.waitFor({ timeout: 40000 }); // the poll (30 s while the live socket is open) picks the change up
  assert.match(await link.getAttribute('href'), /\/artifacts\/output\.html$/);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/html-ready.png`, fullPage: true });
  current = { ...current, outputHtml: 'failed', outputHtmlReason: 'claude-auth' };
  await page.goto(`${base}/recording.html?id=q1`);
  await page.getByText('The Claude token was rejected').waitFor();
  conflict = true;
  await page.getByRole('button', { name: 'Make HTML page again' }).click();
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

test('select two rows, add a tag and an attendee in one dialog; old labels stay, the third is untouched', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  const { db } = await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  assert.equal(await page.locator('#bulkAdd').isDisabled(), true);
  await page.getByText('Alpha').click();
  await page.getByText('Beta').click();
  assert.equal(await page.locator('#bulkCount').innerText(), '2 selected');
  await page.locator('#bulkAdd').click();
  await page.locator('#bulk-tags').fill('project');
  await page.locator('#bulk-attendees').fill('jan, Piet');
  await page.getByRole('button', { name: 'Add to 2 recordings' }).click();
  await page.getByText('Added to 2 recordings.').waitFor();
  assert.deepEqual(db.a.tags, ['old', 'project']);
  assert.deepEqual(db.a.attendees, ['Jan', 'Piet']);
  assert.deepEqual(db.b.attendees, ['jan', 'Piet']);
  assert.deepEqual(db.c.tags, []);
  assert.equal(await page.locator('#bulkCount').innerText(), '2 selected', 'the selection stays');
  await shot(page, 'bulk-phone');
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
  await page.locator('#selectButton').click();
  for (const t of ['Alpha', 'Beta', 'Queued one']) await page.getByText(t).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#bulkDownload').click()]);
  assert.equal(download.suggestedFilename(), 'Tatl outputs 2026-12-17.zip');
  assert.deepEqual(new URL(download.url()).searchParams.getAll('id').sort(), ['a', 'b']);
  await page.getByText('Downloading 2 outputs. 1 has no output yet.').waitFor();
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected', 'the selection stays');
  await shot(page, 'download-1280');
  await context.close();
});

test('Download: one Done row gives the .md file; only a Queued row disables the button', async () => {
  const { context, page } = await signedIn({ viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  await downloadRoutes(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.getByText('Queued one').click();
  assert.equal(await page.locator('#bulkDownload').isDisabled(), true);
  await page.getByText('Queued one').click();
  await page.getByText('Alpha').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#bulkDownload').click()]);
  assert.equal(download.suggestedFilename(), 'x.md');
  await page.getByText('Downloading 1 output.').waitFor();
  const boxes = await page.locator('#bulkBar button').evaluateAll((bs) => bs.map((b) => { const r = b.getBoundingClientRect(); return { top: Math.round(r.top), w: r.width, h: r.height, right: r.right }; }));
  assert.equal(new Set(boxes.map((b) => b.top)).size, 1, 'one row');
  for (const b of boxes) { assert.ok(b.h >= 44 && b.w >= 44, 'touch target'); assert.ok(b.right <= 360); }
  await shot(page, 'download-360-dark');
  await context.close();
});

test('a press on a row in selection mode does not navigate; after Done it does', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1100, height: 800 } }); // a wide screen opens the pane instead
  await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.getByText('Alpha').click();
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
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.getByText('Alpha').click();
  assert.equal(new URL(page.url()).search, '');
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  await context.close();
});

test('bulk add on two Done recordings with unknown speakers: the dialog says so and both rows turn to Needs you', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
  const { db } = await bulkPage(page);
  await page.route('**/api/recordings/speakers-unknown', (route) => route.fulfill({ json: { count: 2 } }));
  const send = await liveSocket(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.locator('li[data-id=b] input').check();
  await page.locator('li[data-id=c] input').check();
  await page.locator('#bulkAdd').click();
  await page.getByText('I will ask who is who in finished recordings with unknown speakers.').waitFor();
  await shot(page, 'bulk-ask-dialog');
  await page.locator('#bulk-attendees-slot input').fill('Ann');
  await page.locator('#bulk-attendees-slot input').press('Enter');
  await page.locator('#bulkSubmit').click();
  await page.waitForFunction(() => !document.getElementById('bulkDialog').open);
  for (const id of ['b', 'c']) { db[id].state = 'AwaitingSpeakers'; await send({ type: 'state', id, state: 'AwaitingSpeakers', step: 4 }); }
  await page.waitForFunction(() => document.querySelectorAll('#recordings .chip').length && [...document.querySelectorAll('li[data-id=b] .chip, li[data-id=c] .chip')].every((c) => c.textContent === 'Needs you'));
  await context.close();
});

test('the bulk dialog has no who-is-who line when no selected recording has unknown speakers', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 800 } });
  await bulkPage(page);
  await page.route('**/api/recordings/speakers-unknown', (route) => route.fulfill({ json: { count: 0 } }));
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.locator('li[data-id=b] input').check();
  await page.locator('#bulkAdd').click();
  await sleep(300);
  assert.equal(await page.locator('#bulkAsk').isHidden(), true);
  await context.close();
});

test('a live state message keeps the checkboxes checked', async () => {
  const { context, page } = await signedIn();
  await bulkPage(page);
  const send = await liveSocket(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.getByText('Beta').click();
  await send({ type: 'state', id: 'a', state: 'Failed', step: 1 });
  await page.locator('#recordings .chip', { hasText: 'Failed' }).waitFor();
  assert.equal(await page.locator('li[data-id=b] input').isChecked(), true);
  assert.equal(await page.locator('#bulkCount').innerText(), '1 selected');
  await context.close();
});

test('keyboard: Space selects, the first Escape closes the dialog, the second ends the mode', async () => {
  const { context, page } = await signedIn();
  await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.locator('li[data-id=a] input').focus();
  await page.keyboard.press('Space');
  assert.equal(await page.locator('li[data-id=a] input').isChecked(), true);
  await page.locator('#bulkAdd').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#bulkDialog').evaluate((d) => d.open), false);
  assert.equal(await page.locator('#bulkBar').isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#bulkBar').isHidden(), true);
  await context.close();
});

test('selection mode at 1280 px, dark: All, then the dialog', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  await bulkPage(page);
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#selectButton').click();
  await page.locator('#bulkAll').click();
  assert.equal(await page.locator('#bulkCount').innerText(), '3 selected');
  await page.locator('#bulkAdd').click();
  await shot(page, 'bulk-dialog');
  await context.close();
});
