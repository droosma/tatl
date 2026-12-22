// Run: node web/e2e/read.e2e.mjs. The read view of a finished recording: text, people, tags, downloads, details and the phone bar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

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
  artifacts: { raw: true, corrected: true, output: true },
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
  seen.patches = []; seen.posts = [];
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] }));
  await page.route('**/api/recordings/r1', (route) => {
    if (route.request().method() === 'PATCH') { const body = route.request().postDataJSON(); seen.patches.push(body); Object.assign(rec, body); return route.fulfill({ json: rec }); }
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: OUTPUT, contentType: 'text/html' }));
  await page.route('**/api/recordings/r1/artifacts/**', (route) => route.fulfill({ body: route.request().url().includes('named') ? NAMED : 'text', contentType: 'text/plain' }));
  await page.route('**/api/recordings/r1/corrections', (route) => route.fulfill({ json: { changes: [{ line: 2, before: 'exsport', after: 'export' }], doubts: [], canEdit: true } }));
  await page.route('**/api/recordings/r1/clips', (route) => route.fulfill({ status: 200, body: '' }));
  await page.route('**/api/recordings/r1/clips/**', (route) => route.fulfill({ status: 200, body: 'x', contentType: 'audio/wav' }));
  await page.route(/\/api\/recordings\/r1\/(retry|output-html|speakers\/reopen|speakers\/start)$/, (route) => { seen.posts.push(new URL(route.request().url()).pathname.split('/').slice(4).join('/')); return route.fulfill({ status: 202, body: '' }); });
  await page.routeWebSocket('**/api/live', (ws) => ws.close()); // no socket: the view polls every 5 s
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
  await page.locator('#form button[type=submit]').click();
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

test('on a phone Copy and Processed sit in a fixed bar and Processed marks and goes to the list', async () => {
  const { context, page, seen } = await open({ width: 390, height: 800 });
  await page.locator('#outputText').waitFor();
  const bar = await page.locator('.read-actions').evaluate((e) => { const b = e.getBoundingClientRect(); return { position: getComputedStyle(e).position, bottom: b.bottom, h: innerHeight }; });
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
  await page.locator('#form button[type=submit]').click();
  await page.locator('#paneTitle', { hasText: 'Renamed sync' }).waitFor();
  await page.getByRole('link', { name: /Renamed sync/ }).waitFor();
  await page.getByRole('tab', { name: 'What was said' }).click();
  await page.getByRole('button', { name: 'Processed, next one' }).click();
  await sleep(300);
  assert.ok(seen.patches.some((p) => p.processed === true));
  await context.close();
});

// E2E_SHOTS=<dir> saves the proof images with invented data.
test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const dir = process.env.E2E_SHOTS;
  const shot = async (viewport, name, tab) => {
    const { context, page } = await open(viewport, { title: 'Weekly sync', attendees: ['Mara', 'Bram', 'Tess'], tags: ['planning', 'release'] }, { path: '/?open=r1' });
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
});
