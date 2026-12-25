// Run: node web/e2e/who.e2e.mjs. Who is who: one row per voice, a guess that waits for a press, one voice per screen on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

const REC = { id: 'w1', artifacts: { raw: true, corrected: true }, fileName: 's.m4a', contentType: 'audio/mp4', sizeBytes: 1024, recordedAt: '2026-12-01T10:00:00Z', tags: [], locales: 'en-US', state: 'AwaitingSpeakers', title: 'Roadmap review', attendees: ['Mara', 'Bram', 'Tess'] };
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

const open = async ({ width = 1440, height = 900, clips = 200, labelsOverride, saveStatus = 200, attendees = REC.attendees, scheme = 'light' } = {}) => {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.addInitScript(() => {
    window.__played = []; window.__pauses = 0;
    HTMLMediaElement.prototype.play = function () { window.__played.push(this.src); return Promise.resolve(); };
    HTMLMediaElement.prototype.pause = () => { window.__pauses++; };
  });
  const posts = [];
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: { ...REC, attendees } }));
  await page.route('**/api/recordings/w1/speakers', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { attendees, asking: null, labels: labelsOverride ?? labels() } });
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
  return { context, page, posts };
};
const card = (page, n) => page.locator('.who-card').nth(n);
const played = (page) => page.evaluate(() => window.__played);

const saveButton = (page) => page.locator('#saveNames');
const sent = async (page) => page.waitForFunction(() => !document.getElementById('skipNames').disabled);
const inView = async (page, locator) => {
  const box = await locator.boundingBox(), { height } = page.viewportSize();
  assert.ok(box && box.y >= 0 && box.y + box.height <= height, `in view: ${JSON.stringify(box)} in ${height}`);
};
const shot = async (page, name) => {
  if (!process.env.E2E_SHOTS) return;
  await page.waitForTimeout(1200); // she has landed
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
};
const chip = (page, n, name) => card(page, n).locator('.who-name', { hasText: name });
const pressed = (page) => page.locator('.who-name[aria-pressed="true"]').count();
const none = () => labels().map((l) => ({ ...l, proposal: null }));

test('1440: three voices, the open one has the names, the others are one line, Save is in view', async () => {
  const { context, page } = await open();
  assert.equal(await page.locator('.who-card:visible').count(), 3);
  assert.equal(await page.getByRole('heading', { name: 'Who do you hear?' }).count(), 1);
  assert.equal(await card(page, 0).locator('.who-quote').innerText(), '“Welcome all to the roadmap review”', 'text only');
  assert.deepEqual(await card(page, 0).locator('.who-name').allInnerTexts(), ['I think\nMara', 'Bram', 'Tess', 'Someone else']);
  assert.equal(await card(page, 0).locator('.who-reason').innerText(), 'Opens the meeting.');
  assert.equal(await card(page, 0).getAttribute('aria-current'), 'true');
  assert.equal(await card(page, 1).locator('.who-names').isVisible(), false);
  assert.equal(await card(page, 1).locator('.who-is').innerText(), 'I think Bram');
  assert.equal(await card(page, 2).locator('.who-is').innerText(), 'Not named');
  assert.equal(await card(page, 2).locator('.play').count(), 0, 'no sample: no play button');
  assert.equal(await chip(page, 0, 'Mara').evaluate((e) => getComputedStyle(e).borderTopStyle), 'dashed', 'a guess has a dashed edge');
  assert.equal(await pressed(page), 0, 'a guess is not a choice');
  assert.equal(await saveButton(page).innerText(), 'Use both guesses');
  await inView(page, saveButton(page));
  await inView(page, page.getByRole('button', { name: 'Go on without names' }));
  assert.deepEqual(await played(page), [], 'the first sample does not play by itself');
  for (const b of await page.locator('#speakers button:visible, #speakers a:visible').all()) assert.ok((await b.boundingBox()).height >= 44, await b.innerText());
  await shot(page, 'who-first-1440-light');
  await context.close();
});

test('a guess is saved only after the owner takes it', async () => {
  const { context, page, posts } = await open();
  await chip(page, 0, 'Tess').click();
  assert.equal(await saveButton(page).innerText(), 'Save 1 name');
  await saveButton(page).click();
  await sent(page);
  assert.deepEqual(posts, [['names', { names: { 'Guest-1': 'Tess', 'Guest-2': null, 'Guest-3': null } }]], 'the guess of voice 2 is not sent');
  await context.close();
});

