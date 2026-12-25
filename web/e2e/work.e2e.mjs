// Run: node web/e2e/work.e2e.mjs. Every recording opens in the work area from 1024 px, and a save goes on to the next one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, faults, sleep, until } from './harness.mjs';

const at = (day) => `2026-12-${day}T10:05:00Z`;
const rec = (id, title, state, day, extra = {}) => ({ id, title, state, uploadedAt: at(day), recordedAt: at(day), attendees: ['Mara', 'Bram'], tags: [], locales: 'en-US', fileName: 'a.m4a', contentType: 'audio/mp4', sizeBytes: 10, ...(state === 'Done' ? { artifacts: { raw: true, corrected: true, output: true } } : {}), ...extra });
const labels = [{ label: 'Guest-1', proposal: { attendee: 'Mara', reason: 'Opens the meeting' }, saved: null, sample: null, excerpts: [], hasMore: false }];

async function wire(data, { names = [], answers = [] } = {}) {
  const context = await browser.newContext(data.options);
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const find = (url) => data.list.find((r) => url.includes(`/api/recordings/${r.id}`));
  await page.route('**/api/recordings', (route) => route.fulfill({ json: data.list }));
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: find(route.request().url()) ?? {}, status: find(route.request().url()) ? 200 : 404 }));
  await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: `<h3>Output of ${find(route.request().url())?.title}</h3>`, contentType: 'text/html' }));
  await page.route('**/api/recordings/*/speakers', (route) => {
    const r = find(route.request().url());
    if (route.request().method() === 'GET') return route.fulfill({ json: { attendees: ['Mara', 'Bram'], asking: null, labels } });
    names.push(r.id);
    r.state = 'Writing';
    return route.fulfill({ status: 200, body: '' });
  });
  await page.route('**/api/recordings/*/questions', (route) => route.fulfill({ json: { keptAnswers: 0, questions: [{ text: 'Who owns the budget?', kind: 'identity', options: [], lines: [], context: [] }] } }));
  await page.route('**/api/recordings/*/answers', (route) => { const r = find(route.request().url()); answers.push(r.id); r.state = 'Writing'; return route.fulfill({ status: 200, body: '' }); });
  await page.route('**/api/recordings/*/artifacts/**', (route) => route.fulfill({ status: 404, body: '' }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }] }));
  return { context, page };
}
const list = () => [
  rec('a', 'Alpha call', 'AwaitingSpeakers', '05'),
  rec('b', 'Bravo call', 'AwaitingAnswers', '04'),
  rec('d1', 'Delta sync', 'Done', '03'),
  rec('d2', 'Echo sync', 'Done', '02'),
  rec('t', 'Type wait', 'AwaitingType', '06'),
  rec('w', 'Busy one', 'Writing', '07'),
  rec('k', 'Blocked one', 'BlockedAuth', '08'),
  rec('f', 'Failed one', 'Failed', '09'),
];
const home = async (viewport, data = { list: list() }, extra) => {
  const { colorScheme, ...size } = viewport;
  data.options = { viewport: size, colorScheme };
  const w = await wire(data, extra);
  await w.page.goto(`${base}/`);
  await w.page.locator('#recordings li').first().waitFor();
  return { ...w, data };
};
const title = (page) => page.locator('#paneTitle').innerText();
const row = (page, name) => page.getByRole('link', { name: new RegExp(name) });

test('a click opens every state in the work area and a reload shows it again', async () => {
  const { context, page } = await home({ width: 1440, height: 900 });
  for (const [id, name] of [['a', 'Alpha call'], ['b', 'Bravo call'], ['t', 'Type wait'], ['w', 'Busy one'], ['k', 'Blocked one'], ['f', 'Failed one'], ['d1', 'Delta sync']]) {
    await row(page, name).click();
    await page.waitForFunction((n) => document.getElementById('paneTitle').textContent === n, name);
    assert.equal(new URL(page.url()).pathname, '/');
    assert.equal(new URL(page.url()).searchParams.get('open'), id);
    if (id === 'd1') await page.locator('#paneBody h3').waitFor(); else await page.locator('#paneBody .rec-view ' + (id === 'a' ? '.who-card.active' : id === 'b' ? '#questions' : '#pipeline')).waitFor(); // the voices and the questions have no status card
  }
  await row(page, 'Failed one').click();
  await page.locator('#paneBody .rec-view #pipeline').waitFor();
  await page.reload();
  await page.locator('#paneBody .rec-view #pipeline').waitFor();
  assert.equal(await title(page), 'Failed one');
  assert.equal(await page.locator('#paneOpen').getAttribute('aria-label'), 'Open on its own page');
  await context.close();
});

