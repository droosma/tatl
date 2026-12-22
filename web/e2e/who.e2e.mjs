// Run: node web/e2e/who.e2e.mjs. The speakers card: all voices together, the next sample after a choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const REC = { id: 'w1', fileName: 's.m4a', contentType: 'audio/mp4', sizeBytes: 1024, recordedAt: '2026-12-01T10:00:00Z', tags: [], locales: 'en-US', state: 'AwaitingSpeakers', title: 'Roadmap review', attendees: ['Mara', 'Bram', 'Tess'] };
const ex = (label, line, text) => ({ label, line, context: [{ line: line - 1, label: 'Guest-9', text: `before ${line}` }, { line, label, text }, { line: line + 1, label: 'Guest-9', text: `after ${line}` }] });
const labels = () => [
  { label: 'Guest-1', proposal: { attendee: 'Mara', reason: 'Opens the meeting' }, saved: null, sample: { line: 2 }, excerpts: [ex('Guest-1', 2, 'Welcome all to the roadmap review'), ex('Guest-1', 5, 'Next item')], hasMore: true },
  { label: 'Guest-2', proposal: { attendee: 'Bram', reason: 'Talks about tests' }, saved: null, sample: { line: 8 }, excerpts: [ex('Guest-2', 8, 'The tests pass')], hasMore: false },
  { label: 'Guest-3', proposal: { attendee: null, reason: 'Unclear' }, saved: null, sample: null, excerpts: [ex('Guest-3', 12, 'No sample here')], hasMore: false },
];
const wav = () => {
  const n = 1600, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24); buf.writeUInt32LE(32000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(i < n / 2 ? 3000 : 20000, 44 + i * 2);
  return buf;
};

const open = async ({ width = 1440, height = 900, clips = 200, labelsOverride, saveStatus = 200 } = {}) => {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.addInitScript(() => {
    window.__played = []; window.__pauses = 0;
    HTMLMediaElement.prototype.play = function () { window.__played.push(this.src); return Promise.resolve(); };
    HTMLMediaElement.prototype.pause = () => { window.__pauses++; };
  });
  const posts = [];
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: REC }));
  await page.route('**/api/recordings/w1/speakers', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { attendees: REC.attendees, asking: null, labels: labelsOverride ?? labels() } });
    posts.push(['names', route.request().postDataJSON()]);
    route.fulfill({ status: saveStatus, body: '' });
  });
  await page.route('**/api/recordings/w1/speakers/skip', (route) => { posts.push(['skip']); route.fulfill({ status: 200, body: '' }); });
  await page.route('**/api/recordings/w1/speakers/ask', (route) => { posts.push(['ask', route.request().postDataJSON()]); route.fulfill({ status: 202, body: '' }); });
  await page.route('**/api/recordings/w1/speakers/excerpts?**', (route) => route.fulfill({ json: { excerpts: [ex('Guest-1', 9, 'More')], hasMore: false } }));
  await page.route('**/api/recordings/w1/clips', (route) => { posts.push(['clip', route.request().postDataJSON()]); route.fulfill({ status: clips, body: '' }); });
  await page.route('**/api/recordings/w1/clips/speakers/*', (route) => route.fulfill({ status: 200, contentType: 'audio/wav', body: wav() }));
  await page.goto(`${base}/recording.html?id=w1`);
  await page.locator('.who-card').first().waitFor();
  if (process.env.E2E_SHOTS) await page.emulateMedia({ colorScheme: process.env.E2E_DARK ? 'dark' : 'light' });
  return { context, page, posts };
};
const card = (page, n) => page.locator('.who-card').nth(n);
const played = (page) => page.evaluate(() => window.__played);

