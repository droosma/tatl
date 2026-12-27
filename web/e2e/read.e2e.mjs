// Run: node web/e2e/read.e2e.mjs. The read view of a finished recording: text, people, tags, downloads, details and the phone bar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, sleep, until } from './harness.mjs';

const NAMED = [
  'Mara: Good morning everybody.',
  'Mara: The team is on track for the January release, and the export still needs real test data.',
  'Bram: I can have the export ready by Thursday, if the test data arrives tomorrow.',
].join('\n');
const WIDE_TABLE = `<table><tr><th>Owner</th><th>${'Very long heading '.repeat(8)}</th></tr><tr><td>Bram</td><td>${'x'.repeat(200)}</td></tr></table>`;
const OUTPUT = `<p>The team is on track for the January release.</p><h2>Decisions</h2><ul><li>The first region goes live on 12 January.</li></ul>${WIDE_TABLE}`;
const REC = {
  id: 'r1', state: 'Done', title: 'Weekly sync', recordedAt: '2026-12-17T09:00:00Z', uploadedAt: '2026-12-17T09:00:00Z', attendees: ['Mara', 'Bram'], tags: ['planning'],
  locales: 'en-US', fileName: 'a.m4a', contentType: 'audio/mp4', sizeBytes: 10, typeId: 't1', namedTranscript: true, speakersDone: true, outputHtml: 'none',
  artifacts: { raw: true, corrected: true, output: true }, outputVersion: 'v1',
};
const SOURCE = '# Weekly sync\n\nThe team is on track.\n\n- Owner unclear: the export\n';
const OWN = 'My own words.';
const REPLACE = 'Your own changes in the text will be replaced. Continue?';
const LOSE = 'You typed something that is not saved. Leave it?';
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
/** Answers every dialog with the present value of `say` and keeps what was asked. */
const dialogs = (page, say = { yes: true }) => {
  const asked = [];
  page.on('dialog', (d) => { asked.push(d.type() === 'beforeunload' ? 'leave' : d.message()); return say.yes ? d.accept() : d.dismiss(); });
  return { asked, say };
};
const field = (page) => page.getByRole('textbox', { name: 'Text in Markdown' });
const startEdit = async (page) => {
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await field(page).waitFor();
};

async function open(viewport, over = {}, { path = '/recording.html?id=r1', seen = {} } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: viewport.colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.addInitScript(() => {
    window.__audio = [];
    HTMLMediaElement.prototype.play = function play() { window.__audio.push('play ' + this.src.split('/').slice(-2).join('/')); return Promise.resolve(); };
    HTMLMediaElement.prototype.pause = function pause() { window.__audio.push('pause'); };
  });
  const rec = { ...REC, ...over };
  seen.patches = []; seen.posts = []; seen.puts = []; seen.deletes = 0;
  let mine = rec.outputEdited ? OWN : null;
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] }));
  await page.route('**/api/recordings/r1', (route) => {
    if (route.request().method() === 'PATCH') { const body = route.request().postDataJSON(); seen.patches.push(body); Object.assign(rec, body); if ('processed' in body) rec.processedAt = body.processed ? '2026-12-18T09:00:00Z' : null; return route.fulfill({ json: rec }); }
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: mine === null ? OUTPUT : `<p>${mine}</p>`, contentType: 'text/html' }));
  await page.route('**/api/recordings/r1/artifacts/**', (route) => route.fulfill({ body: route.request().url().includes('named') ? NAMED : 'text', contentType: 'text/plain' }));
  // The owner's version, as the host keeps it.
  await page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ body: mine ?? SOURCE, contentType: 'text/markdown' }));
  await page.route('**/api/recordings/r1/output', (route) => {
    const body = route.request().postDataJSON();
    seen.puts.push(body);
    if (body.baseVersion !== rec.outputVersion) return route.fulfill({ status: 409, body: '' });
    mine = body.text;
    Object.assign(rec, { outputEdited: true, outputVersion: `v${seen.puts.length + 1}` });
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/api/recordings/r1/output/edit', (route) => {
    seen.deletes += 1;
    mine = null;
    Object.assign(rec, { outputEdited: false, outputVersion: 'v1' });
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/api/recordings/r1/corrections', (route) => route.fulfill({ json: { changes: [{ line: 2, before: 'exsport', after: 'export' }], doubts: [], canEdit: true } }));
  await page.route('**/api/recordings/r1/clips', (route) => route.fulfill({ status: 200, body: '' }));
  await page.route('**/api/recordings/r1/clips/**', (route) => route.fulfill({ status: 200, body: 'x', contentType: 'audio/wav' }));
  await page.route(/\/api\/recordings\/r1\/(retry|output-html|speakers\/reopen|speakers\/start)(\?.*)?$/, (route) => { const url = new URL(route.request().url()); seen.posts.push(url.pathname.split('/').slice(4).join('/') + url.search); return route.fulfill({ status: 202, body: '' }); });
  await page.routeWebSocket('**/api/live', (ws) => (seen.live ? seen.live(ws) : ws.close())); // no socket: the view polls every 5 s
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }] }));
  await page.goto(`${base}${path}`);
  return { context, page, errors, rec, seen };
}
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('a finished recording shows the formatted text, the people, the tags and every download', async () => {
  const { context, page, errors } = await open({ width: 1440, height: 900 });
  await page.locator('#outputText h2').waitFor();
  assert.equal(await page.locator('#outputText li').innerText(), 'The first region goes live on 12 January.');
  assert.equal(await page.locator('#heading').innerText(), 'Weekly sync');
  assert.match(await page.locator('#when').innerText(), /Mara, Bram$/);
  assert.deepEqual(await page.locator('#speakerRows li').allInnerTexts(), ['Mara', 'Bram']);
  assert.deepEqual(await page.locator('#tagList li').allInnerTexts(), ['planning']);
  const href = (id) => page.locator('#' + id).getAttribute('href');
  assert.match(await href('downloadOutput'), /\/api\/recordings\/r1\/artifacts\/output\.md$/);
  assert.match(await href('downloadNamed'), /\/artifacts\/transcript\.named\.txt$/);
  assert.match(await href('downloadCorrected'), /\/artifacts\/transcript\.corrected\.txt$/);
  assert.match(await href('download'), /\/artifacts\/transcript\.raw\.txt$/);
  assert.equal(await page.getByRole('button', { name: 'Copy' }).isVisible(), true);
  assert.equal(await page.getByRole('tab').count(), 3);
  assert.deepEqual(errors, []);
  await context.close();
});

test('the outdated notice offers Write it again, which starts the run', async () => {
  const { context, page, seen } = await open({ width: 1440, height: 900 }, { outputOutdated: true, typeDeleted: true });
  await page.locator('#outdated').waitFor();
  assert.equal(await page.locator('#typeDeleted').isVisible(), true);
  await page.getByRole('button', { name: 'Write it again' }).click();
  await page.waitForFunction(() => true);
  await sleep(300);
  assert.deepEqual(seen.posts, ['retry']);
  await context.close();
});

test('Web page: it says it takes a moment, shows the wait, then downloads', async () => {
  const { context, page, rec, seen } = await open({ width: 1440, height: 900 });
  const make = page.locator('#makeHtml');
  await make.waitFor();
  assert.match(await make.innerText(), /takes a moment/);
  await page.route('**/api/recordings/r1/output-html', (route) => { rec.outputHtml = 'pending'; seen.posts.push('output-html'); return route.fulfill({ status: 202, body: '' }); });
  await make.click();
  await page.waitForFunction(() => /Making the web page/.test(document.getElementById('makeHtml').textContent));
  assert.equal(await make.isDisabled(), true);
  rec.outputHtml = 'ready';
  await page.locator('#downloadHtml').waitFor({ timeout: 20000 });
  assert.match(await page.locator('#downloadHtml').getAttribute('href'), /\/artifacts\/output\.html$/);
  assert.equal(await make.isVisible(), false);
  await context.close();
});

test('a failed web page shows its reason above the text', async () => {
  const { context, page } = await open({ width: 1440, height: 900 }, { outputHtml: 'failed', outputHtmlReason: 'claude-auth' });
  await page.locator('#htmlReason').waitFor();
  assert.equal(await page.locator('#makeHtml').isVisible(), true);
  await context.close();
});

test('Details: a new title and people are saved and the head follows', async () => {
  const { context, page, seen } = await open({ width: 1440, height: 900 }, {}, { path: '/?open=r1' });
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.locator('#title').fill('Planning, week 51');
  await page.locator('#save').click();
  await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
  assert.equal(seen.patches.at(-1).title, 'Planning, week 51');
  assert.equal(await page.locator('#paneTitle').innerText(), 'Planning, week 51');
  await context.close();
});

