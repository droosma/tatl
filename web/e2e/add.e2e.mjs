// Run: node web/e2e/add.e2e.mjs (also in npm run e2e). The add sheet: one sheet for all files of an upload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const MB = 1024 * 1024;
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
const audio = (name, size = 4096) => ({ name, mimeType: 'audio/mp4', buffer: Buffer.alloc(size, 1) });
const four = ['Standup Monday.m4a', 'Planning.m4a', 'Retro Friday.m4a', 'Customer call.m4a'].map((n) => audio(n));

async function signedIn(options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  return { context, page };
}

// Every PATCH of a recording, as { title, attendees, ... }. The page and the service worker can both send: the calls repeat safely.
function patches(context) {
  const seen = [];
  context.on('request', (r) => {
    if (r.method() === 'PATCH' && /\/api\/recordings\/[^/]+$/.test(new URL(r.url()).pathname)) seen.push({ url: r.url(), body: r.postDataJSON() });
  });
  return () => [...new Map(seen.map((p) => [p.url, p])).values()].map((p) => p.body);
}

const addPeople = async (page, names) => {
  for (const name of names) {
    await page.locator('.for-all .people-block input').fill(name);
    await page.locator('.for-all .people-block input').press('Enter');
  }
};

test('four files, two shared people, one off for file 2: Start all sends four PATCH calls', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 1000 } });
  const got = patches(context);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', four);
  await page.locator('#pane .sheet-row').nth(3).waitFor();
  assert.equal(await page.locator('#pane h1').innerText(), '4 recordings coming in', 'the sheet is in the work area');
  assert.match(await page.locator('.for-all h2').innerText(), /For all four/);
  await addPeople(page, ['Mara', 'Bram']);
  await page.locator('.sheet-row').nth(1).locator('.row-title').fill('Second');
  await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).click();
  assert.equal(await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).getAttribute('aria-pressed'), 'false');
  await shot(page, 'add-four-1440-light');
  await page.getByRole('button', { name: 'Start all four' }).click();
  for (const deadline = Date.now() + 60000; got().length < 4 && Date.now() < deadline; await sleep(250));
  const bodies = got();
  assert.equal(bodies.length, 4);
  assert.deepEqual(bodies.find((b) => b.title === 'Second').attendees, ['Mara']);
  const rest = bodies.filter((b) => b.title !== 'Second');
  assert.equal(rest.length, 3);
  for (const b of rest) { assert.deepEqual(b.attendees, ['Mara', 'Bram']); assert.equal(b.title, undefined, 'an untouched title is not sent'); }
  await context.close();
});

test('the same sheet in dark mode with one exception, and at 390 px', async () => {
  const dark = await signedIn({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
  await dark.page.goto(`${base}/`);
  await dark.page.locator('#add').waitFor();
  await dark.page.setInputFiles('#pick', four);
  await dark.page.locator('#pane .sheet-row').nth(3).waitFor();
  await addPeople(dark.page, ['Mara', 'Bram']);
  await dark.page.locator('.sheet-row').nth(2).locator('.row-people').getByRole('button', { name: 'Mara' }).click();
  await shot(dark.page, 'add-four-1440-dark');
  await dark.context.close();
  const phone = await signedIn({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.page.goto(`${base}/`);
  await phone.page.locator('#add').waitFor();
  await phone.page.setInputFiles('#pick', four);
  await phone.page.waitForURL(/\/add\.html\?local=/);
  await phone.page.locator('.sheet-row').nth(3).waitFor();
  assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal scroll');
  await addPeople(phone.page, ['Mara', 'Bram']);
  await shot(phone.page, 'add-four-390');
  await phone.context.close();
});

test('Start all while two files still upload: both start when they are in', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await context.route('**/api/uploads/*', async (route) => { await sleep(1500); await route.continue(); });
  const got = patches(context);
  const confirms = [];
  context.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/confirm')) confirms.push(r.url()); });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('One.m4a', 2 * MB), audio('Two.m4a', 2 * MB)]);
  await page.waitForURL(/\/add\.html\?local=/);
  await page.locator('.sheet-row').nth(1).waitFor();
  await addPeople(page, ['Tess']);
  await page.getByRole('button', { name: 'Start all two' }).click();
  assert.equal(got().length, 0, 'nothing is sent before the files are in');
  for (const deadline = Date.now() + 60000; (got().length < 2 || new Set(confirms).size < 2) && Date.now() < deadline; await sleep(250));
  assert.equal(got().length, 2);
  assert.equal(new Set(confirms).size, 2);
  await context.close();
});

test('a reload in the middle keeps the titles and the people', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await context.route('**/api/uploads**', () => {}); // the files stay on their way
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('One.m4a'), audio('Two.m4a'), audio('Three.m4a')]);
  await page.waitForURL(/\/add\.html\?local=/);
  await page.locator('.sheet-row').nth(2).waitFor();
  await addPeople(page, ['Mara', 'Bram']);
  await page.locator('.sheet-row').nth(0).locator('.row-title').fill('Kick-off');
  await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).click();
  await sleep(500);
  await page.reload();
  await page.locator('.sheet-row').nth(2).waitFor();
  assert.equal(await page.locator('.sheet-row').nth(0).locator('.row-title').inputValue(), 'Kick-off');
  // Scope to .row-people: the hidden solo block of a row also holds a chip per name while the sheet starts up.
  assert.equal(await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('.sheet-row').nth(2).locator('.row-people').getByRole('button', { name: 'Bram' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.for-all').getByRole('button', { name: 'Mara' }).getAttribute('aria-pressed'), 'true');
  await context.close();
});

test('a sheet with only the last unfinished part of a join does not join, and sends no order', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await context.route('**/api/uploads**', () => {}); // the part stays on its way
  const orders = [];
  context.on('request', (r) => { if (r.url().endsWith('/parts')) orders.push(r.url()); });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  const part = await page.evaluate(async () => {
    const outbox = await import('/lib/outbox.js');
    const ids = [];
    for (const name of ['One.m4a', 'Two.m4a']) ids.push(await outbox.addToOutbox(new File([new Uint8Array(4096)], name, { type: 'audio/mp4' })));
    for (const [i, id] of ids.entries()) await outbox.setJoin(id, { lead: ids[0], part: i + 1 });
    await outbox.markUploaded(ids[0], 'rec-1');
    return ids[1];
  });
  await page.goto(`${base}/add.html?local=${part}`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.waitForURL(/\/recording\.html\?local=/);
  assert.equal(await page.getByRole('heading', { name: 'One recording' }).count(), 0);
  const stored = await page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).map((r) => r.metadata?.order ?? null));
  assert.deepEqual(stored, [null, null]);
  assert.deepEqual(orders, []);
  await context.close();
});

