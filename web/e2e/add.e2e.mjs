// Run: node web/e2e/add.e2e.mjs (also in npm run e2e). The add sheet: one sheet for all files of an upload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, sleep, until } from './harness.mjs';

const MB = 1024 * 1024;
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
const shot2 = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` }); // the window as the owner sees it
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

// Polls her state: waitForFunction does not wait for the answer of an async function.
async function waitForFairy(page, check, what) {
  for (let i = 0; ; i++) {
    const now = await page.evaluate(async () => { const s = (await import('/lib/light.js')).state(); return { mood: s.mood, seat: s.seat?.className, file: s.seat?.closest('.sheet-row')?.dataset.file, x: s.x }; });
    if (check(now)) return now;
    assert.ok(i < 100, `${what}: ${JSON.stringify(now)}`);
    await sleep(100);
  }
}
const seated = (page, name) => waitForFairy(page, (s) => s.seat === name, `she is not at ${name}`);

const openMore = (row) => row.getByRole('button', { name: /^More for/ }).click();

test('four files, two shared people, one off for file 2: Start all sends four PATCH calls', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 1000 } });
  const got = patches(context);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', four);
  await page.locator('#pane .sheet-row').nth(3).waitFor();
  await until(async () => assert.equal(await page.locator('#pane h1').innerText(), '4 recordings', 'the sheet is in the work area'));
  await until(async () => assert.match(await page.locator('.for-all h2').innerText(), /For all four/));
  await addPeople(page, ['Mara', 'Bram']);
  await page.locator('.sheet-row').nth(1).locator('.row-title').fill('Second');
  await openMore(page.locator('.sheet-row').nth(1));
  await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).click();
  assert.equal(await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).getAttribute('aria-pressed'), 'false');
  await shot(page, 'add-four-1440-light');
  await page.getByRole('button', { name: 'Start all 4' }).click();
  for (const deadline = Date.now() + 60000; got().length < 4 && Date.now() < deadline; await sleep(250));
  const bodies = got();
  assert.equal(bodies.length, 4);
  assert.deepEqual(bodies.find((b) => b.title === 'Second').attendees, ['Mara']);
  const rest = bodies.filter((b) => b.title !== 'Second');
  assert.equal(rest.length, 3);
  for (const b of rest) { assert.deepEqual(b.attendees, ['Mara', 'Bram']); assert.equal(b.title, undefined, 'an untouched title is not sent'); }
  await context.close();
});

test('a title field keeps the focus when the types come in late', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 1000 } });
  let release;
  const held = new Promise((r) => { release = r; });
  await page.route('**/api/types', async (route) => { await held; await route.continue(); });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', four);
  await until(async () => assert.equal(await page.locator('#pane h1').innerText(), '4 recordings'));
  await addPeople(page, ['Mara']);
  const title = page.locator('.sheet-row').nth(1).locator('.row-title');
  await title.focus();
  const chip = await page.locator('.for-all .people-block button').first().elementHandle();
  release();
  await page.waitForFunction((el) => !el.isConnected, chip); // the sheet laid itself out again
  assert.equal(await title.evaluate((el) => el === document.activeElement), true);
  await context.close();
});

test('the same sheet in dark mode with one exception, and at 390 px', async () => {
  const dark = await signedIn({ viewport: { width: 1440, height: 1000 }, colorScheme: 'dark' });
  await dark.page.goto(`${base}/`);
  await dark.page.locator('#add').waitFor();
  await dark.page.setInputFiles('#pick', four);
  await dark.page.locator('#pane .sheet-row').nth(3).waitFor();
  await addPeople(dark.page, ['Mara', 'Bram']);
  await openMore(dark.page.locator('.sheet-row').nth(2));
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
  await page.getByRole('button', { name: 'Start both' }).click();
  assert.equal(got().length, 0, 'nothing is sent before the files are in');
  for (const deadline = Date.now() + 60000; (got().length < 2 || new Set(confirms).size < 2) && Date.now() < deadline; await sleep(250));
  assert.equal(got().length, 2);
  assert.equal(new Set(confirms).size, 2);
  await context.close();
});

test('without SyncManager the hint to keep Tatl open stays after Start', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => { delete window.SyncManager; }); // as in Safari and Firefox
  await context.route('**/api/uploads**', () => {}); // the files stay on their way
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('One.m4a'), audio('Two.m4a')]);
  await page.locator('.sheet-row').nth(1).waitFor();
  await page.locator('.sheet-note').getByText('Keep Tatl open until the upload is done.', { exact: true }).waitFor(); // the note can come after the rows
  await page.getByRole('button', { name: 'Start both' }).click();
  await page.getByText('Started. Keep Tatl open until the upload is done.').waitFor();
  // A removed file lays the sheet out again, with one file left.
  await page.getByRole('button', { name: 'Remove One.m4a' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('.sheet-row').nth(1).waitFor({ state: 'detached' });
  await page.getByText('Keep Tatl open until the upload is done.', { exact: true }).waitFor();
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
  await openMore(page.locator('.sheet-row').nth(1));
  await page.locator('.sheet-row').nth(1).locator('.row-people').getByRole('button', { name: 'Bram' }).click();
  await sleep(500);
  await page.reload();
  await page.locator('.sheet-row').nth(2).waitFor();
  assert.equal(await page.locator('.sheet-row').nth(0).locator('.row-title').inputValue(), 'Kick-off');
  for (const i of [1, 2]) await openMore(page.locator('.sheet-row').nth(i));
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

test('a failed upload shows Try again, goes on after it, and does not stop the others', async () => {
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
  await bad.getByRole('button', { name: /Try again/ }).waitFor({ timeout: 30000 });
  assert.equal(await bad.locator('.state').innerText(), 'Upload failed');
  await openMore(bad);
  await shot(page, 'add-failed-390');
  await page.locator('.sheet-row[data-file="Good.m4a"] .state', { hasText: 'Uploaded' }).waitFor({ timeout: 30000 });
  await page.locator('.sheet-row[data-file="Fine.m4a"] .state', { hasText: 'Uploaded' }).waitFor({ timeout: 30000 });
  await context.unroute('**/api/uploads');
  await bad.getByRole('button', { name: /Try again/ }).click();
  await bad.locator('.state', { hasText: 'Uploaded' }).waitFor({ timeout: 30000 });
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
  await until(async () => assert.equal(await page.locator('#pane .sheet .refused').innerText(), 'Not added: Notes.pdf. Only m4a, mp3, wav and aac.'));
  assert.equal(await page.locator('#status').innerText(), '', 'no toast says it again');
  await context.close();
});

// Files over the window, as the browser reports them: dragover repeats until the drag leaves or drops.
const drag = (page, files, x) => page.evaluate(({ files, x }) => {
  const data = new DataTransfer();
  for (const [name, type] of files) data.items.add(new File([new Uint8Array(2048)], name, { type }));
  if (!files.length) data.setData('text/plain', 'selected words');
  window.dragged = data;
  clearInterval(window.dragTimer);
  const over = () => document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, clientX: x, clientY: 300, bubbles: true, cancelable: true }));
  over();
  window.dragTimer = setInterval(over, 50);
}, { files, x });
const leave = (page) => page.evaluate(() => clearInterval(window.dragTimer));
const drop = (page) => page.evaluate(() => {
  clearInterval(window.dragTimer);
  document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: window.dragged, bubbles: true, cancelable: true }));
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`files over the window: the frame shows, she comes to the pointer's half, and both go when the drag leaves (${width}, ${colorScheme})`, async () => {
      const { context, page } = await signedIn({ viewport: { width, height }, colorScheme });
      await context.route('**/api/uploads**', () => {});
      await page.goto(`${base}/`);
      await page.locator('#add').waitFor();
      const veil = page.locator('.drop-veil');
      await drag(page, [['Call.m4a', 'audio/mp4']], width * 0.2);
      await page.getByText('Let go. I catch it.').waitFor();
      await seated(page, 'drop-spot');
      await sleep(1500); // she lands
      await waitForFairy(page, (s) => s.mood === 'listen' && s.x < width / 2, 'not in the left half, in listen blue');
      await shot2(page, `drop-frame-${width}-${colorScheme}`);
      await drag(page, [['Call.m4a', 'audio/mp4']], width * 0.8);
      await waitForFairy(page, (s) => s.x > width / 2, 'not in the right half');
      assert.equal(await veil.count(), 1);
      await leave(page);
      await veil.waitFor({ state: 'detached' });
      await waitForFairy(page, (s) => s.seat !== 'drop-spot' && s.mood !== 'listen', 'still in the frame');
      await context.close();
    });
  }
}