test('no id is used twice while a view is open', async () => {
  const { context, page } = await home({ width: 1440, height: 900 });
  await row(page, 'Alpha call').click();
  await page.locator('#speakers .who-card').waitFor();
  const twice = await page.evaluate(() => { const seen = {}, dup = []; for (const e of document.querySelectorAll('[id]')) { if (seen[e.id]) dup.push(e.id); seen[e.id] = 1; } return dup; });
  assert.deepEqual(twice, []);
  await context.close();
});

test('names saved: the next recording opens, its title has the focus, the toast names it', async () => {
  const names = [];
  const data = { list: [rec('a', 'Alpha call', 'AwaitingSpeakers', '05'), rec('b', 'Bravo call', 'AwaitingAnswers', '04')] };
  const { context, page } = await home({ width: 1440, height: 900 }, data, { names });
  await row(page, 'Alpha call').click();
  await page.locator('#saveNames').click();
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Bravo call');
  assert.deepEqual(names, ['a']);
  assert.equal(await page.locator('#status').innerText(), 'Thank you. I write it up now. Next: Bravo call.');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'paneTitle');
  await page.locator('#questions').waitFor();
  await context.close();
});

test('the last save stays open and shows the progress', async () => {
  const data = { list: [rec('a', 'Alpha call', 'AwaitingSpeakers', '05'), rec('d1', 'Delta sync', 'Done', '03')] };
  const { context, page } = await home({ width: 1440, height: 900 }, data);
  await row(page, 'Alpha call').click();
  await page.locator('#saveNames').click();
  await page.locator('#state', { hasText: /\S/ }).waitFor();
  await page.waitForFunction(() => /Writing|write|Writ/i.test(document.getElementById('state').textContent));
  assert.equal(await title(page), 'Alpha call');
  assert.equal(await page.locator('#status').innerText(), 'Thank you. I write it up now.');
  await context.close();
});

test('typed text: a click on another row asks first, Cancel keeps the text', async () => {
  const { context, page } = await home({ width: 1440, height: 900 });
  const asked = [];
  let accept = false;
  page.on('dialog', (d) => { asked.push(d.message()); return accept ? d.accept() : d.dismiss(); });
  await row(page, 'Bravo call').click();
  await page.locator('.q-own input').fill('The finance team');
  await row(page, 'Alpha call').click();
  await sleep(300);
  assert.equal(asked.length, 1);
  assert.equal(await title(page), 'Bravo call');
  assert.equal(await page.locator('.q-own input').inputValue(), 'The finance team');
  accept = true;
  await row(page, 'Alpha call').click();
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Alpha call');
  await context.close();
});

test('three fast clicks leave only the last recording', async () => {
  const { context, page } = await home({ width: 1440, height: 900 });
  await row(page, 'Alpha call').click();
  await row(page, 'Busy one').click();
  await row(page, 'Failed one').click();
  await page.locator('#paneBody .rec-view #pipeline').waitFor();
  await sleep(500);
  assert.equal(await title(page), 'Failed one');
  assert.equal(await page.locator('#paneBody .rec-view').count(), 1);
  assert.equal(await page.locator('#speakers').isVisible(), false);
  await context.close();
});