test('Use both guesses takes the guesses and saves them', async () => {
  const { context, page, posts } = await open();
  await page.getByRole('button', { name: 'Use both guesses' }).click();
  await sent(page);
  assert.deepEqual(posts, [['names', { names: { 'Guest-1': 'Mara', 'Guest-2': 'Bram', 'Guest-3': null } }]]);
  await context.close();
});

test('a press on a guess takes it; Someone else sends null', async () => {
  const { context, page, posts } = await open();
  await chip(page, 0, 'Mara').click();
  assert.equal(await card(page, 0).locator('.who-is').innerText(), 'Mara');
  await chip(page, 1, 'Someone else').click();
  assert.equal(await card(page, 1).locator('.who-is').innerText(), 'Someone else');
  await page.getByRole('button', { name: 'Save 1 name' }).click();
  await sent(page);
  assert.deepEqual(posts[0][1].names, { 'Guest-1': 'Mara', 'Guest-2': null, 'Guest-3': null });
  await context.close();
});

test('no guess at all: every voice says so and there is nothing to save yet', async () => {
  const { context, page, posts } = await open({ labelsOverride: none() });
  assert.equal(await card(page, 0).locator('.who-reason').innerText(), 'I do not know this voice.');
  assert.equal(await page.locator('.who-name.guess').count(), 0);
  assert.equal(await saveButton(page).innerText(), 'Save names');
  assert.equal(await saveButton(page).isDisabled(), true);
  await card(page, 0).locator('.who-name').first().focus();
  await page.keyboard.press('Control+Enter'); // nothing to take
  assert.equal(await pressed(page), 0);
  assert.deepEqual(posts, []);
  await page.getByRole('button', { name: 'Go on without names' }).click();
  await sent(page);
  assert.deepEqual(posts, [['skip']]);
  await context.close();
});

test('a failed Go on without names leaves Save off while there is nothing to save', async () => {
  const { context, page } = await open({ labelsOverride: none() });
  await page.route('**/api/recordings/w1/speakers/skip', (route) => route.fulfill({ status: 500, body: '' }));
  await page.getByRole('button', { name: 'Go on without names' }).click();
  await page.getByText('The names were not saved.').waitFor();
  await sent(page);
  assert.equal(await saveButton(page).isDisabled(), true);
  await context.close();
});

test('a name opens the next voice; its sound starts only when the last voice was played by a press', async () => {
  const { context, page } = await open();
  await chip(page, 0, 'Mara').click();
  assert.equal(await card(page, 1).getAttribute('aria-current'), 'true');
  assert.equal(await card(page, 0).getAttribute('aria-current'), null);
  assert.deepEqual(await played(page), [], 'voice 1 was not played: voice 2 stays silent');
  await card(page, 1).getByRole('button', { name: 'Play voice of Guest-2' }).click();
  await page.getByRole('button', { name: 'Stop line 8' }).waitFor();
  const pauses = await page.evaluate(() => window.__pauses);
  await card(page, 0).locator('.who-line').click(); // back to voice 1, which was not played
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.getByRole('button', { name: 'Stop line 2' }).waitFor();
  await chip(page, 0, 'Tess').click();
  assert.equal(await card(page, 1).getAttribute('aria-current'), 'true');
  await page.getByRole('button', { name: 'Stop line 8' }).waitFor();
  assert.ok(await page.evaluate(() => window.__pauses) > pauses, 'the sound before is paused');
  assert.match((await played(page)).at(-1), /\/clips\/speakers\/8$/);
  const count = (await played(page)).length;
  await chip(page, 1, 'Bram').click();
  assert.equal(await card(page, 2).getAttribute('aria-current'), 'true', 'a voice without sample is next');
  await chip(page, 2, 'Someone else').click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'saveNames');
  assert.equal((await played(page)).length, count, 'nothing plays after the last voice');
  await context.close();
});

test('a sample that started by itself does not start the next one', async () => {
  const { context, page } = await open({ labelsOverride: labels().map((l) => ({ ...l, sample: l.excerpts[0] })) });
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.getByRole('button', { name: 'Stop line 2' }).waitFor();
  await chip(page, 0, 'Mara').click();
  await page.getByRole('button', { name: 'Stop line 8' }).waitFor(); // by itself
  const count = (await played(page)).length;
  await chip(page, 1, 'Bram').click();
  assert.equal(await card(page, 2).getAttribute('aria-current'), 'true');
  assert.equal((await played(page)).length, count);
  await context.close();
});

test('speakers that do not load: Save stays off', async () => {
  const { context, page } = await open();
  await page.route('**/api/recordings/w1/speakers', (route) => route.fulfill({ status: 500, body: '' }));
  await page.reload();
  await page.getByText('The speakers did not load.').waitFor();
  assert.equal(await saveButton(page).isDisabled(), true);
  await context.close();
});