test('Details and Delete are there in a working and in a failed recording', async () => {
  for (const state of ['Transcribing', 'Failed', 'Done']) {
    const { context, page } = await open({ width: 1024, height: 900 }, { state, failureReason: 'internal', artifacts: {} });
    if (state === 'Done') await page.getByRole('tab', { name: 'Details' }).click();
    await page.locator('#title').waitFor();
    assert.equal(await page.locator('#title').isVisible(), true, state);
    assert.equal(await page.locator('#deleteRecording').isVisible(), true, state);
    await context.close();
  }
});

test('Change who is who shows only when the speakers were matched or can start', async () => {
  const cases = [[{ speakersDone: true }, true, 'Change who is who'], [{ speakersDone: false, speakersCanStart: true }, true, 'Match speakers'], [{ speakersDone: false }, false, ''], [{ state: 'Queued', speakersDone: true }, false, '']];
  for (const [over, shown, text] of cases) {
    const { context, page } = await open({ width: 1440, height: 900 }, over);
    await page.locator('#read').waitFor();
    await sleep(200);
    assert.equal(await page.locator('#reopenSpeakers').isVisible(), shown, JSON.stringify(over));
    if (shown) assert.equal(await page.locator('#reopenSpeakers').innerText(), text);
    await context.close();
  }
});

test('Change who is who posts the reopen request', async () => {
  const { context, page, seen } = await open({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Change who is who' }).click();
  await sleep(300);
  assert.deepEqual(seen.posts, ['speakers/reopen']);
  await context.close();
});

test('Who spoke: a voice plays one clear line, and a second play stops the first', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  const mara = page.getByRole('button', { name: 'Play voice of Mara' }), bram = page.getByRole('button', { name: 'Play voice of Bram' });
  await mara.click();
  await page.getByRole('button', { name: 'Stop line 2' }).waitFor();
  assert.match((await page.evaluate(() => window.__audio)).at(-1), /play clips\/transcript\/2$|play transcript\/2$/);
  await bram.click();
  await page.getByRole('button', { name: 'Stop line 3' }).waitFor();
  const log = await page.evaluate(() => window.__audio);
  assert.ok(log.lastIndexOf('pause') < log.length - 1 && log.slice(-2)[0] === 'pause', log.join('|'));
  assert.equal(await mara.isVisible(), true); // the first button is back at rest
  await context.close();
});

test('without clips the play button is hidden and the name stays', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.route('**/api/recordings/r1/clips', (route) => route.fulfill({ status: 409, body: '' }));
  await page.getByRole('button', { name: 'Play voice of Mara' }).click();
  await page.waitForFunction(() => document.querySelector('#whoSpoke').classList.contains('no-clips'));
  assert.equal(await page.getByRole('button', { name: /Play voice/ }).first().isVisible(), false);
  assert.deepEqual(await page.locator('#speakerRows li').allInnerTexts(), ['Mara', 'Bram']);
  await context.close();
});

for (const width of [1440, 1024, 820, 390, 360]) {
  test(`at ${width} px nothing scrolls sideways, also with a wide table`, async () => {
    const { context, page } = await open({ width, height: 800 });
    await page.locator('#outputText table').waitFor();
    assert.equal(await noScroll(page), true, await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 5).map((e) => e.tagName + '#' + e.id + '.' + e.className + ' ' + Math.round(e.getBoundingClientRect().right)).join(' | ')));
    for (const tab of ['Word for word', 'Details']) { await page.getByRole('tab', { name: tab }).click(); assert.equal(await noScroll(page), true, tab + ' ' + await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((e) => e.tagName + '#' + e.id + '.' + e.className).join(' '))); }
    await context.close();
  });
}

// The y of the first line of the text, in the window.
const firstLine = (page) => page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#outputText p')); return Math.round(r.getClientRects()[0].top); });

for (const [where, size, path, limit] of [['the work area', SIZES[0], '/?open=r1', 250], ['its own page', SIZES[0], '/recording.html?id=r1', 250], ['its own page', SIZES[1], '/recording.html?id=r1', 210]]) {
  test(`at ${size.width} px on ${where} the text starts at y ${limit} or less, with no status card and one title`, async () => {
    const { context, page } = await open(size, {}, { path });
    await page.locator('#outputText h2').waitFor();
    const y = await firstLine(page);
    console.log(`first text line, ${where}, ${size.width}: ${y}`);
    assert.ok(y <= limit, `y ${y}`);
    assert.equal(await page.locator('#pipeline').isVisible(), false);
    assert.equal(await page.getByRole('heading', { name: 'Weekly sync' }).count(), 1);
    await context.close();
  });
}

test('at 390 px a title of 45 characters keeps the text at y 210 or less', async () => {
  const title = 'Quarterly planning with the whole export team';
  assert.equal(title.length, 45);
  const { context, page } = await open(SIZES[1], { title });
  await page.locator('#outputText h2').waitFor();
  const y = await firstLine(page);
  console.log(`first text line, 45 characters, 390: ${y}`);
  assert.ok(y <= 210, `y ${y}`);
  await context.close();
});

test('the text after Copy moves no button', async () => {
  const { context, page } = await open(SIZES[0]);
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  await edit.waitFor();
  await page.locator('#outputText h2').waitFor();
  const before = await edit.boundingBox();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy' }).click();
  await page.getByText('Copied.').waitFor();
  assert.deepEqual(await edit.boundingBox(), before);
  await context.close();
});

test('a refused web page hides its notice', async () => {
  const { context, page } = await open(SIZES[0], { outputHtml: 'failed', outputHtmlReason: 'claude-auth' });
  await page.route('**/api/recordings/r1/output-html', (route) => route.fulfill({ status: 409 }));
  await page.locator('#htmlReason').getByRole('button', { name: 'Try again' }).click();
  await page.locator('#htmlReason').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#makeHtml').isVisible(), false);
  await context.close();
});

test('on a wide screen the title row holds the actions, the text is 640 px wide and the side drops under it in a narrow pane', async () => {
  const { context, page } = await open(SIZES[0], {}, { path: '/?open=r1' });
  await page.locator('#outputText h2').waitFor();
  const look = () => page.evaluate(() => {
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    return { text: box('#outputText').width, textBottom: box('#outputText').bottom, textRight: box('#outputText').right, sideLeft: box('.read-side').left, sideTop: box('.read-side').top };
  });
  const row = page.locator('#paneHead .title-row');
  for (const name of ['Copy', 'Edit', 'Processed, next one']) assert.equal(await row.getByRole('button', { name, exact: true }).isVisible(), true, name);
  assert.equal(await row.getByRole('link', { name: 'Open on its own page' }).isVisible(), true);
  const wide = await look();
  assert.ok(Math.round(wide.text) === 640 && wide.sideLeft >= wide.textRight, JSON.stringify(wide));
  await page.setViewportSize({ width: 1200, height: 900 }); // the pane is under 820 px
  const narrow = await look();
  assert.ok(narrow.sideTop >= narrow.textBottom, JSON.stringify(narrow));
  await context.close();
});

for (const [size, path] of [[SIZES[0], '/?open=r1'], [SIZES[0], '/recording.html?id=r1'], [SIZES[1], '/recording.html?id=r1']]) {
  test(`at ${size.width} px on ${path} a title of 120 characters stays whole and nothing scrolls sideways`, async () => {
    const title = 'A very long meeting about the plan '.repeat(4).slice(0, 120);
    const { context, page } = await open(size, { title }, { path });
    await page.locator('#outputText h2').waitFor();
    const heading = page.getByRole('heading', { name: title.trim() });
    assert.equal(await heading.evaluate((h) => h.scrollWidth <= h.clientWidth), true);
    assert.equal(await noScroll(page), true);
    await context.close();
  });
}

test('a finished recording without output says so and Write it starts the run', async () => {
  const { context, page, seen } = await open(SIZES[0], { artifacts: { raw: true, corrected: true, output: false } });
  await page.getByText('This recording has no text yet.').waitFor();
  assert.equal(await page.locator('#pipeline').isVisible(), false);
  await page.getByRole('button', { name: 'Write it' }).click();
  await sleep(300);
  assert.deepEqual(seen.posts, ['retry']);
  await context.close();
});