test('a failed upload shows Retry and does not stop the others', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await context.route('**/api/uploads', async (route) => {
    const meta = route.request().headers()['upload-metadata'] ?? '';
    const name = Buffer.from(meta.match(/filename (\S+?)(,|$)/)?.[1] ?? '', 'base64').toString();
    if (name === 'Bad.m4a') return route.fulfill({ status: 400, body: 'no' });
    return route.continue();
  });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('Good.m4a'), audio('Bad.m4a'), audio('Fine.m4a')]);
  await page.waitForURL(/\/add\.html\?local=/);
  const bad = page.locator('.sheet-row[data-file="Bad.m4a"]');
  await bad.getByRole('button', { name: /Retry/ }).waitFor({ timeout: 30000 });
  await page.locator('.sheet-row[data-file="Good.m4a"] .state', { hasText: 'Uploaded' }).waitFor({ timeout: 30000 });
  await page.locator('.sheet-row[data-file="Fine.m4a"] .state', { hasText: 'Uploaded' }).waitFor({ timeout: 30000 });
  await context.close();
});

test('two audio files and one PDF dropped on the home page: two rows, the PDF is named', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(2048)], 'Call.m4a', { type: 'audio/mp4' }));
    data.items.add(new File([new Uint8Array(2048)], 'Notes.pdf', { type: 'application/pdf' }));
    data.items.add(new File([new Uint8Array(2048)], 'Review.mp3', { type: 'audio/mpeg' }));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await page.locator('#pane .sheet-row').nth(1).waitFor();
  assert.equal(await page.locator('#pane .sheet-row').count(), 2);
  assert.match(await page.locator('#status').innerText(), /Notes\.pdf/);
  await context.close();
});

test('a share from the recorder opens "Caught it" at 390 px', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.route('**/api/uploads**', () => {});
  await page.goto(`${base}/settings.html`);
  const id = await page.evaluate(async () => (await import('/lib/outbox.js')).addToOutbox(new File([new Uint8Array(41 * 1024)], 'Recording 45.m4a', { type: 'audio/mp4' }), 'share'));
  await page.goto(`${base}/add.html?local=${id}`);
  await page.getByRole('heading', { name: 'Caught it' }).waitFor();
  await page.getByLabel('What was it?').waitFor();
  await page.locator('.solo-label', { hasText: 'Who was there?' }).waitFor();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  assert.equal(await page.locator('.for-all').isVisible(), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(page, 'caught-it-390');
  await context.close();
});

test('switching the first shared person off for one file keeps the order of the chips', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', four);
  await page.locator('#pane .sheet-row').nth(3).waitFor();
  await addPeople(page, ['Mara', 'Bram']);
  const row = page.locator('.sheet-row').nth(2);
  const people = row.locator('.row-people');
  const names = () => people.locator('button').allInnerTexts();
  assert.deepEqual(await names(), ['Mara', 'Bram']);
  await people.getByRole('button', { name: 'Mara' }).click();
  assert.deepEqual(await names(), ['Mara', 'Bram']);
  assert.equal(await people.getByRole('button', { name: 'Mara' }).getAttribute('aria-pressed'), 'false');
  await shot(page, 'add-row-chips-1440');
  await people.getByRole('button', { name: 'Mara' }).click();
  assert.equal(await people.getByRole('button', { name: 'Mara' }).getAttribute('aria-pressed'), 'true');
  await people.getByRole('button', { name: 'Mara' }).click();
  await context.close();
});