test('a press on play of a closed row opens that voice', async () => {
  const { context, page } = await open();
  await card(page, 1).getByRole('button', { name: 'Play voice of Guest-2' }).click();
  await page.getByRole('button', { name: 'Stop line 8' }).waitFor();
  assert.equal(await card(page, 1).getAttribute('aria-current'), 'true');
  await context.close();
});

test('the fairy sits at the open voice and listens while it plays; the wave follows the sample', async () => {
  const { context, page } = await open();
  const state = () => page.evaluate(async () => { const s = (await import('/lib/light.js')).state(); return [s.mood, s.seat?.closest('.who-card')?.getAttribute('aria-label') ?? s.seat?.id ?? null]; });
  const becomes = async (want) => {
    for (let i = 0; i < 40 && JSON.stringify(await state()) !== JSON.stringify(want); i++) await page.waitForTimeout(100);
    assert.deepEqual(await state(), want);
  };
  const heights = () => card(page, 0).locator('.wave span').evaluateAll((s) => s.map((x) => x.style.height));
  await becomes(['ask', 'Guest-1']);
  assert.ok((await heights()).every((h) => h === ''), 'flat before');
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.waitForFunction(() => document.querySelector('.who-card .wave span').style.height);
  await becomes(['listen', 'Guest-1']);
  const h = (await heights()).map((x) => parseInt(x));
  assert.ok(h[0] < h.at(-1), 'quiet start, loud end');
  await card(page, 0).getByRole('button', { name: 'Stop line 2' }).click();
  await becomes(['ask', 'Guest-1']);
  await chip(page, 0, 'Mara').click();
  await becomes(['listen', 'Guest-2']); // voice 1 was played by a press: voice 2 starts
  await context.close();
});

test('eight attendees: Save stays in view', async () => {
  const attendees = ['Mara', 'Bram', 'Tess', 'Noor', 'Ines', 'Pieter', 'Saskia', 'Willem'];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const { context, page } = await open({ width, height, attendees });
    assert.equal(await card(page, 0).locator('.who-name').count(), 9);
    for (const b of await card(page, 0).locator('.who-name').all()) await inView(page, b);
    const low = await card(page, 0).locator('.who-names').boundingBox(), bar = await page.locator('.who-bar').boundingBox();
    assert.ok(low.y + low.height <= bar.y, `the bar covers no name: ${JSON.stringify(low)} ${bar.y}`);
    await shot(page, `who-eight-${width}`);
    if (width < 700) await card(page, 0).locator('.who-name').first().click().then(() => card(page, 1).locator('.who-name').first().waitFor());
    if (width < 700) { await page.getByRole('button', { name: 'Next voice' }).click(); }
    await inView(page, saveButton(page));
    await context.close();
  }
});

test('a clip that does not load says so and the names still work', async () => {
  const { context, page, posts } = await open({ clips: 500 });
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.getByText('The clip did not play. Try again.').waitFor();
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).waitFor();
  await chip(page, 0, 'Mara').click();
  await saveButton(page).click();
  await sent(page);
  assert.equal(posts.at(-1)[1].names['Guest-1'], 'Mara');
  await context.close();
});