test('each notice has a reason and a button that acts', async () => {
  const { context, page, seen } = await open(SIZES[0], { transcriptOutdated: true, typeDeleted: true, outputEdited: true, outputHtml: 'failed', outputHtmlReason: 'claude-auth' });
  await page.locator('#languageChanged').waitFor();
  const notices = await page.locator('.notices .notice:visible').evaluateAll((list) => list.map((n) => [n.querySelector('span').textContent, n.querySelector('button').textContent]));
  assert.equal(notices.length, 4);
  assert.ok(notices.every(([reason, button]) => reason && button), JSON.stringify(notices));
  dialogs(page);
  await page.getByRole('button', { name: 'Transcribe again' }).click();
  await page.getByRole('button', { name: 'Try again' }).click();
  await sleep(300);
  await page.getByRole('button', { name: 'Choose a type' }).click();
  assert.equal(await page.locator('#title').isVisible(), true);
  assert.ok(seen.posts.some((p) => p.startsWith('retry')) && seen.posts.includes('output-html'), seen.posts.join());
  await context.close();
});

test('from 700 px a table with long cells stays a table, scrolls inside itself and has lines between rows only', async () => {
  const { context, page } = await open(SIZES[0]);
  await page.locator('#outputText table').waitFor();
  const look = await page.evaluate(() => {
    const t = document.querySelector('#outputText table'), cells = [...t.querySelectorAll('th, td')].map((c) => getComputedStyle(c));
    return { scrolls: t.scrollWidth > t.clientWidth, sides: cells.map((s) => [s.borderLeftWidth, s.borderRightWidth, s.borderBottomWidth].join()), tops: [...t.querySelectorAll('tr')].map((r) => getComputedStyle(r.cells[0]).borderTopWidth) };
  });
  assert.equal(look.scrolls, true);
  assert.deepEqual([...new Set(look.sides)], ['0px,0px,0px']);
  assert.deepEqual(look.tops, ['0px', '1px']);
  assert.equal(await noScroll(page), true);
  await context.close();
});

const ACTIONS = '<table><thead><tr><th>#</th><th>Action</th><th>Owner</th><th>Deadline</th></tr></thead><tbody>'
  + '<tr><td>1</td><td>Tell the whole team about the new release date</td><td>Bram</td><td>Today</td></tr>'
  + '<tr><td>2</td><td>Ask Hendriks for the test data of the export</td><td>Noor</td><td></td></tr></tbody></table>';
// Tables that do not fit: a row header, two columns besides the number, no head, a group title.
const PLAIN = '<table><thead><tr><th>Metric</th><th>Q3</th><th>Q4</th></tr></thead><tbody><tr><th scope="row">Recordings</th><td>12</td><td>15</td></tr></tbody></table>'
  + '<table><thead><tr><th>#</th><th>Action</th><th>Owner</th></tr></thead><tbody><tr><td>1</td><td>Send the notes</td><td>Bram</td></tr></tbody></table>'
  + '<table><tbody><tr><td>Budget</td><td>Friday</td><td>Bram</td></tr></tbody></table>'
  + '<table><thead><tr><th>Action</th><th>Owner</th><th>Deadline</th></tr></thead><tbody><tr><th colspan="3">Team A</th></tr><tr><td>Send the notes</td><td>Bram</td><td>Today</td></tr></tbody></table>';
const WEEKS = '<table><thead><tr><th>Week</th><th>What</th><th>Who</th></tr></thead><tbody>'
  + '<tr><td>1</td><td>Write the migration plan</td><td>Noor</td></tr><tr><td>2</td><td>Move the first team to the new export</td><td>Bram</td></tr></tbody></table>';

/** The column names that a phone shows before the cells, row by row. */
const labelsOf = (page, n) => page.locator('#outputText table').nth(n).evaluate((t) => [...t.tBodies[0].rows].map((row) => [...row.cells]
  .filter((c) => c.getBoundingClientRect().width > 1)
  .map((c) => (getComputedStyle(c, '::before').content === 'none' ? '' : c.dataset.label))));

/** The boxes of the cells that a phone shows, row by row, with the order on the screen. */
const cellsOf = (page, n) => page.locator('#outputText table').nth(n).evaluate((t) => [...t.tBodies[0].rows].map((row) => [...row.cells]
  .filter((c) => c.getBoundingClientRect().width > 1)
  .map((c) => { const b = c.getBoundingClientRect(); return { text: c.textContent, w: Math.round(b.width), x: Math.round(b.x), y: Math.round(b.y) }; })
  .sort((a, b) => a.y - b.y || a.x - b.x)));

test('on a phone an action list reads as blocks: the longest cell first, the others on one line below it', async () => {
  const { context, page, errors } = await open(SIZES[1]);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: ACTIONS, contentType: 'text/html' }));
  await page.reload();
  await page.locator('#outputText table').first().waitFor();
  const rows = await cellsOf(page, 0);
  assert.deepEqual(rows.map((r) => r[0].text), ['Tell the whole team about the new release date', 'Ask Hendriks for the test data of the export']);
  for (const [lead, ...rest] of rows) {
    assert.ok(rest.every((c) => c.y > lead.y && c.y === rest[0].y), JSON.stringify(rest));
    assert.ok([lead, ...rest].every((c) => c.w >= 120), JSON.stringify([lead, ...rest]));
  }
  assert.deepEqual((await cellsOf(page, 0)).map((r) => r.map((c) => c.text).slice(1)), [['Bram', 'Today'], ['Noor']]); // no numbers, no empty cell
  assert.equal(await page.locator('#outputText table').first().evaluate((t) => t.scrollWidth <= t.clientWidth), true);
  assert.equal(await noScroll(page), true);
  // A screen reader still hears a table with its headers.
  const table = page.getByRole('table').first();
  assert.deepEqual(await table.getByRole('columnheader').allInnerTexts(), ['#', 'Action', 'Owner', 'Deadline']);
  assert.equal(await table.getByRole('row').count(), 3);
  assert.deepEqual((await new AxeBuilder({ page }).include('#outputText').analyze()).violations.map((v) => v.id), []);
  await page.setViewportSize(SIZES[0]); // from 700 px it is a table again
  const [first] = await cellsOf(page, 0);
  assert.ok(first.length === 4 && first.every((c) => c.y === first[0].y), JSON.stringify(first));
  assert.deepEqual(errors, []);
  await context.close();
});

test('on a phone a cell says its column, and a column of weeks stays', async () => {
  const { context, page, errors } = await open(SIZES[1]);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: WEEKS, contentType: 'text/html' }));
  await page.reload();
  await page.locator('#outputText table').waitFor();
  assert.deepEqual((await cellsOf(page, 0)).map((r) => r.map((c) => c.text)), [['Write the migration plan', '1', 'Noor'], ['Move the first team to the new export', '2', 'Bram']]);
  assert.deepEqual(await labelsOf(page, 0), [['Week', '', 'Who'], ['Week', '', 'Who']]); // DOM order
  assert.equal(await page.getByRole('table').getByRole('cell', { name: '2', exact: true }).count(), 1); // the label is not part of the name
  assert.deepEqual((await new AxeBuilder({ page }).include('#outputText').analyze()).violations.map((v) => v.id), []);
  assert.deepEqual(errors, []);
  await context.close();
});

test('on a phone another table stays a table with its own roles', async () => {
  const { context, page, errors } = await open(SIZES[1]);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: PLAIN, contentType: 'text/html' }));
  await page.reload();
  await page.locator('#outputText table').first().waitFor();
  assert.equal(await page.locator('#outputText :is([role], [data-label], table[class], tr[class], td[class], th[class])').count(), 0);
  for (const n of [0, 1, 2, 3]) {
    const rows = await cellsOf(page, n);
    assert.ok(rows.every((r) => r.every((c) => c.y === r[0].y)), JSON.stringify(rows)); // the cells of a row stand side by side
  }
  assert.equal(await page.getByRole('rowheader', { name: 'Recordings' }).count(), 1);
  assert.equal(await noScroll(page), true);
  assert.deepEqual(errors, []);
  await context.close();
});

for (const [size, path] of [[SIZES[0], '/?open=r1'], [SIZES[0], '/recording.html?id=r1'], [SIZES[1], '/recording.html?id=r1']]) {
  test(`at ${size.width} px on ${path} the actions of the text and the side show on What was said only`, async () => {
    const { context, page } = await open(size, {}, { path });
    await page.locator('#outputText h2').waitFor();
    const actions = ['#copyOutput', '#editOutput', '#processed'].filter((id) => id !== '#processed' || path.startsWith('/?'));
    const shown = async () => Promise.all([...actions, '.read-side'].map((q) => page.locator(q).isVisible()));
    const all = (on) => Array(actions.length + 1).fill(on);
    assert.deepEqual(await shown(), all(true));
    for (const name of ['Word for word', 'Details']) {
      const tab = page.getByRole('tab', { name });
      await tab.click();
      assert.deepEqual(await shown(), all(false), name);
      assert.equal(await tab.evaluate((e) => e === document.activeElement), true, 'the focus stays on the tab');
      // On a phone the actions leave the page with their bar.
      for (const id of actions) assert.equal(await page.evaluate((q) => { const e = document.querySelector(q); e?.focus(); return !!e && e === document.activeElement; }, id), false, id);
      assert.ok((await page.locator('.read-main').boundingBox()).width >= (await page.locator('.read-frame').boundingBox()).width - 1, 'the tab has the room of the side');
    }
    await page.keyboard.press('Home'); // the keys of the tabs keep the focus too
    assert.equal(await page.getByRole('tab', { name: 'What was said' }).evaluate((e) => e === document.activeElement), true);
    assert.deepEqual(await shown(), all(true));
    await context.close();
  });
}