test('Processed, next one goes through the finished recordings and ends empty', async () => {
  const data = { list: [rec('d1', 'Delta sync', 'Done', '03'), rec('d2', 'Echo sync', 'Done', '02')], patches: [] };
  const { context, page } = await home({ width: 1440, height: 900 }, data);
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const r = data.list.find((x) => route.request().url().endsWith(x.id));
    r.processedAt = at('10');
    return route.fulfill({ json: r });
  });
  await row(page, 'Delta sync').click();
  await page.locator('#paneBody h3').waitFor();
  await page.getByRole('button', { name: 'Processed, next one' }).click();
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Echo sync');
  await page.getByRole('button', { name: 'Processed, next one' }).click();
  await page.locator('.pane-empty', { hasText: 'All told. Nothing left to read.' }).waitFor();
  assert.equal(await page.locator('.pane-empty').isVisible(), true);
  await context.close();
});

test('the Start card starts the walk, and Later closes the view', async () => {
  const { context, page } = await home({ width: 1024, height: 900 }); // the narrow view shows the Later link
  await page.locator('#startWalk').click();
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Blocked one');
  await row(page, 'Alpha call').click();
  await page.locator('#laterLink').click();
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  assert.equal(new URL(page.url()).pathname, '/');
  await context.close();
});