test('a failed save keeps all choices; Go on without names calls skip', async () => {
  const { context, page, posts } = await open({ saveStatus: 500 });
  await chip(page, 0, 'Tess').click();
  await page.getByRole('button', { name: 'Save 1 name' }).click();
  await page.getByText('The names were not saved.').waitFor();
  assert.equal(await chip(page, 0, 'Tess').getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Go on without names' }).click();
  await sent(page);
  assert.deepEqual(posts.at(-1), ['skip']);
  await context.close();
});

test('Other parts, More and Ask again stay with the voice', async () => {
  const { context, page, posts } = await open();
  await card(page, 0).getByRole('button', { name: 'Other parts' }).click();
  await card(page, 0).locator('.ctx-line.ref').waitFor();
  assert.equal(await card(page, 0).locator('.ctx-line').count(), 3);
  assert.equal(await card(page, 0).getByRole('button', { name: /^Play line/ }).count(), 3);
  await card(page, 0).getByRole('button', { name: 'Next excerpt' }).click();
  await card(page, 0).getByText('Excerpt 2 of 2').waitFor();
  await card(page, 0).getByRole('button', { name: 'More excerpts' }).click();
  await card(page, 0).getByText('Excerpt 2 of 3').waitFor();
  await card(page, 0).getByRole('button', { name: 'Ask again' }).click();
  await card(page, 0).getByText('I listen to this voice again.').waitFor();
  assert.equal(await card(page, 0).getByRole('button', { name: 'Ask again' }).isDisabled(), true);
  assert.deepEqual(posts.find((p) => p[0] === 'ask'), ['ask', { label: 'Guest-1', lines: [2, 5, 9] }]);
  await context.close();
});

test('409 on the clips hides every play button', async () => {
  const { context, page } = await open({ clips: 409 });
  await card(page, 0).getByRole('button', { name: 'Play voice of Guest-1' }).click();
  await page.waitForFunction(() => !document.querySelector('.who-card .play').offsetParent);
  await context.close();
});

test('the keyboard alone: every voice named and saved', async () => {
  const { context, page, posts } = await open();
  const at = () => page.evaluate(() => document.activeElement.closest('.who-card')?.getAttribute('aria-label') ?? document.activeElement.id);
  await chip(page, 0, 'Mara').focus();
  await page.keyboard.press('Tab'); // Bram
  await page.keyboard.press('Enter'); // voice 1 is Bram; focus moves to voice 2, whose guess is taken now
  assert.equal(await at(), 'Guest-2');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter'); // the first chip: Mara
  assert.equal(await at(), 'Guest-3');
  await page.keyboard.press('Tab'); // Bram
  await page.keyboard.press('Tab'); // Tess
  await page.keyboard.press('Enter');
  assert.equal(await at(), 'saveNames');
  await page.keyboard.press('Enter');
  await sent(page);
  assert.deepEqual(posts.filter((p) => p[0] === 'names'), [['names', { names: { 'Guest-1': 'Bram', 'Guest-2': 'Mara', 'Guest-3': 'Tess' } }]]);
  await context.close();
});

test('Ctrl+Enter takes the guess and goes on, and saves after the last one', async () => {
  const three = labels().map((l, n) => ({ ...l, proposal: { attendee: REC.attendees[n], reason: 'r' } }));
  const { context, page, posts } = await open({ labelsOverride: three });
  await chip(page, 0, 'Mara').focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+Enter');
  await sent(page);
  assert.deepEqual(posts.filter((p) => p[0] === 'names'), [['names', { names: { 'Guest-1': 'Mara', 'Guest-2': 'Bram', 'Guest-3': 'Tess' } }]]);
  await context.close();
});

test('390 x 844: everything of one voice without a scroll, the names low, Back and Next voice in the bar', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page, posts } = await open({ width: 390, height: 844, scheme });
    const here = page.locator('.who-card.active');
    const bar = (name) => page.getByRole('button', { name, exact: true });
    assert.equal(await page.locator('.who-card:visible').count(), 1);
    assert.equal(await page.locator('#labelDots i').count(), 3);
    assert.equal(await page.locator('#voiceCount').innerText(), '1 of 3');
    for (const part of ['.play.voice', '.wave', '.who-quote', '.who-reason', '.who-names']) await inView(page, here.locator(part));
    for (const name of ['Other parts', 'Ask again', 'Change the people']) await inView(page, here.getByRole('button', { name }));
    const names = await here.locator('.who-names').boundingBox(), top = (await page.locator('.who-bar').boundingBox()).y;
    assert.ok(names.y + names.height <= top && top - names.y - names.height < 60, `the names are low, above the bar: ${JSON.stringify(names)} ${top}`);
    assert.equal(await here.locator('.who-names').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length), 2);
    await inView(page, bar('Back'));
    await inView(page, bar('Next voice'));
    await inView(page, saveButton(page));
    assert.ok(names.y + names.height <= (await page.locator('.who-bar').boundingBox()).y, 'the bar covers no name');
    assert.equal(await bar('Back').isDisabled(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const b of await page.locator('#speakers button:visible, #speakers a:visible').all()) assert.ok((await b.boundingBox()).height >= 44, await b.innerText());
    await shot(page, `who-first-390-${scheme}`);
    await bar('Next voice').click();
    await bar('Next voice').click();
    assert.equal(await here.getAttribute('aria-label'), 'Guest-3');
    assert.equal(await bar('Next voice').count(), 0);
    await inView(page, saveButton(page));
    await bar('Back').click();
    await bar('Back').click();
    await chip(page, 0, 'Mara').click();
    await page.waitForFunction(() => document.querySelector('.who-card.active').getAttribute('aria-label') === 'Guest-2');
    await chip(page, 1, 'Bram').click();
    await page.waitForFunction(() => document.querySelector('.who-card.active').getAttribute('aria-label') === 'Guest-3');
    await chip(page, 2, 'Tess').click();
    await inView(page, page.getByRole('button', { name: 'Save 3 names' }));
    assert.ok(await saveButton(page).evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth), 'the text of Save fits');
    await shot(page, `who-last-390-${scheme}`);
    await bar('Back').click();
    await bar('Back').click();
    assert.equal(await here.getAttribute('aria-label'), 'Guest-1, Mara');
    await inView(page, bar('Next voice')); // all named: the other voices stay within reach
    await inView(page, page.getByRole('button', { name: 'Save 3 names' }));
    assert.deepEqual(posts.filter((p) => p[0] === 'names'), []);
    await context.close();
  }
});