test('the Word for word tab carries the number of open doubts', async () => {
  const { context, page } = await open(SIZES[0]);
  await page.route('**/api/recordings/r1/corrections', (route) => route.fulfill({ json: { changes: [], doubts: [{ heard: 'Thursday', likely: 'Tuesday', lines: [{ line: 3, after: 'Bram: I can have the export ready by Thursday, if the test data arrives tomorrow.', state: 'open' }] }], canEdit: true } }));
  await page.route('**/api/recordings/r1/artifacts/transcript.*', (route) => route.fulfill({ body: NAMED, contentType: 'text/plain' }));
  await page.reload();
  await page.locator('#tab-words .count', { hasText: '1' }).waitFor();
  await context.close();
});

test('on a phone Copy and Processed sit in a fixed bar and Processed marks and goes to the list', async () => {
  const { context, page, seen } = await open({ width: 390, height: 800 });
  await page.locator('#outputText').waitFor();
  const bar = await page.locator('.rec-bar').evaluate((e) => { const b = e.getBoundingClientRect(); return { position: getComputedStyle(e).position, bottom: b.bottom, h: innerHeight }; });
  assert.equal(bar.position, 'fixed');
  assert.equal(Math.round(bar.bottom), bar.h);
  for (const b of await page.locator('.read-actions button').all()) assert.ok((await b.boundingBox()).height >= 44);
  await page.getByRole('button', { name: 'Processed', exact: true }).click(); // the phone bar says Processed
  await page.waitForURL(`${base}/`);
  assert.deepEqual(seen.patches, [{ processed: true }]);
  await context.close();
});

test('in the work area Processed goes on and a saved title changes the row', async () => {
  const { context, page, seen } = await open({ width: 1440, height: 900 }, {}, { path: '/?open=r1' });
  await page.locator('#paneBody #outputText h2').waitFor();
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.locator('#title').fill('Renamed sync');
  await page.locator('#save').click();
  await page.locator('#paneTitle', { hasText: 'Renamed sync' }).waitFor();
  await page.getByRole('link', { name: /Renamed sync/ }).waitFor();
  await page.getByRole('tab', { name: 'What was said' }).click();
  await page.getByRole('button', { name: 'Processed, next one' }).click();
  await sleep(300);
  assert.ok(seen.patches.some((p) => p.processed === true));
  await context.close();
});

for (const size of SIZES) {
  test(`at ${size.width} px Edit, Save and Cancel work and the saved text shows at once`, async () => {
    const { context, page, errors, seen } = await open(size);
    await page.locator('#outputText h2').waitFor();
    await startEdit(page);
    assert.equal(await field(page).inputValue(), SOURCE);
    assert.equal(await page.locator('#outputText').isVisible(), false);
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 1);
    assert.ok(parseFloat(await field(page).evaluate((e) => getComputedStyle(e).fontSize)) >= 16);
    const height = (await field(page).boundingBox()).height;
    await field(page).fill(SOURCE + 'line\n'.repeat(40));
    assert.ok((await field(page).boundingBox()).height > height + 300, 'the field grows with its text');
    assert.equal(await field(page).evaluate((e) => e.scrollHeight <= e.clientHeight + 1), true, 'no scroll inside the field');
    assert.equal(await noScroll(page), true);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click(); // with changes: it asks first
    await page.getByRole('button', { name: 'Keep writing' }).click();
    assert.match(await field(page).inputValue(), /line\nline/);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Throw away' }).click();
    await page.locator('#outputText h2').waitFor();
    assert.deepEqual(seen.puts, []);
    await startEdit(page); // without changes: Cancel closes at once
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('#outputText h2').waitFor();

    await startEdit(page);
    await field(page).fill('Bram owns the export.');
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    await page.locator('#outputText', { hasText: 'Bram owns the export.' }).waitFor();
    await page.getByText('Edited by you').waitFor();
    assert.equal(await field(page).isVisible(), false);
    assert.deepEqual(seen.puts, [{ text: 'Bram owns the export.', baseVersion: 'v1' }]);
    assert.deepEqual(errors, []);
    await context.close();
  });

  test(`at ${size.width} px leaving or going back with unsaved text asks first`, async () => {
    const { context, page } = await open(size);
    await page.goto(`${base}/`);
    await page.goto(`${base}/recording.html?id=r1`);
    const d = dialogs(page, { yes: false });
    await page.locator('#outputText h2').waitFor();
    await startEdit(page);
    await field(page).press('End');
    await page.keyboard.type(' more');
    // From 1024 px the header has no way back, and the button gives its place to Save and Cancel: the wordmark leads out.
    assert.equal(await page.locator('#zoomOut').isVisible(), false);
    const out = page.getByRole('link', { name: size.width >= 1024 ? 'Tatl' : 'Recordings', exact: true });
    await out.click();
    await sleep(300);
    await page.evaluate(() => history.back());
    await sleep(300);
    assert.deepEqual(d.asked, [LOSE, 'leave']); // the link asks itself: iOS does not reliably ask at beforeunload
    assert.match(page.url(), /recording\.html/);
    assert.match(await field(page).inputValue(), / more/);
    d.say.yes = true;
    d.asked.length = 0;
    await out.click();
    await page.waitForURL(`${base}/`);
    assert.deepEqual(d.asked, [LOSE]); // one question only
    await context.close();
  });
}

test('in the work area closing a recording with unsaved text asks first', async () => {
  const { context, page } = await open(SIZES[0], {}, { path: '/?open=r1' });
  const d = dialogs(page, { yes: false });
  await page.locator('#outputText h2').waitFor();
  await startEdit(page);
  await field(page).fill('half typed');
  await page.locator('#paneTitle').focus();
  await page.keyboard.press('Escape');
  await sleep(300);
  assert.equal(d.asked.length, 1);
  assert.equal(await field(page).inputValue(), 'half typed');
  await context.close();
});

/** The field holds `typed`, another device saved `other`, and Save was refused. */
async function clash(viewport, { typed = 'The team is late.', other = SOURCE.replace('on track', 'on schedule'), seen } = {}) {
  const view = await open(viewport, {}, { seen });
  const { context, page, rec } = view;
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const theirs = { text: other };
  await page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ body: theirs.text, contentType: 'text/markdown' }));
  theirs.text = SOURCE;
  await page.locator('#outputText h2').waitFor();
  await startEdit(page);
  await field(page).fill(typed);
  theirs.text = other;
  rec.outputVersion = 'v9';
  await save(page).click();
  return { ...view, theirs, typed, notice: page.locator('.clash') };
}
const way = (page, name) => page.getByRole('button', { name, exact: true });
const CHANGED = 'The text changed meanwhile. Copy your text, then reload.';

test('a text that changed meanwhile shows what is different, and Save mine replaces that version', async () => {
  const { context, page, seen, notice, errors, typed } = await clash(SIZES[0]);
  await notice.getByRole('heading', { name: 'The text changed meanwhile' }).waitFor();
  assert.deepEqual([await notice.locator('del').allInnerTexts(), await notice.locator('ins').allInnerTexts()], [['The team is on track.'], ['The team is on schedule.']]);
  assert.equal(await save(page).isVisible(), false);
  assert.equal(await field(page).inputValue(), typed);
  await way(page, 'Save mine').click();
  await field(page).waitFor({ state: 'hidden' });
  await page.locator('#outputText', { hasText: typed }).waitFor();
  assert.deepEqual(seen.puts.map((p) => p.baseVersion), ['v1', 'v9']);
  assert.deepEqual(errors, []);
  await context.close();
});

test('a second change while the notice shows gives the newest text, and Save mine sends the version it shows', async () => {
  const { context, page, seen, rec, theirs, notice } = await clash(SIZES[0]);
  await notice.waitFor();
  theirs.text = SOURCE.replace('on track', 'done');
  rec.outputVersion = 'v10';
  await way(page, 'Save mine').click();
  await notice.locator('ins', { hasText: 'The team is done.' }).waitFor();
  assert.deepEqual(seen.puts.map((p) => p.baseVersion), ['v1', 'v9']);
  await way(page, 'Save mine').click();
  await field(page).waitFor({ state: 'hidden' });
  assert.deepEqual(seen.puts.map((p) => p.baseVersion), ['v1', 'v9', 'v10']);
  await context.close();
});