const looks = (page, selectors) => page.evaluate((list) => list.map((sel) => {
  const node = document.querySelector(sel);
  if (!node) return sel + ' missing';
  const c = getComputedStyle(node);
  return [sel, ...['listStyleType', 'marginTop', 'marginBottom', 'paddingLeft', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight'].map((k) => c[k])].join('|');
}), selectors);

test('the view looks the same in the work area as on recording.html', async () => {
  const { context, page } = await home({ width: 1440, height: 900 });
  const parts = ['#steps', '#steps li', '#form', '#form p', '#form label', '#form input', '#recStatus', '#speakers .who-card', '#speakers .who-card ul', '#speakers .who-card h3', '#speakers .who-card button'];
  const seen = {};
  for (const [id, name] of [['w', 'Busy one'], ['a', 'Alpha call']]) {
    await row(page, name).click();
    await page.locator('#paneBody .rec-view #form').waitFor({ state: 'attached' });
    if (id === 'a') await page.locator('#speakers .who-card').waitFor();
    if (id === 'w') await page.locator('#steps:not([hidden])').waitFor();
    await sleep(400);
    seen[id] = await looks(page, parts);
    const own = page;
    await own.goto(`${base}/recording.html?id=${id}`);
    await own.locator('#form').waitFor({ state: 'attached' });
    if (id === 'w') await own.locator('#steps:not([hidden])').waitFor();
    await sleep(400);
    if (id === 'a') await own.locator('#speakers .who-card').waitFor();
    const page2 = await looks(own, parts);
    await page.goto(`${base}/`);
    await page.locator('#recordings li').first().waitFor();
    assert.deepEqual(seen[id].filter((l) => !l.includes('missing')), page2.filter((l) => !l.includes('missing')), `state ${id}`);
  }
  await context.close();
});

test('a click on the tick, the pick icon or the delete button of another row does not ask', async () => {
  const { context, page } = await home({ width: 1440, height: 900 });
  const asked = [];
  page.on('dialog', (d) => { asked.push(d.message()); return d.dismiss(); });
  await row(page, 'Bravo call').click();
  await page.locator('.q-own input').fill('The finance team');
  await page.getByRole('button', { name: /Mark Delta sync as/ }).click();
  await page.getByRole('button', { name: 'Select Alpha call' }).click();
  await page.getByRole('button', { name: 'Delete Echo sync' }).click({ force: true });
  await sleep(300);
  assert.deepEqual(asked, []);
  assert.equal(await title(page), 'Bravo call');
  assert.equal(await page.locator('.q-own input').inputValue(), 'The finance team');
  await context.close();
});

for (const width of [1440, 1024]) {
  test(`the speakers card does not overflow in the work area at ${width} px`, async () => {
    const { context, page } = await home({ width, height: 900 });
    await row(page, 'Alpha call').click();
    await page.locator('#speakers .who-card').waitFor();
    const over = await page.evaluate(() => {
      const pane = document.getElementById('pane').getBoundingClientRect(), card = document.getElementById('speakers').getBoundingClientRect();
      return { left: card.left < pane.left - 1, right: card.right > pane.right + 1, page: document.documentElement.scrollWidth > innerWidth };
    });
    assert.deepEqual(over, { left: false, right: false, page: false });
    await context.close();
  });
}

for (const width of [1023, 390]) {
  test(`at ${width} px a row opens its page and a save opens the next recording`, async () => {
    const names = [];
    const { context, page } = await home({ width, height: 800 }, undefined, { names });
    await row(page, 'Alpha call').click();
    await page.waitForURL(/recording\.html\?id=a/);
    await page.locator('#saveNames').click();
    await page.waitForURL(/recording\.html\?id=(b|t|w|k|f)/);
    assert.deepEqual(names, ['a']);
    await page.locator('#recStatus', { hasText: 'Thank you. I write it up now. Next:' }).waitFor();
    await context.close();
  });
}

// E2E_SHOTS=<dir> saves the proof images with invented data: three pictures and the frames of the save-names walk.
test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  const dir = process.env.E2E_SHOTS;
  const data = { list: [rec('a', 'Roadmap review', 'AwaitingSpeakers', '05'), rec('b', 'Budget talk', 'AwaitingAnswers', '04'), rec('d1', 'Weekly sync', 'Done', '03'), rec('w', 'Customer call', 'Writing', '06'), rec('f', 'Site visit', 'Failed', '07', { failureCode: 'internal' })] };
  const light = await home({ width: 1440, height: 900 }, data);
  await row(light.page, 'Roadmap review').click();
  await light.page.locator('#speakers .who-card').waitFor();
  await sleep(500);
  await light.page.screenshot({ path: `${dir}/work-names-1440.png` });
  await row(light.page, 'Site visit').click();
  await light.page.locator('#pipeline.tone-bad, #pipeline').waitFor();
  await sleep(700);
  await light.page.screenshot({ path: `${dir}/work-failed-1440.png` });
  await row(light.page, 'Roadmap review').click();
  await light.page.locator('#speakers .who-card').waitFor();
  await sleep(300);
  await light.page.screenshot({ path: `${dir}/frame-1.png` });
  await light.page.locator('#saveNames').click();
  await light.page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Budget talk');
  await sleep(150);
  await light.page.screenshot({ path: `${dir}/frame-2.png` });
  await sleep(900);
  await light.page.screenshot({ path: `${dir}/frame-3.png` });
  await light.context.close();
  const dark = await home({ width: 1440, height: 900, colorScheme: 'dark' }, data);
  await row(dark.page, 'Customer call').click();
  await dark.page.locator('#pipeline').waitFor();
  await sleep(900);
  await dark.page.screenshot({ path: `${dir}/work-working-1440-dark.png` });
  await dark.context.close();
  const fixed = await home({ width: 1440, height: 900 }, { list: [rec('a', 'Supplier intro call', 'AwaitingSpeakers', '05'), rec('b', 'Planning check-in', 'AwaitingAnswers', '04'), rec('d1', 'Weekly sync', 'Done', '03')] });
  await row(fixed.page, 'Supplier intro call').click();
  await fixed.page.locator('#speakers .who-card').waitFor();
  await sleep(500);
  await fixed.page.screenshot({ path: `${dir}/work-names-clean-1440.png` });
  await fixed.context.close();
});