test('390 x 844: a voice that was skipped keeps Save in view', async () => {
  const { context, page } = await open({ width: 390, height: 844 });
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Next voice' }).click();
  await chip(page, 2, 'Tess').click();
  await page.waitForFunction(() => document.querySelector('.who-card.active').getAttribute('aria-label') === 'Guest-1');
  await inView(page, page.getByRole('button', { name: 'Save 1 name' }));
  await context.close();
});

test('eight voices: the open voice is above the bar', async () => {
  const many = Array.from({ length: 8 }, (_, n) => ({ ...labels()[0], label: `Guest-${n + 1}`, excerpts: [ex(`Guest-${n + 1}`, 2, 'Hello')] }));
  const { context, page } = await open({ height: 720, labelsOverride: many });
  for (let n = 0; n < 7; n++) {
    await chip(page, n, 'Someone else').click();
    const open = await card(page, n + 1).boundingBox(), bar = await page.locator('.who-bar').boundingBox();
    assert.ok(open.y + open.height <= bar.y + 1, `voice ${n + 2} is above the bar: ${JSON.stringify(open)} ${bar.y}`);
  }
  await context.close();
});

test('the last voice before Save at 1440, and both screens in the dark', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ scheme });
    if (scheme === 'dark') await shot(page, 'who-first-1440-dark');
    await chip(page, 0, 'Mara').click();
    await chip(page, 1, 'Bram').click();
    await inView(page, page.getByRole('button', { name: 'Save 2 names' }));
    await shot(page, `who-last-1440-${scheme}`);
    await context.close();
  }
});

for (const width of [820, 360]) {
  test(`${width} px: no sideways scroll, targets of 44 px`, async () => {
    const { context, page } = await open({ width, height: 844 });
    assert.equal(await page.locator('.who-card:visible').count(), width > 700 ? 3 : 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const b of await page.locator('#speakers button:visible, #speakers a:visible').all()) assert.ok((await b.boundingBox()).height >= 44);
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
  await page.waitForFunction(() => [...document.querySelectorAll('.who-card')].some((c) => c.textContent.includes('Ines')));
  assert.deepEqual(patches[0].attendees, ['Mara', 'Ines']);
  assert.deepEqual(await card(page, 0).locator('.who-name').allInnerTexts(), ['I think\nMara', 'Ines', 'Someone else']);
  await context.close();
});

test('360 px: the bar has one row, Save stands above it until the last voice, and no button text is cut off', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ width: 360, height: 740, scheme });
    const rows = () => page.locator('.who-bar button:visible').evaluateAll((list) => list.map((b) => ({ t: b.textContent, y: Math.round(b.getBoundingClientRect().y), clipped: b.scrollWidth > b.clientWidth, h: b.getBoundingClientRect().height, radius: getComputedStyle(b).borderTopLeftRadius })));
    const check = async (above, row) => {
      const all = await rows();
      for (const b of all) assert.deepEqual([b.clipped, b.h, b.radius], [false, 48, '12px'], `${b.t} ${JSON.stringify(b)}`);
      const low = Math.max(...all.map((b) => b.y));
      assert.deepEqual(all.filter((b) => b.y === low).map((b) => b.t), row);
      assert.deepEqual(all.filter((b) => b.y < low).map((b) => b.t), above);
    };
    await check(['Use both guesses'], ['Back', 'No names', 'Next voice']);
    assert.equal(await saveButton(page).evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'a text button');
    const bad = (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    assert.deepEqual(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), []);
    await chip(page, 0, 'Mara').click();
    await page.waitForFunction(() => document.querySelector('.who-card.active').getAttribute('aria-label') === 'Guest-2');
    await chip(page, 1, 'Bram').click();
    await page.waitForFunction(() => document.querySelector('.who-card.active').getAttribute('aria-label') === 'Guest-3');
    await chip(page, 2, 'Tess').click();
    await check([], ['Back', 'No names', 'Save 3 names']);
    await context.close();
  }
});