test('Take the other one can be undone, also after more typing', async () => {
  const { context, page, seen, rec, notice, theirs, typed } = await clash(SIZES[1]);
  const d = dialogs(page, { yes: false });
  await way(page, 'Take the other one').click();
  await notice.waitFor({ state: 'detached' });
  assert.equal(await field(page).inputValue(), theirs.text);
  const undo = page.locator('.edit-toast').getByRole('button', { name: 'Undo' });
  await undo.click();
  assert.equal(await field(page).inputValue(), typed);
  await undo.waitFor({ state: 'detached' });
  // Again, with typing in the other text: Undo gives the typed text, and a second Undo the newer typing.
  rec.outputVersion = 'v10';
  await save(page).click();
  await way(page, 'Take the other one').click();
  await field(page).fill('Typed after the take.');
  await undo.click();
  assert.equal(await field(page).inputValue(), typed);
  await page.locator('.edit-toast', { hasText: 'Your text is back.' }).waitFor();
  await undo.click();
  assert.equal(await field(page).inputValue(), 'Typed after the take.');
  // With the other text in the field the typed text is still held: Cancel asks.
  await undo.click();
  await way(page, 'Cancel').click();
  await page.getByText('Throw away what you typed?').waitFor();
  assert.deepEqual([d.asked, seen.puts.length], [[], 2]);
  await context.close();
});

test('two takes without an Undo between them keep both typed texts', async () => {
  const { context, page, rec, notice, theirs, typed } = await clash(SIZES[0]);
  await way(page, 'Take the other one').click();
  await field(page).fill('Typed on top.');
  theirs.text = SOURCE.replace('on track', 'done');
  rec.outputVersion = 'v10';
  await save(page).click();
  await way(page, 'Take the other one').click();
  await notice.waitFor({ state: 'detached' });
  await field(page).fill('Typed last.');
  const undo = page.locator('.edit-toast').getByRole('button', { name: 'Undo' });
  const seen = [];
  for (let i = 0; i < 3; i++) {
    await undo.click();
    seen.push(await field(page).inputValue());
  }
  assert.deepEqual(seen, ['Typed on top.', typed, 'Typed last.']);
  await context.close();
});

/** Holds the next PUT until answer(status) is called. */
async function holdPut(page) {
  let got;
  const request = new Promise((resolve) => { got = resolve; });
  await page.route('**/api/recordings/r1/output', (route) => got(route));
  return async (status) => (await request).fulfill({ status });
}

test('Undo waits while a save runs', async () => {
  const { context, page, notice } = await clash(SIZES[0]);
  await way(page, 'Take the other one').click();
  await notice.waitFor({ state: 'detached' });
  await field(page).fill('Typed on top.');
  const answer = await holdPut(page);
  await save(page).click();
  const undo = page.locator('.edit-toast').getByRole('button', { name: 'Undo' });
  assert.equal(await undo.isDisabled(), true);
  await answer(500);
  await page.getByText('Not saved. Try again.').waitFor();
  assert.equal(await undo.isDisabled(), false);
  await context.close();
});

test('a run that starts while Save mine fails leaves no Save mine', async () => {
  let socket;
  const { context, page, rec, notice } = await clash(SIZES[0], { seen: { live: (ws) => { socket = ws; } } });
  await notice.waitFor();
  const answer = await holdPut(page);
  await way(page, 'Save mine').click();
  rec.state = 'Writing';
  const read = page.waitForResponse('**/api/recordings/r1');
  socket.send(JSON.stringify({ type: 'state', id: 'r1' }));
  await (await read).finished();
  await answer(500);
  await page.getByText(CHANGED).waitFor();
  assert.equal(await way(page, 'Save mine').count(), 0);
  await context.close();
});

test('Copy mine copies the typed text and keeps the choice', async () => {
  const { context, page, seen, notice, typed } = await clash(SIZES[0]);
  await way(page, 'Copy mine').click();
  await notice.getByText('Copied.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), typed);
  assert.deepEqual([await field(page).inputValue(), seen.puts.length], [typed, 1]);
  await context.close();
});

for (const [name, spoil] of [
  ['a recording that runs again', ({ rec }) => { rec.state = 'Writing'; }],
  ['a failed read of the other text', ({ page }) => page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ status: 500 }))],
]) {
  test(`${name} offers only Copy mine`, async () => {
    const view = await clash(SIZES[0]);
    const { context, page, notice, seen, typed } = view;
    await notice.waitFor();
    await spoil(view);
    view.rec.outputVersion = 'v10';
    await way(page, 'Save mine').click();
    await page.getByText(CHANGED).waitFor();
    assert.deepEqual(await notice.getByRole('button').allInnerTexts(), ['Copy mine']);
    assert.equal(await save(page).isVisible(), false);
    assert.equal(await field(page).inputValue(), typed);
    assert.equal(seen.puts.length, 2);
    await context.close();
  });
}

test('a run that starts while the notice shows takes Save mine away', async () => {
  let socket;
  const { context, page, rec, notice } = await clash(SIZES[0], { seen: { live: (ws) => { socket = ws; } } });
  await notice.waitFor();
  await field(page).focus();
  rec.state = 'Writing';
  socket.send(JSON.stringify({ type: 'state', id: 'r1' }));
  await page.getByText(CHANGED).waitFor();
  assert.equal(await way(page, 'Save mine').count(), 0);
  assert.equal(await field(page).evaluate((f) => document.activeElement === f), true);
  await context.close();
});

test('the same text on both sides closes the field as after a save', async () => {
  const { context, page, seen, notice } = await clash(SIZES[0], { typed: OWN, other: OWN });
  await field(page).waitFor({ state: 'hidden' });
  assert.deepEqual([await notice.count(), seen.puts.length], [0, 1]);
  await context.close();
});

test('the choice works with the keyboard, fits 390 px and passes axe in light and dark mode', async () => {
  for (const size of SIZES) {
    for (const colorScheme of ['light', 'dark']) {
      const other = `${SOURCE.replace('on track', 'on schedule')}\n\n- one\n- two\n- three\n- ${'long'.repeat(40)}`;
      const { context, page, notice, theirs } = await clash({ ...size, colorScheme }, { other });
      await notice.getByText('and 2 more').waitFor();
      assert.equal(await noScroll(page), true);
      assert.deepEqual((await new AxeBuilder({ page }).include('#panel-said').analyze()).violations.map((v) => v.id), [], `${size.width} ${colorScheme}`);
      const focused = () => page.evaluate(() => document.activeElement.textContent);
      assert.equal(await focused(), 'Save mine');
      await page.keyboard.press('Tab');
      assert.equal(await focused(), 'Take the other one');
      await page.keyboard.press('Enter');
      assert.equal(await field(page).inputValue(), theirs.text);
      await page.locator('.edit-toast').evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished))); // the toast fades in
      assert.deepEqual((await new AxeBuilder({ page }).include('#panel-said').analyze()).violations.map((v) => v.id), [], `${size.width} ${colorScheme} taken`);
      await context.close();
    }
  }
});

test('Back to Tatl’s version asks first', async () => {
  const { context, page, seen } = await open(SIZES[1], { outputEdited: true });
  const d = dialogs(page, { yes: false });
  await page.locator('#outputText', { hasText: OWN }).waitFor();
  const back = page.getByRole('button', { name: 'Back to Tatl’s version' });
  await back.click();
  await sleep(200);
  assert.deepEqual([d.asked, seen.deletes], [[REPLACE], 0]);
  d.say.yes = true;
  await back.click();
  await page.locator('#outputText h2').waitFor();
  await back.waitFor({ state: 'hidden' });
  assert.equal(seen.deletes, 1);
  await context.close();
});

test('every action that writes the text again asks first with an own version', async () => {
  const actions = [['Write it again', 'retry'], ['Change who is who', 'speakers/reopen']];
  for (const [name, path] of actions) {
    const { context, page, seen } = await open(SIZES[0], { outputEdited: true, outputOutdated: true });
    const d = dialogs(page, { yes: false });
    const button = page.getByRole('button', { name, exact: true });
    await button.click();
    await sleep(300);
    assert.deepEqual([d.asked, seen.posts], [[REPLACE], []], name);
    d.say.yes = true;
    await button.click();
    await sleep(300);
    assert.deepEqual(seen.posts, [`${path}?replaceEdits=true`], name);
    await context.close();
  }
});