test('a person who types as the transcript arrives saves, and the finished notes open', async () => {
  const data = { list: [rec('n', 'New talk', 'Transcribing', '10', { attendees: [] })] };
  data.options = { viewport: { width: 1440, height: 900 } };
  const { context, page } = await wire(data);
  let live;
  await page.routeWebSocket('**/api/live', (ws) => { live = ws; });
  await page.route('**/api/recordings/n', (route) => {
    if (route.request().method() === 'PATCH') Object.assign(data.list[0], route.request().postDataJSON());
    return route.fulfill({ json: data.list[0] });
  });
  const change = (next) => { Object.assign(data.list[0], next); live.send(JSON.stringify({ type: 'state', id: 'n', state: data.list[0].state })); };
  const selected = (id, on) => page.locator(`#tab-${id}[aria-selected="${on}"]`).waitFor();
  await page.goto(`${base}/?open=n`);
  await page.locator('#attendees').fill('Mara');
  await page.locator('#attendees').press('Enter');
  change({ state: 'Correcting', artifacts: { raw: true } });
  await selected('details', true);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('#recStatus', { hasText: 'Saved.' }).waitFor();
  change({ state: 'AwaitingAnswers' });
  await selected('details', false);
  change({ state: 'Done', artifacts: { raw: true, corrected: true, output: true } });
  await selected('said', true);
  await page.locator('#outputText h3').waitFor();
  await context.close();
});

// On the paper a tonal thing has a wash of light, on a sheet a wash of ink.
const LIGHT_WASH = 'rgba(255, 253, 246, 0.62)', INK_WASH = 'rgba(66, 50, 170, 0.07)';
const ground = (el) => el.evaluate((e) => getComputedStyle(e).backgroundColor);
const hasGround = (el, wash) => until(async () => assert.equal(await ground(el), wash));
// With two types none is chosen ahead, so a row shows its own ground and not the tone of a pick.
const twoTypes = (page) => page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }, { id: 't2', name: 'Interview' }] }));

for (const colorScheme of ['light', 'dark']) {
  test(`the choice of a type on a phone, ${colorScheme}: rows on the paper, the bar over the whole window`, async () => {
    const { context, page } = await wire({ list: list(), options: { viewport: { width: 390, height: 844 }, colorScheme } });
    await twoTypes(page);
    await page.goto(`${base}/recording.html?id=t`);
    const type = page.locator('.type-row[aria-checked="false"]').first();
    await type.waitFor();
    if (colorScheme === 'light') await hasGround(type, LIGHT_WASH);
    const bar = await page.locator('.start-bar').boundingBox();
    assert.deepEqual([bar.x, bar.width, Math.round(bar.y + bar.height)], [0, 390, 844]);
    await sleep(500); // the page has come in
    assert.deepEqual(await faults(page), []);
    await context.close();
  });
}

test('in the work area the rows of the types stand on a sheet and have its tone', async () => {
  const { context, page } = await home({ width: 1440, height: 900, colorScheme: 'light' });
  await twoTypes(page);
  await row(page, 'Type wait').click();
  const type = page.locator('#paneBody .type-row[aria-checked="false"]').first();
  await type.waitFor();
  await hasGround(type, INK_WASH);
  await context.close();
});

test('on a phone the stage and the notice stand on the paper and have its tone', async () => {
  const { context, page } = await wire({ list: list(), options: { viewport: { width: 390, height: 844 }, colorScheme: 'light' } });
  for (const [id, card] of [['w', '.status.work'], ['f', '.status.halted']]) {
    await page.goto(`${base}/recording.html?id=${id}`);
    await page.locator(card).waitFor();
    const [tone, paper] = await page.locator(card).evaluate((e) => [e, document.documentElement].map((x) => getComputedStyle(x).getPropertyValue('--tone')));
    assert.equal(tone, paper, card);
  }
  await context.close();
});

test('the bar with the names has the tone of the paper on its own page, and of the sheet in the work area', async () => {
  const hovered = async (page, wash) => {
    const skip = page.getByRole('button', { name: 'Go on without names' });
    await skip.hover(); // a text button shows its tone under the pointer
    await hasGround(skip, wash);
  };
  const own = await wire({ list: list(), options: { viewport: { width: 1440, height: 900 }, colorScheme: 'light' } });
  await own.page.goto(`${base}/recording.html?id=a`);
  await hovered(own.page, LIGHT_WASH);
  await own.context.close();
  const work = await home({ width: 1440, height: 900, colorScheme: 'light' });
  await row(work.page, 'Alpha call').click();
  await hovered(work.page, INK_WASH);
  await work.context.close();
});