test('the frame stays between dragover events 550 ms apart, and a drag that starts in the page shows none', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  const same = await page.evaluate(async () => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(2048)], 'Call.m4a', { type: 'audio/mp4' }));
    window.dragged = data;
    const over = () => document.body.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, clientX: 200, clientY: 300, bubbles: true, cancelable: true }));
    over();
    const first = document.querySelector('.drop-veil');
    await new Promise((r) => setTimeout(r, 550));
    over();
    return !!first && document.querySelector('.drop-veil') === first;
  });
  assert.equal(same, true, 'the frame was built again');
  await page.locator('.drop-veil').waitFor({ state: 'detached' });
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent('dragstart', { bubbles: true })));
  await drag(page, [['Picture.png', 'image/png']], 200);
  await sleep(100);
  assert.equal(await page.locator('.drop-veil').count(), 0, 'a drag from the page shows no frame');
  await drop(page);
  assert.equal(await page.locator('#status').innerText(), '');
  await page.evaluate(() => document.body.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
  await drag(page, [['Call.m4a', 'audio/mp4']], 200);
  await page.locator('.drop-veil').waitFor();
  await leave(page);
  await context.close();
});

test('dropped audio: she goes to the first file, then waits at Start; a dropped text file is named; dragged text does nothing', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  await context.route('**/api/uploads**', () => {});
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await drag(page, [], 200);
  await sleep(100);
  assert.equal(await page.locator('.drop-veil').count(), 0, 'selected text shows no frame');
  await leave(page);
  await drag(page, [['Notes.txt', 'text/plain']], 200);
  await page.locator('.drop-veil').waitFor();
  await drop(page);
  await page.locator('.drop-veil').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#status').innerText(), 'Not added: Notes.txt. Only m4a, mp3, wav and aac.');
  assert.equal(await page.locator('.sheet-row').count(), 0);
  await drag(page, [['Call.m4a', 'audio/mp4'], ['Review.m4a', 'audio/mp4']], 200);
  await page.locator('.drop-veil').waitFor();
  await drop(page);
  assert.equal(await page.locator('.drop-veil').count(), 0);
  await waitForFairy(page, (now) => now.seat === 'row-spot' && now.file === 'Call.m4a' && now.mood === 'listen', 'she did not go to the first file');
  await seated(page, 'sheet-perch');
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
  await page.getByRole('heading', { name: 'Who was there?' }).waitFor();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  assert.equal(await page.locator('.for-all h2').isVisible(), false, 'one file has no heading for all');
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
  await openMore(row);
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

// Inside the window, not only rendered.
const inView = async (page, selector) => {
  const box = await page.locator(selector).first().boundingBox();
  const { width, height } = page.viewportSize();
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
};

for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`two files that upload: the first file and Start are in view, the type is open (${width}, ${colorScheme})`, async () => {
      const { context, page } = await signedIn({ viewport: { width, height }, colorScheme });
      await context.route('**/api/uploads/*', () => {}); // the files stay on their way
      // With one type the server uses it without asking, so the choice is open from two types on.
      await context.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Meeting' }, { id: 't2', name: 'Interview' }] }));
      await page.goto(`${base}/`);
      await page.locator('#add').waitFor();
      await page.setInputFiles('#pick', [audio('recording-1.m4a', 3 * MB), audio('recording-2.m4a', 2 * MB)]);
      await page.locator('.sheet-row').nth(1).waitFor();
      await page.getByRole('button', { name: 'Start both' }).waitFor();
      assert.equal(await page.locator('.sheet h1').innerText(), '2 recordings');
      assert.equal(await page.locator('.for-all h2').innerText(), 'For both');
      assert.equal(await page.locator('.sheet-note').innerText(), 'They keep uploading while you do something else.');
      assert.equal(await inView(page, '.sheet-row'), true, 'the first file is in view');
      assert.equal(await inView(page, 'button.start'), true, 'Start is in view');
      const type = page.getByRole('group', { name: 'Type', exact: true });
      assert.deepEqual(await type.locator('button[aria-pressed="true"]').allInnerTexts(), ['Choose later']);
      await seated(page, 'sheet-perch');
      // The uploads are held back, so the progress comes over the channel that the uploaders report on.
      await page.evaluate(async () => {
        const channel = new BroadcastChannel('tatl-upload');
        const records = await (await import('/lib/outbox.js')).all();
        // Again and again: the held uploader reports 0% once, at a time of its own.
        setInterval(() => records.forEach((r, i) => channel.postMessage({ localId: r.localId, sent: i ? 15 : 60, total: 100 })), 100);
      });
      await page.locator('.sheet-row .state', { hasText: 'Uploading 60%' }).waitFor();
      await sleep(1500); // she lands
      await shot2(page, `add-two-${width}-${colorScheme}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await context.close();
    });
  }
}

test('one file: Title and people come first, Start is in view at 390 x 844, and she waits at Start', async () => {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
  await context.route('**/api/uploads**', () => {});
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', audio('One.m4a'));
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  await page.getByLabel('Title', { exact: true }).waitFor();
  const y = async (locator) => (await locator.boundingBox()).y;
  assert.ok(await y(page.getByLabel('Title', { exact: true })) < await y(page.getByRole('heading', { name: 'Who was there?' })));
  assert.ok(await y(page.getByRole('heading', { name: 'Who was there?' })) < await y(page.getByRole('group', { name: 'Type', exact: true })));
  assert.equal(await inView(page, '.sheet-row'), true);
  assert.equal(await inView(page, 'button.start'), true);
  await seated(page, 'sheet-perch');
  await shot2(page, 'add-one-390');
  await context.close();
});

test('what one file had of its own shows in the shared fields when it is the only one left', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  await context.route('**/api/uploads**', () => {});
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('One.m4a'), audio('Two.m4a')]);
  await page.locator('.sheet-row').nth(1).waitFor();
  await addPeople(page, ['Mara', 'Bram']);
  const second = page.locator('.sheet-row').nth(1);
  await openMore(second);
  await second.locator('.row-people').getByRole('button', { name: 'Bram' }).click();
  await page.locator('.sheet-row').nth(0).getByRole('button', { name: 'Remove One.m4a' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
  assert.equal(await page.locator('.sheet-row').count(), 1);
  assert.equal(await page.locator('.for-all').getByRole('button', { name: 'Bram' }).getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('.for-all').getByRole('button', { name: 'Mara' }).getAttribute('aria-pressed'), 'true');
  await context.close();
});

test('join two files and change the order: Start sends the new order', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  await context.route('**/api/uploads**', () => {});
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('One.m4a'), audio('Two.m4a')]);
  await page.locator('.sheet-row').nth(1).waitFor();
  await page.getByRole('switch').check();
  await page.getByRole('heading', { name: 'One recording, 2 parts' }).waitFor();
  await page.getByRole('button', { name: 'Move down: One.m4a' }).click();
  assert.deepEqual(await page.locator('#parts strong').allInnerTexts(), ['Two.m4a', 'One.m4a']);
  await page.getByRole('button', { name: 'Start both' }).click();
  await page.waitForURL(/\/recording\.html\?local=/); // the joined recording opens
  const order = await page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).find((r) => r.metadata?.order).metadata.order);
  assert.deepEqual(order, [2, 1]);
  await context.close();
});

test('offline: the files and Start stay, and the upload goes on when the connection is back', async () => {
  const { context, page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  const got = patches(context);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await context.setOffline(true);
  await page.setInputFiles('#pick', [audio('One.m4a'), audio('Two.m4a')]);
  await page.locator('.sheet-row').nth(1).waitFor();
  await addPeople(page, ['Tess']);
  await page.getByRole('button', { name: 'Start both' }).click();
  await page.getByText('Started. You can leave this page.').waitFor();
  assert.equal(got().length, 0);
  await context.setOffline(false);
  for (const deadline = Date.now() + 60000; got().length < 2 && Date.now() < deadline; await sleep(250));
  assert.equal(got().length, 2);
  await context.close();
});

// Her drawn body in window pixels, and what it lies over: each line of text and each button that is on screen.
const covered = (page) => page.evaluate(() => {
  const c = document.querySelector('canvas.light-body');
  const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height), k = c.width / c.clientWidth;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 64) continue;
    const x = ((i - 3) / 4) % c.width, y = Math.floor((i - 3) / 4 / c.width);
    left = Math.min(left, x / k); right = Math.max(right, (x + 1) / k); top = Math.min(top, y / k); bottom = Math.max(bottom, (y + 1) / k);
  }
  const her = { left, top, right, bottom };
  const hits = (r) => r.width > 1 && r.height > 1 && r.left < right && r.right > left && r.top < bottom && r.bottom > top;
  const foot = document.querySelector('.sheet-foot'), bar = foot.getBoundingClientRect();
  const over = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let n; (n = walk.nextNode());) {
    const el = n.parentElement;
    if (!n.data.trim() || !el.checkVisibility() || el.closest('.vh, .menu, option')) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) {
      // What the bar lies over is not seen.
      const seenBottom = foot.contains(el) ? r.bottom : Math.min(r.bottom, bar.top);
      if (hits({ left: r.left, right: r.right, top: r.top, bottom: seenBottom, width: r.width, height: seenBottom - r.top })) over.push(n.data.trim());
    }
  }
  for (const b of document.querySelectorAll('button, a.btn')) {
    const r = b.getBoundingClientRect(), seenBottom = foot.contains(b) ? r.bottom : Math.min(r.bottom, bar.top);
    if (b.checkVisibility() && hits({ left: r.left, right: r.right, top: r.top, bottom: seenBottom, width: r.width, height: seenBottom - r.top })) over.push(`button ${b.textContent || b.ariaLabel}`);
  }
  return { her, over };
});

const stillCovers = async (page, what) => {
  await seated(page, 'sheet-perch');
  await sleep(1800); // she lands
  const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  for (const y of [0, Math.round(max / 2), max]) {
    await page.evaluate((to) => scrollTo(0, to), y);
    await sleep(300);
    const { her, over } = await covered(page);
    assert.ok(Number.isFinite(her.left), `${what}: she is not drawn`);
    assert.deepEqual(over, [], `${what}, scrolled to ${y}: she is at ${JSON.stringify(her)}`);
  }
};

for (const [width, height] of [[390, 844], [320, 700], [700, 900], [1440, 900]]) {
  for (const reducedMotion of ['reduce', 'no-preference']) {
    test(`she covers no text and no button, before and after a file is removed (${width} x ${height}, ${reducedMotion})`, async () => {
      const { context, page } = await signedIn({ viewport: { width, height }, reducedMotion });
      await context.route('**/api/uploads**', () => {});
      await page.goto(`${base}/`);
      await page.locator('#add').waitFor();
      await page.setInputFiles('#pick', [audio('recording-1.m4a'), audio('recording-2.m4a')]);
      await page.locator('.sheet-row').nth(1).waitFor();
      await page.getByRole('button', { name: 'Start both' }).waitFor();
      const start = await page.locator('button.start').boundingBox(), seat = await page.locator('.sheet-perch').boundingBox();
      assert.equal(await page.locator('button.start').evaluate((b) => getComputedStyle(b).borderRadius), '12px');
      if (width < 700) {
        const bar = await page.locator('.sheet-foot').boundingBox();
        assert.ok(seat.x < start.x, 'her seat is at the left');
        assert.ok(bar.x + bar.width - (start.x + start.width) <= 16 && start.width > bar.width - 100, `Start is over the rest of the width: ${JSON.stringify({ start, bar })}`);
        assert.equal(await page.locator('.sheet-foot .sheet-note').count(), 0, 'the sentence is in the page');
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        const end = await page.locator('.sheet-note').boundingBox();
        assert.ok(end.y + end.height <= (await page.locator('.sheet-foot').boundingBox()).y, 'the sentence stands above the bar');
        await page.evaluate(() => scrollTo(0, 0));
      }
      await shot2(page, `add-cover-${width}-${reducedMotion}`);
      await stillCovers(page, 'two files');
      await page.evaluate(() => scrollTo(0, 0));
      await page.getByRole('button', { name: 'Remove recording-1.m4a' }).click();
      await page.getByRole('button', { name: 'Remove', exact: true }).click();
      await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
      await stillCovers(page, 'one file');
      await context.close();
    });
  }
}

const TYPES = (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, name: ['Meeting', 'Interview', 'Lecture', 'Workshop', 'Memo', 'Call', 'Review'][i] }));

async function sheetWithTypes(count, options = {}) {
  const { context, page } = await signedIn({ viewport: { width: 390, height: 844 }, ...options });
  await context.route('**/api/uploads/*', async (route) => { await sleep(1500); await route.continue(); });
  await context.route('**/api/types', (route) => route.fulfill({ json: TYPES(count) }));
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', [audio('recording-1.m4a'), audio('recording-2.m4a')]);
  await page.locator('.sheet-row').nth(1).waitFor();
  return { context, page };
}
const typeGroup = (page) => page.getByRole('group', { name: 'Type', exact: true });
const pressed = (page) => typeGroup(page).locator('button[aria-pressed="true"]').allInnerTexts();

for (const [how, options] of [['mouse', {}], ['touch', { isMobile: true, hasTouch: true }], ['keyboard', {}]]) {
  test(`a type is chosen with one press by ${how}, and Start sends it`, async () => {
    const { context, page } = await sheetWithTypes(6, options);
    const got = patches(context);
    await typeGroup(page).waitFor();
    assert.deepEqual(await typeGroup(page).locator('button').allInnerTexts(), ['Choose later', ...TYPES(6).map((t) => t.name)]);
    assert.deepEqual(await pressed(page), ['Choose later']);
    assert.equal(await page.locator('.for-all select').count(), 0);
    const chip = typeGroup(page).getByRole('button', { name: 'Interview' });
    if (how === 'mouse') await chip.click();
    else if (how === 'touch') await chip.tap();
    else { await chip.focus(); await page.keyboard.press('Space'); }
    assert.deepEqual(await pressed(page), ['Interview']);
    assert.match(await chip.evaluate((b) => getComputedStyle(b, '::before').maskImage), /glyph-check/);
    await page.getByRole('button', { name: 'Start both' }).click();
    for (const deadline = Date.now() + 60000; got().length < 2 && Date.now() < deadline; await sleep(250));
    assert.deepEqual(got().map((b) => b.typeId), ['t2', 't2']);
    await context.close();
  });
}

test('with one type it is chosen already, and with seven types the select shows', async () => {
  const one = await sheetWithTypes(1);
  await typeGroup(one.page).waitFor();
  assert.deepEqual(await typeGroup(one.page).locator('button').allInnerTexts(), ['Meeting']);
  assert.deepEqual(await pressed(one.page), ['Meeting']);
  await one.context.close();
  const seven = await sheetWithTypes(7);
  const select = seven.page.locator('.for-all').getByLabel('Type', { exact: true });
  await select.waitFor();
  assert.equal(await select.locator('option').count(), 8);
  assert.equal(await seven.page.locator('.for-all [data-type]').count(), 0);
  await seven.context.close();
});

const filled = (page) => page.locator('#sheet button.primary:visible, #sheet a.primary:visible').allInnerTexts();
const bar = (page) => page.locator('.sheet-foot');
const emptyBlock = async (page) => {
  await page.getByText('Bring me a recording.').waitFor();
  assert.deepEqual(await filled(page), ['Choose files']);
  assert.equal(await bar(page).isVisible(), false, 'no bar');
  assert.equal(await page.getByRole('button', { name: /^Start/ }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Choose files' }).count(), 1);
};

for (const [width, height] of [[1440, 900], [390, 844]]) {
  for (const colorScheme of ['light', 'dark']) {
    test(`the add page without files: one centered block, one filled button, no bar, axe clean (${width}, ${colorScheme})`, async () => {
      const { context, page } = await signedIn({ viewport: { width, height }, colorScheme });
      await page.goto(`${base}/add.html`);
      await emptyBlock(page);
      await seated(page, 'add-perch');
      await sleep(1500);
      const box = await page.getByRole('button', { name: 'Choose files' }).boundingBox();
      assert.ok(Math.abs(box.x + box.width / 2 - width / 2) <= 10, `centered: ${JSON.stringify(box)}`);
      assert.equal(await inView(page, '.add-choose'), true);
      const title = await page.locator('.sheet h1').evaluate((h) => { const r = document.createRange(); r.selectNodeContents(h.firstChild); const b = r.getBoundingClientRect(); return b.x + b.width / 2; });
      assert.ok(Math.abs(title - width / 2) <= 10, `the heading is centered: ${title}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await shot2(page, `add-none-${width}-${colorScheme}`);
      const { violations } = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(violations.map((v) => v.id), []);
      await context.close();
    });
  }

  test(`the add page without files takes a choice by mouse and keyboard, names a refused file once, and comes back after the last file (${width})`, async () => {
    const { context, page } = await signedIn({ viewport: { width, height } });
    await context.route('**/api/uploads**', () => {});
    await page.goto(`${base}/add.html`);
    await emptyBlock(page);
    const choose = page.getByRole('button', { name: 'Choose files' });
    for (const press of [() => choose.click(), async () => { await choose.focus(); await page.keyboard.press('Enter'); }]) {
      const chooser = page.waitForEvent('filechooser');
      await press();
      await (await chooser).setFiles({ name: 'Notes.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(16, 1) });
      await page.getByText('Not added: Notes.pdf.').waitFor();
      assert.equal(await page.getByText('Not added:').count(), 1);
      await emptyBlock(page);
    }
    const chooser = page.waitForEvent('filechooser');
    await choose.click();
    await (await chooser).setFiles(audio('One.m4a'));
    await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
    assert.equal(await page.locator('.add-none').isVisible(), false);
    assert.equal(await bar(page).isVisible(), true);
    await page.getByRole('button', { name: 'Remove One.m4a' }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('.sheet-row').waitFor({ state: 'detached' });
    await emptyBlock(page);
    await page.getByText('Removed One.m4a.').waitFor();
    await context.close();
  });
}