test('Accept anyway asks first with an own version: it has no refusal of its own', async () => {
  const { context, page } = await open(SIZES[0], { state: 'Failed', failureReason: 'speech-truncated', failureDetail: 0.4, outputEdited: true });
  const posts = [];
  await page.route('**/api/recordings/r1/accept-transcript', (route) => { posts.push(route.request().method()); return route.fulfill({ status: 202, body: '' }); });
  const d = dialogs(page, { yes: false });
  const accept = page.getByRole('button', { name: 'Accept it as it is' });
  await accept.click();
  await sleep(300);
  assert.deepEqual([d.asked, posts], [[REPLACE], []]);
  d.say.yes = true;
  await accept.click();
  await sleep(300);
  assert.deepEqual([d.asked, posts], [[REPLACE, REPLACE], ['POST']]);
  await context.close();
});

test('a run asks first while the open field has unsaved text, and drops that text after a yes', async () => {
  const actions = [['Write it again', 'retry'], ['Change who is who', 'speakers/reopen']];
  for (const [name, path] of actions) {
    const { context, page, seen } = await open(SIZES[0], { outputOutdated: true }); // no own version yet
    await page.locator('#outputText h2').waitFor();
    await startEdit(page);
    await field(page).fill('half typed');
    const d = dialogs(page, { yes: false });
    const button = page.getByRole('button', { name, exact: true });
    await button.click();
    await sleep(300);
    assert.deepEqual([d.asked, seen.posts], [[REPLACE], []], name);
    assert.equal(await field(page).inputValue(), 'half typed', name);
    d.say.yes = true;
    await button.click();
    await field(page).waitFor({ state: 'hidden' });
    assert.deepEqual(seen.posts, [`${path}?replaceEdits=true`], name);
    await context.close();
  }
});

test('axe finds nothing in the field and the edited text, in light and dark mode', async () => {
  for (const size of SIZES) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page } = await open({ ...size, colorScheme }, { outputEdited: true });
      await page.locator('#outputText', { hasText: OWN }).waitFor();
      const check = async () => assert.deepEqual((await new AxeBuilder({ page }).include('#panel-said').include(await page.locator('.edit-buttons:visible').count() ? '.edit-acts' : '.read-actions').analyze()).violations.map((v) => v.id), [], `${size.width} ${colorScheme}`);
      await check();
      await startEdit(page);
      await check();
      await context.close();
    }
  }
});

test('on a phone Copy, Edit and Processed stay on one line', async () => {
  for (const width of [390, 360]) {
    const { context, page } = await open({ width, height: 800 });
    await page.getByRole('button', { name: 'Edit', exact: true }).waitFor();
    const boxes = await page.locator('.read-actions button').evaluateAll((list) => list.map((b) => { const r = b.getBoundingClientRect(); return { top: Math.round(r.top), right: r.right, fits: b.scrollWidth <= b.clientWidth }; }));
    assert.equal(boxes.length, 3);
    assert.equal(new Set(boxes.map((b) => b.top)).size, 1);
    assert.ok(boxes.every((b) => b.fits && b.right <= width), JSON.stringify(boxes));
    await context.close();
  }
});

const save = (page) => page.getByRole('button', { name: 'Save', exact: true });
const cancel = (page) => page.getByRole('button', { name: 'Cancel', exact: true });
/** The y of the first line of the open field, in the window. */
const fieldLine = (page) => page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('.edit-ink')); return Math.round(r.getClientRects()[0].top); });
/** In the window and on top: nothing covers its middle. */
const inSight = (button) => button.evaluate((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b; });

for (const [where, size, path] of [['the work area', SIZES[0], '/?open=r1'], ['its own page', SIZES[0], '/recording.html?id=r1'], ['its own page', SIZES[1], '/recording.html?id=r1']]) {
  for (const over of [{}, { outputEdited: true, title: 'A very long meeting about the plan '.repeat(4).slice(0, 120) }]) {
    test(`at ${size.width} px on ${where}${over.title ? ' with a long title' : ''} the first line stays when Edit starts`, async () => {
      const { context, page, errors } = await open(size, over, { path });
      await page.locator('#outputText p').first().waitFor();
      const before = await firstLine(page);
      await startEdit(page);
      const after = await fieldLine(page);
      assert.ok(Math.abs(after - before) <= 8, `${before} -> ${after}`);
      assert.deepEqual(errors, []);
      await context.close();
    });
  }

  test(`at ${size.width} px on ${where} Save and Cancel are in sight after a scroll of 3000 px`, async () => {
    const { context, page } = await open(size, {}, { path });
    await page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ body: 'A line of the text.\n\n'.repeat(200), contentType: 'text/markdown' }));
    await page.locator('#outputText h2').waitFor();
    await startEdit(page);
    await page.mouse.move(size.width - 200, size.height / 2);
    await page.mouse.wheel(0, 3000);
    await page.waitForFunction(() => Math.max(scrollY, document.querySelector('#pane')?.scrollTop ?? 0) >= 2900);
    assert.equal(await inSight(save(page)), true, 'Save');
    assert.equal(await inSight(cancel(page)), true, 'Cancel');
    await context.close();
  });
}

// On a phone Edit is in the bar, so it can be pressed at any place of the text.
test('at 390 px Edit after a scroll keeps the line that is read, with the caret there', async () => {
  const size = SIZES[1];
  const { context, page, errors } = await open(size, {}, { path: '/recording.html?id=r1' });
  const numbers = Array.from({ length: 60 }, (_, i) => i + 1);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: numbers.map((n) => `<h2>Part ${n}</h2><p>Line ${n} of the text.</p>`).join(''), contentType: 'text/html' }));
  await page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ body: numbers.map((n) => `## Part ${n}\n\nLine ${n} of the text.`).join('\n\n'), contentType: 'text/markdown' }));
  await page.reload();
  await page.getByText('Line 60 of the text.').waitFor();
  // Part 30 stands at y 200.
  const before = await page.evaluate(() => {
    const head = [...document.querySelectorAll('#outputText h2')][29];
    head.scrollIntoView({ block: 'start', behavior: 'instant' });
    scrollBy({ top: head.getBoundingClientRect().top - 200, behavior: 'instant' });
    const r = document.createRange();
    r.selectNodeContents(head);
    return Math.round(r.getClientRects()[0].top);
  });
  await startEdit(page);
  const { after, caret } = await page.evaluate(() => {
    const field = document.querySelector('#editText'), ink = document.querySelector('.edit-ink');
    const walker = document.createTreeWalker(ink, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode(), left = field.selectionStart;
    while (left >= node.length) { left -= node.length; node = walker.nextNode(); }
    const r = document.createRange();
    r.setStart(node, left);
    r.setEnd(node, left + 1);
    return { after: Math.round(r.getClientRects()[0].top), caret: field.value.slice(field.selectionStart).split('\n')[0] };
  });
  // The block at the top of the window is at or above Part 30, and it stays where it was.
  const part = Number(/(?:Part|Line) (\d+)/.exec(caret)[1]);
  assert.ok(part > 1 && part <= 30, caret);
  assert.ok(after >= 0 && after < size.height, `${after}`);
  const moved = await page.evaluate(() => {
    const r = document.createRange(), ink = document.querySelector('.edit-ink');
    const node = [...ink.querySelectorAll('.hd')].find((e) => e.textContent === 'Part 30');
    r.selectNodeContents(node);
    return Math.round(r.getClientRects()[0].top);
  });
  // The lines of Markdown have other spaces between them than the formatted text, so only the block at the top is exact.
  assert.ok(Math.abs(moved - before) <= 100, `${before} -> ${moved}`);
  await page.keyboard.type('x'); // typing does not take the page to the top
  assert.equal(await page.evaluate(() => scrollY > 500), true);
  assert.deepEqual(errors, []);
  await context.close();
});

/** Opens the text at 390 px, puts one heading at y 200, starts Edit. Where that heading was and is, and the line of the caret. */
async function editAt(html, markdown, pick) {
  const { context, page, errors } = await open(SIZES[1]);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: html, contentType: 'text/html' }));
  await page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ body: markdown, contentType: 'text/markdown' }));
  await page.reload();
  await page.locator('#outputText h2').first().waitFor();
  const before = await page.evaluate(([text, nth]) => {
    const head = [...document.querySelectorAll('#outputText h2')].filter((h) => h.textContent === text)[nth];
    scrollBy({ top: head.getBoundingClientRect().top - 200, behavior: 'instant' });
    const r = document.createRange();
    r.selectNodeContents(head);
    return Math.round(r.getClientRects()[0].top);
  }, pick);
  await startEdit(page);
  const { after, caret, at } = await page.evaluate(([text, nth]) => {
    const field = document.querySelector('#editText');
    const r = document.createRange();
    r.selectNodeContents([...document.querySelectorAll('.edit-ink .hd')].filter((h) => h.textContent === text)[nth]);
    return { after: Math.round(r.getClientRects()[0].top), caret: field.value.slice(field.selectionStart).split('\n')[0], at: field.selectionStart };
  }, pick);
  assert.deepEqual(errors, []);
  await context.close();
  return { before, after, caret, at };
}