test('wide: every voice is visible with play, wave, quote and a chip per attendee; Someone else is last', async () => {
  const { context, page } = await open();
  assert.equal(await page.locator('.who-card:visible').count(), 3);
  assert.equal(await card(page, 0).locator('.who-quote').innerText(), '“Welcome all to the roadmap review”', 'text only');
  assert.deepEqual(await card(page, 0).locator('.who-name').allInnerTexts(), ['Mara\nI think', 'Bram', 'Tess', 'Someone else']);
  assert.equal(await card(page, 0).locator('.who-reason').innerText(), 'Opens the meeting');
  assert.equal(await card(page, 2).locator('.play').count(), 0, 'no sample: no large button');
  assert.equal(await card(page, 2).locator('.who-quote').innerText(), '“No sample here”');
  assert.equal(await page.getByRole('button', { name: 'Save 3 names' }).count(), 1);
  assert.equal(await card(page, 0).getAttribute('aria-current'), 'true');
  assert.deepEqual((await played(page)), [], 'the first sample does not play by itself');
  for (const b of await page.locator('#speakers button:visible, #speakers summary:visible').all()) assert.ok((await b.boundingBox()).height >= 44, await b.innerText());
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/who-1440-${process.env.E2E_DARK ? 'dark' : 'light'}.png`, fullPage: true });
  await context.close();
});

test('Save at once sends the proposals; Someone else sends null', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'Save 3 names' }).click();
  await page.waitForFunction(() => !document.getElementById('saveNames').disabled);
  assert.deepEqual(posts, [['names', { names: { 'Guest-1': 'Mara', 'Guest-2': 'Bram', 'Guest-3': 'Tess' } }]]);
  posts.length = 0;
  await card(page, 2).getByRole('button', { name: 'Someone else' }).click();
  await page.getByRole('button', { name: 'Save 2 names' }).click();
  await page.waitForFunction(() => !document.getElementById('saveNames').disabled);
  assert.equal(posts[0][1].names['Guest-3'], null);
  await context.close();
});

test('a choice stops the sound, plays the next sample and marks the next card; the last choice focuses Save and plays nothing', async () => {
  const { context, page } = await open();
  const frame = async (n) => { if (process.env.E2E_FRAMES) await page.locator('#speakers').screenshot({ path: `${process.env.E2E_FRAMES}/f${n}.png` }); };
  await frame(0);
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.getByRole('button', { name: 'Stop line 2' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.who-card .wave span').style.height);
  await frame(1);
  assert.match((await played(page)).at(-1), /\/clips\/speakers\/2$/);
  const pauses = await page.evaluate(() => window.__pauses);
  await card(page, 0).getByRole('button', { name: 'Bram' }).click();
  await page.getByRole('button', { name: 'Stop line 8' }).waitFor();
  await frame(2);
  assert.ok(await page.evaluate(() => window.__pauses) > pauses, 'the sound of 1 is paused');
  assert.match((await played(page)).at(-1), /\/clips\/speakers\/8$/);
  assert.equal(await card(page, 1).getAttribute('aria-current'), 'true');
  assert.equal(await card(page, 0).getAttribute('aria-current'), null);
  const count = (await played(page)).length;
  await card(page, 1).getByRole('button', { name: 'Bram' }).click();
  assert.equal(await card(page, 2).getAttribute('aria-current'), 'true', 'a voice without sample is next');
  await card(page, 2).getByRole('button', { name: 'Tess' }).click();
  await frame(3);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'saveNames');
  assert.equal((await played(page)).length, count, 'nothing plays after the last voice');
  await context.close();
});

test('the wave follows the sample once it plays', async () => {
  const { context, page } = await open();
  const heights = () => card(page, 0).locator('.wave span').evaluateAll((s) => s.map((x) => x.style.height));
  assert.ok((await heights()).every((h) => h === ''), 'flat before');
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.waitForFunction(() => document.querySelector('.who-card .wave span').style.height);
  const h = (await heights()).map((x) => parseInt(x));
  assert.ok(h[0] < h[23], 'quiet start, loud end');
  await context.close();
});

test('Go on without names calls skip; a failed save keeps all choices', async () => {
  const { context, page, posts } = await open({ saveStatus: 500 });
  await card(page, 0).getByRole('button', { name: 'Tess' }).click();
  await page.getByRole('button', { name: 'Save 3 names' }).click();
  await page.getByText('The names were not saved.').waitFor();
  assert.equal(await card(page, 0).getByRole('button', { name: 'Tess' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await card(page, 1).getByRole('button', { name: 'Bram' }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Go on without names' }).click();
  await page.waitForFunction(() => !document.getElementById('skipNames').disabled);
  assert.deepEqual(posts.at(-1), ['skip']);
  await context.close();
});

test('Other parts, More and Ask Claude again stay in the card', async () => {
  const { context, page, posts } = await open();
  await card(page, 0).getByText('Other parts').click();
  await card(page, 0).locator('.ctx-line.ref').waitFor();
  assert.equal(await card(page, 0).locator('.ctx-line').count(), 3);
  assert.equal(await card(page, 0).getByRole('button', { name: /^Play line/ }).count(), 3);
  await card(page, 0).getByRole('button', { name: 'Next excerpt' }).click();
  await card(page, 0).getByText('Excerpt 2 of 2').waitFor();
  await card(page, 0).getByRole('button', { name: 'More excerpts' }).click();
  await card(page, 0).getByText('Excerpt 2 of 3').waitFor();
  await card(page, 0).getByRole('button', { name: 'Ask Claude again' }).click();
  await page.getByRole('button', { name: 'Asking Claude…' }).first().waitFor();
  assert.deepEqual(posts.find((p) => p[0] === 'ask'), ['ask', { label: 'Guest-1', lines: [2, 5, 9] }]);
  await context.close();
});

test('409 on the clips hides every play button', async () => {
  const { context, page } = await open({ clips: 409 });
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.waitForFunction(() => !document.querySelector('.who-card .play').offsetParent);
  await context.close();
});

test('keyboard only: every voice named and saved', async () => {
  const { context, page, posts } = await open();
  await card(page, 0).getByRole('button', { name: 'Mara' }).focus();
  await page.keyboard.press('Tab'); // Bram
  await page.keyboard.press('Enter'); // choose Bram for voice 1; focus moves to voice 2
  assert.equal(await page.evaluate(() => document.activeElement.closest('.who-card').getAttribute('aria-label')), 'Guest-2');
  await page.keyboard.press('Control+Enter'); // confirm the next free name (Mara) for voice 2
  assert.equal(await page.evaluate(() => document.activeElement.closest('.who-card').getAttribute('aria-label')), 'Guest-3');
  await page.keyboard.press('Control+Enter'); // last voice: saves
  await page.waitForFunction(() => !document.getElementById('saveNames').disabled);
  assert.deepEqual(posts.filter((p) => p[0] === 'names'), [['names', { names: { 'Guest-1': 'Bram', 'Guest-2': 'Mara', 'Guest-3': 'Tess' } }]]);
  await context.close();
});

for (const width of [820, 390, 360]) {
  test(`${width} px: no sideways scroll, targets of 44 px, ${width >= 760 ? 'all voices' : 'one voice'}`, async () => {
    const { context, page } = await open({ width, height: 844 });
    assert.equal(await page.locator('.who-card:visible').count(), width >= 760 ? 3 : 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const b of await page.locator('#speakers button:visible, #speakers summary:visible, #speakers .who-nav a:visible').all()) assert.ok((await b.boundingBox()).height >= 44);
    if (width < 700) {
      assert.equal(await page.locator('#labelDots .dot').count(), 3);
      assert.equal(await card(page, 0).locator('.who-names').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length), 2);
      await card(page, 0).getByRole('button', { name: 'Tess' }).click();
      assert.equal(await page.locator('.who-card:visible').getAttribute('aria-label'), 'Guest-2');
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      assert.equal(await page.locator('.who-card:visible').getAttribute('aria-label'), 'Guest-1');
      if (process.env.E2E_SHOTS && width === 390) { await page.emulateMedia({ colorScheme: 'dark' }); await page.screenshot({ path: `${process.env.E2E_SHOTS}/who-390-dark.png`, fullPage: true }); }
    }
    await context.close();
  });
}

test('The right name is not here: the link opens Details with focus in attendees; Save brings the card back with the new names', async () => {
  const { context, page } = await open();
  let rec = { ...REC, attendees: ['Mara', 'Peter'], artifacts: { raw: true } };
  const patches = [];
  await page.route('**/api/recordings/w1', (route) => {
    if (route.request().method() === 'PATCH') {
      patches.push(route.request().postDataJSON());
      rec = { ...rec, attendees: patches.at(-1).attendees, state: 'Queued' };
      return route.fulfill({ json: rec });
    }
    if (rec.state === 'Queued') rec = { ...rec, state: 'AwaitingSpeakers' }; // the next poll: the fake pipeline brought new proposals
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/w1/speakers', (route) => route.fulfill({ json: { attendees: rec.attendees, asking: null, labels: labels() } }));
  await page.routeWebSocket('**/api/live', (ws) => ws.close()); // no live push: the 5 s poll brings the new state
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] }));
  await page.goto(`${base}/?open=w1`); // the work pane: on recording.html, Save of the details returns to the list
  await page.locator('.who-card').first().waitFor();
  const shot = (name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
  await shot('who-change-card-1440');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot('who-change-card-390');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'The right name is not here? Change the people' }).click();
  await shot('who-change-details-1440');
  assert.equal(await page.getByRole('tab', { name: 'Details' }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'attendees');
  await page.getByRole('button', { name: /Remove Peter/ }).click();
  await page.locator('#attendees').fill('Ines');
  await page.locator('#attendees').press('Enter');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.who-card')].some((c) => c.innerText.includes('Ines')));
  assert.deepEqual(patches[0].attendees, ['Mara', 'Ines']);
  assert.deepEqual(await card(page, 0).locator('.who-name').allInnerTexts(), ['Mara\nI think', 'Ines', 'Someone else']);
  await context.close();
});