const lines = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `Line ${from + i} of the text.`);
const paragraphs = (list) => list.map((l) => `<p>${l}</p>`).join('');
// A loose list draws a paragraph in each item. Its words come back at the end, and one heading stands twice.
const LOOSE = {
  html: `<h2>People</h2><ul><li><p>Bram</p></li><li><p>Anna</p></li></ul><h2>Notes</h2>${paragraphs(lines(1, 20))}<h2>Decisions</h2>${paragraphs(lines(21, 40))}<h2>Notes</h2>${paragraphs(lines(41, 60))}<h2>Actions</h2><p>Bram</p><p>Anna</p>`,
  markdown: ['## People', '- Bram', '- Anna', '## Notes', ...lines(1, 20), '## Decisions', ...lines(21, 40), '## Notes', ...lines(41, 60), '## Actions', 'Bram', 'Anna'].join('\n\n'),
};

for (const [name, pick] of [['the heading below a loose list', ['Decisions', 0]], ['the second of two equal headings', ['Notes', 1]]]) {
  test(`at 390 px Edit after a scroll keeps ${name} in its place`, async () => {
    const { before, after, caret, at } = await editAt(LOOSE.html, LOOSE.markdown, pick);
    const head = LOOSE.markdown[pick[1] ? 'lastIndexOf' : 'indexOf']('## ' + pick[0]);
    assert.ok(Math.abs(at - head) < 200, `${caret} at ${at}, heading at ${head}`);
    assert.ok(Math.abs(after - before) <= 100, `${before} -> ${after}`);
  });
}

test('at 390 px Edit keeps the share of the text above the window when no block is found', async () => {
  const words = lines(1, 60);
  const html = paragraphs(words);
  const { context, page, errors } = await open(SIZES[1]);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: html, contentType: 'text/html' }));
  await page.route('**/api/recordings/r1/artifacts/output.md', (route) => route.fulfill({ body: words.map((_, i) => `Andere regel ${i}.`).join('\n\n'), contentType: 'text/markdown' }));
  await page.reload();
  await page.getByText('Line 60 of the text.').waitFor();
  await page.evaluate(() => { const b = document.querySelector('#outputText').getBoundingClientRect(); scrollBy({ top: b.top + b.height / 2, behavior: 'instant' }); });
  await startEdit(page);
  const share = await page.evaluate(() => {
    const b = document.querySelector('.edit-ink').getBoundingClientRect(), field = document.querySelector('#editText');
    return { scrolled: -b.top / b.height, caret: field.selectionStart / field.value.length };
  });
  assert.ok(share.scrolled > 0.35 && share.scrolled < 0.65, JSON.stringify(share));
  assert.ok(share.caret > 0.35 && share.caret < 0.65, JSON.stringify(share));
  assert.deepEqual(errors, []);
  await context.close();
});

test('at 1440 px Escape in the question closes only the question', async () => {
  const { context, page } = await open(SIZES[0], {}, { path: '/?open=r1' });
  await page.locator('#outputText h2').waitFor();
  await startEdit(page);
  await field(page).fill('My change');
  await cancel(page).click();
  await page.getByText('Throw away what you typed?').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByText('Throw away what you typed?').isVisible(), false);
  assert.equal(await field(page).isVisible(), true);
  assert.equal(await field(page).inputValue(), 'My change');
  assert.equal(await cancel(page).evaluate((b) => b === document.activeElement), true);
  await context.close();
});

for (const size of SIZES) {
  test(`at ${size.width} px a failed Save keeps the text and says so in sight, and Save is at the right of her seat`, async () => {
    const { context, page } = await open(size);
    await page.route('**/api/recordings/r1/output', (route) => route.fulfill({ status: 500, body: '' }));
    await page.locator('#outputText h2').waitFor();
    await startEdit(page);
    await field(page).fill('My change');
    await until(async () => assert.ok(await page.evaluate(async () => !!(await import('/lib/light.js')).state().seat?.matches('.edit-seat')), 'she sits at the edit'));
    const [slot, button] = [await page.locator('.edit-seat').boundingBox(), await save(page).boundingBox()];
    assert.ok(slot.x + slot.width <= button.x && Math.abs(slot.y + slot.height / 2 - button.y - button.height / 2) < 8, JSON.stringify([slot, button]));
    await save(page).click();
    await page.getByText('Not saved. Try again.').waitFor();
    assert.equal(await field(page).inputValue(), 'My change');
    assert.equal(await save(page).isEnabled(), true);
    assert.equal(await noScroll(page), true);
    await context.close();
  });
}

test('at 390 px with a short window Save and Cancel stand above the keyboard', async () => {
  const { context, page } = await open({ width: 390, height: 420 });
  await page.addInitScript(() => { // a browser without a keyboard: the test sets what it covers
    const seen = Object.assign(new EventTarget(), { height: innerHeight, offsetTop: 0 });
    Object.defineProperty(window, 'visualViewport', { value: seen });
  });
  await page.reload();
  await page.locator('#outputText h2').waitFor();
  await startEdit(page);
  assert.deepEqual(await barButtons(page), ['Cancel', 'Save']);
  assert.equal(await inSight(save(page)), true);
  const keyboard = (height) => page.evaluate((h) => { visualViewport.height = innerHeight - h; visualViewport.dispatchEvent(new Event('resize')); }, height);
  await keyboard(200);
  for (const button of [save(page), cancel(page)]) { const b = await button.boundingBox(); assert.ok(b.y >= 0 && b.y + b.height <= 220, JSON.stringify(b)); }
  await field(page).fill('half typed');
  await cancel(page).click();
  await page.getByRole('button', { name: 'Throw away' }).click();
  await page.locator('#outputText h2').waitFor();
  assert.equal(await page.locator('.rec-bar').evaluate((e) => e.style.bottom), '');
  assert.deepEqual(await barButtons(page), ['Copy', 'Edit', 'Processed']);
  await context.close();
});

// E2E_SHOTS=<dir> saves the proof images with invented data.
test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const dir = process.env.E2E_SHOTS;
  const shot = async (viewport, name, tab, over = {}) => {
    const { context, page } = await open(viewport, { title: 'Weekly sync', attendees: ['Mara', 'Bram', 'Tess'], tags: ['planning', 'release'], ...over }, { path: '/?open=r1' });
    if (viewport.width < 1024) await page.goto(`${base}/recording.html?id=r1`);
    await page.locator('#outputText h2').waitFor();
    if (tab) await page.getByRole('tab', { name: tab }).click();
    await sleep(600);
    await page.screenshot({ path: `${dir}/${name}.png` });
    await context.close();
  };
  await shot({ width: 1440, height: 900 }, 'read-1440');
  await shot({ width: 1440, height: 900, colorScheme: 'dark' }, 'read-1440-dark');
  await shot({ width: 1440, height: 900 }, 'read-details-1440', 'Details');
  await shot({ width: 390, height: 844 }, 'read-390');
  await shot({ width: 390, height: 844, colorScheme: 'dark' }, 'read-390-dark');
  for (const [size, colorScheme] of [[SIZES[0], 'light'], [SIZES[0], 'dark'], [SIZES[1], 'light'], [SIZES[1], 'dark']]) {
    await shot({ ...size, colorScheme }, `older-${size.width}-${colorScheme}`, null, { outputOutdated: true });
  }
  for (const size of SIZES) {
    const { context, page } = await open(size);
    await page.locator('#outputText h2').waitFor();
    await startEdit(page);
    await sleep(1500); // she flies to Save
    await page.screenshot({ path: `${dir}/field-${size.width}.png` });
    await page.emulateMedia({ colorScheme: 'dark' });
    await sleep(600);
    await page.screenshot({ path: `${dir}/field-${size.width}-dark.png` });
    await page.emulateMedia({ colorScheme: 'light' });
    await field(page).fill('Bram owns the export, ready by Thursday.');
    await page.getByRole('button', { name: 'Save', exact: true }).first().click();
    await page.getByText('Edited by you').waitFor();
    await sleep(600);
    await page.screenshot({ path: `${dir}/edited-${size.width}.png` });
    await context.close();
  }
});

const PHONE = SIZES[1];
const barButtons = (page) => page.locator('.rec-bar button:visible').allInnerTexts().then((list) => list.map((t) => t.trim()));
const toast = (page) => page.locator('#status');

/** Two possible errors. An answer changes its line, as the host does, so the change still waits after the next poll. */
async function twoDoubts(page, rec) {
  const lines = NAMED.split('\n');
  const doubts = [['January', 2], ['Thursday', 3]].map(([heard, line]) => ({ heard, likely: 'Tuesday', lines: [{ line, after: lines[line - 1], state: 'open' }] }));
  await page.route('**/api/recordings/r1/corrections', (route) => route.fulfill({ json: { changes: [], doubts, canEdit: true } }));
  await page.route('**/api/recordings/r1/corrections/*', (route) => {
    const line = Number(route.request().url().split('/').pop());
    const found = doubts.find((d) => d.lines[0].line === line);
    lines[line - 1] = lines[line - 1].replace(found.heard, found.likely);
    Object.assign(found.lines[0], { after: lines[line - 1], state: 'fixed' });
    rec.outputOutdated = true;
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/api/recordings/r1/artifacts/transcript.*', (route) => route.fulfill({ body: lines.join('\n'), contentType: 'text/plain' }));
}

test('at 390 px each tab has its own bar', async () => {
  const { context, page, rec, seen, errors } = await open(PHONE);
  await twoDoubts(page, rec);
  await page.reload();
  await page.locator('#outputText h2').waitFor();
  assert.deepEqual(await barButtons(page), ['Copy', 'Edit', 'Processed']);
  assert.equal(await page.locator('.edit-acts').evaluate((e) => e.hidden), true, 'a closed field shows nothing in the bar');

  await page.getByRole('tab', { name: /Word for word/ }).click();
  await page.locator('.witem').first().waitFor();
  await page.locator('.rec-bar .wl-ans').first().waitFor();
  assert.deepEqual(await barButtons(page), ['Use it', 'Keep', 'Type'], 'the answers of the open row');
  const refreshed = page.waitForResponse('**/api/recordings/r1/artifacts/transcript.*');
  await page.locator('.rec-bar .how-use').click();
  await refreshed;
  await page.locator('.rec-bar').getByRole('button', { name: 'Update the text now' }).waitFor();
  assert.deepEqual(await barButtons(page), ['Update the text now', 'Use it', 'Keep', 'Type']);
  assert.equal(await noScroll(page), true);

  await page.getByRole('tab', { name: 'Details' }).click();
  assert.deepEqual(await barButtons(page), [], 'no Save before a change');
  await page.locator('#title').fill('Changed');
  assert.deepEqual(await barButtons(page), ['Save']);
  await page.getByRole('tab', { name: 'What was said' }).click();
  assert.deepEqual(await barButtons(page), ['Copy', 'Edit', 'Processed']);

  // A wide window gives every action its own place back.
  await page.setViewportSize(SIZES[0]);
  await page.locator('#titleActions').getByRole('button', { name: 'Copy' }).waitFor();
  assert.equal(await page.locator('.rec-bar').isVisible(), false);
  await page.setViewportSize(PHONE);
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.locator('#title').fill('New name');
  await page.locator('.rec-bar').getByRole('button', { name: 'Save' }).click();
  await page.waitForURL(`${base}/`);
  assert.equal(seen.patches.at(-1).title, 'New name');
  assert.deepEqual(errors, []);
  await context.close();
});

test('at 390 px Enter in a field of Details still saves', async () => {
  const { context, page, seen } = await open(PHONE);
  await page.locator('#outputText h2').waitFor();
  await page.getByRole('tab', { name: 'Details' }).click();
  await page.locator('#title').fill('By keyboard');
  await page.locator('#title').press('Enter');
  await page.waitForURL(`${base}/`);
  assert.equal(seen.patches.at(-1).title, 'By keyboard');
  await context.close();
});

for (const size of SIZES) {
  test(`at ${size.width} px Processed goes to the list, which offers Undo`, async () => {
    const { context, page, seen, errors } = await open(size);
    await page.locator('#outputText h2').waitFor();
    await page.getByRole('button', { name: /^Processed/ }).press('Enter');
    await page.waitForURL(`${base}/`);
    await toast(page).getByText('Weekly sync is processed.').waitFor();
    await toast(page).getByRole('button', { name: 'Undo' }).press('Enter');
    await page.getByRole('link', { name: /Weekly sync/ }).waitFor();
    assert.deepEqual(seen.patches, [{ processed: true }, { processed: false }]);
    assert.deepEqual(errors, []);
    await context.close();
  });

  test(`at ${size.width} px a processed recording shows Back to open`, async () => {
    const { context, page, seen } = await open(size, { processedAt: '2026-12-18T09:00:00Z' });
    await page.locator('#outputText h2').waitFor();
    assert.equal(await page.getByRole('button', { name: /^Processed/ }).count(), 0);
    await page.getByRole('button', { name: 'Back to open' }).click();
    await page.getByRole('button', { name: /^Processed/ }).waitFor();
    await page.getByText('Weekly sync is open again.').waitFor();
    assert.deepEqual(seen.patches, [{ processed: false }]);
    assert.match(page.url(), /recording\.html/);
    await context.close();
  });
}

test('in the work area Back to open and the Undo of the list keep the button right', async () => {
  const { context, page, seen } = await open(SIZES[0], { processedAt: '2026-12-18T09:00:00Z' }, { path: '/?open=r1' });
  await page.locator('#outputText h2').waitFor();
  await page.getByRole('button', { name: 'Back to open' }).click();
  await page.getByRole('button', { name: 'Processed, next one' }).waitFor();
  await toast(page).getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: 'Back to open' }).waitFor();
  assert.deepEqual(seen.patches, [{ processed: false }, { processed: true }]);
  await context.close();
});

test('the toast stays while the pointer or the focus is on it, and goes after 8 s', async () => {
  const { context, page } = await open(PHONE);
  await page.clock.install();
  await page.reload();
  await page.locator('#outputText h2').waitFor();
  await page.getByRole('button', { name: 'Processed', exact: true }).click();
  await page.waitForURL(`${base}/`);
  const undo = toast(page).getByRole('button', { name: 'Undo' });
  await undo.hover();
  await page.clock.fastForward(9000);
  assert.equal(await undo.isVisible(), true, 'the pointer is on it');
  await undo.focus();
  await page.mouse.move(0, 0);
  await page.clock.fastForward(9000);
  assert.equal(await undo.isVisible(), true, 'the focus is on it');
  await undo.blur();
  await page.clock.fastForward(7000);
  assert.equal(await undo.isVisible(), true);
  await page.clock.fastForward(2000);
  assert.equal(await undo.count(), 0);
  await context.close();
});

test('at 390 px the last line of the text is free of the bar, and the keyboard reaches the bar', async () => {
  const { context, page } = await open(PHONE);
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: '<p>A line of the text.</p>'.repeat(60) + '<p id="end">The last line.</p>', contentType: 'text/html' }));
  await page.reload();
  await page.locator('#end').waitFor();
  await page.locator('.side-block').last().waitFor();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const room = await page.evaluate(() => ({ bar: document.querySelector('.rec-bar').getBoundingClientRect().top, last: Math.max(...[...document.querySelectorAll('#end, .side-block, .read-side a')].map((e) => e.getBoundingClientRect().bottom)) }));
  assert.ok(room.last <= room.bar, JSON.stringify(room));
  await page.getByRole('tab', { name: 'What was said' }).focus();
  let reached = false;
  for (let i = 0; i < 30 && !reached; i++) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => !!document.activeElement.closest('.rec-bar'));
  }
  assert.equal(reached, true);
  await context.close();
});

test('at 360 px the buttons of the phone bar have the corner of a control, their icons and whole words', async () => {
  for (const colorScheme of ['light', 'dark']) {
    const { context, page } = await open({ width: 360, height: 740, colorScheme });
    await page.locator('#outputText h2').waitFor();
    const buttons = await page.locator('.rec-bar button:visible').evaluateAll((list) => list.map((b) => ({ t: b.textContent.trim(), clipped: b.scrollWidth > b.clientWidth, h: b.getBoundingClientRect().height, radius: getComputedStyle(b).borderTopLeftRadius, icon: b.querySelector('.glyph')?.getClientRects().length, filled: getComputedStyle(b).backgroundColor !== 'rgba(0, 0, 0, 0)' })));
    assert.equal(buttons.length, 3);
    for (const b of buttons) assert.deepEqual([b.clipped, b.h, b.radius, b.icon, b.filled], [false, 48, '12px', 1, true], JSON.stringify(b));
    await context.close();
  }
}); 
