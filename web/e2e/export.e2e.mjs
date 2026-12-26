// Run: node web/e2e/export.e2e.mjs. Export and import: the line of the profile menu, the section, the download and the upload, with the real host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, sleep, until } from './harness.mjs';

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const axe = async (page) => assert.deepEqual((await new AxeBuilder({ page }).include('header.top').include('#settings').analyze()).violations.map((v) => v.id), []);
const fits = async (page) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');

async function open(path, { width = 1440, height = 900, scheme = 'light', before } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?userId=1&post_login_redirect_uri=/manifest.webmanifest`);
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 }));
  await before?.(page);
  await page.goto(`${base}${path}`);
  await page.locator('details.profile .who strong').filter({ hasText: /./ }).waitFor({ state: 'attached' });
  await summary(page).waitFor(); // the home page fills the name while it still hides its header, and a hidden button takes no focus
  return { context, page };
}
const summary = (page) => page.locator('details.profile > summary');
const line = (page) => page.locator('details.profile').getByRole('link', { name: 'Export and import' });
const button = (page) => page.getByRole('button', { name: 'Export everything' });
const NAME = /^Tatl export \d{4}-\d{2}-\d{2}\.zip$/;

test('each page with a profile menu has the line between Settings and Sign out', async () => {
  const { context, page } = await open('/');
  for (const path of ['/', '/add.html', '/recording.html?id=none', '/settings.html', '/users.html']) {
    await page.goto(`${base}${path}`);
    const lines = await page.locator('details.profile .menu > :is(a, form)').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    assert.deepEqual(lines, ['Users', 'Settings', 'Export and import', 'Sign out'], path);
    assert.equal(await page.locator('details.profile .menu > a', { hasText: 'Export and import' }).getAttribute('href'), '/settings.html#data', path);
  }
  await context.close();
});

for (const [width, height] of [[390, 844], [1440, 900]]) {
  for (const scheme of ['light', 'dark']) {
    test(`${width} px ${scheme}: menu, section, press, download name and axe`, async () => {
      const { context, page } = await open('/', { width, height, scheme });
      await summary(page).click();
      await shot(page, `export-menu-${width}-${scheme}`);
      await axe(page);
      await line(page).click();
      await page.locator('#export-amount').getByText('You have no recordings yet.').waitFor();
      assert.equal(new URL(page.url()).hash, '#data');
      assert.match(await page.locator('#export').innerText(), /Your Speech key and Claude token are not in it\./);
      await fits(page);
      await shot(page, `export-section-${width}-${scheme}`);
      await axe(page);
      const [download] = await Promise.all([page.waitForEvent('download'), button(page).click()]);
      assert.match(download.suggestedFilename(), NAME);
      assert.equal(await download.failure(), null);
      await page.getByText('The download runs in your browser.').waitFor();
      await page.waitForTimeout(500); // a download must not load the frame
      assert.equal(await page.locator('#export-error').textContent(), '');
      assert.equal(new URL(page.url()).pathname, '/settings.html');
      await shot(page, `export-pressed-${width}-${scheme}`);
      await axe(page);
      await context.close();
    });
  }

  test(`${width} px: keyboard only, from the menu to the download, also from Settings itself`, async () => {
    for (const path of ['/', '/settings.html#tags']) {
      const { context, page } = await open(path, { width, height });
      await summary(page).focus();
      await page.keyboard.press('Enter');
      for (let i = 0; i < 12 && !await line(page).evaluate((e) => e === document.activeElement); i++) await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await button(page).waitFor();
      assert.equal(await page.locator('details.profile').evaluate((e) => e.open), false, path);
      for (let i = 0; i < 20 && !await button(page).evaluate((e) => e === document.activeElement); i++) await page.keyboard.press('Tab');
      const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
      assert.match(download.suggestedFilename(), NAME);
      await context.close();
    }
  });
}

test('the menu takes the keyboard also when the first list answer is late', async () => {
  const late = (page) => page.route('**/api/recordings', async (route) => { await sleep(1000); await route.continue(); });
  const { context, page } = await open('/', { before: late });
  await summary(page).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('details.profile').evaluate((e) => e.open), true);
  await context.close();
});

for (const [status, json, text] of [[409, { reason: 'export-running' }, 'An export of yours is still running.'], [500, undefined, 'The export did not start.']]) {
  test(`a ${status} shows in the card with the way on, and the page stays`, async () => {
    const { context, page } = await open('/settings.html#data');
    await page.route('**/api/export', (route) => route.fulfill({ status, json, headers: { 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'" } }));
    await button(page).click();
    await page.locator('#export-error').getByText(text).waitFor();
    assert.equal(new URL(page.url()).pathname, '/settings.html');
    await shot(page, `export-${status}`);
    await axe(page);
    await context.close();
  });
}

test('at 320 px the menu and the section fit', async () => {
  const { context, page } = await open('/settings.html#data', { width: 320, height: 640 });
  await summary(page).click();
  const box = await page.locator('details.profile .menu').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320, JSON.stringify(box));
  const one = await line(page).boundingBox();
  assert.ok(one.height <= 48, `the line stays one line: ${one.height}`);
  await fits(page);
  await shot(page, 'export-menu-320');
  await context.close();
});

/** A zip without compression: `entries` are [name, bytes]. */
function zip(entries) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    parts.push(local, path, data);
    directory.push(central, path);
    offset += 30 + path.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

const json = (value) => Buffer.from(JSON.stringify(value));
const ADDRESS = 'https://tatl-e2e.cognitiveservices.azure.com/';

/** An export with `good` recordings of `bytes` each and `bad` ones whose audio is damaged. */
function exportFile({ good = 1, bad = 0, bytes = 100 } = {}) {
  const entries = [
    ['tatl-export.json', json({ format: 1, tatlVersion: '1.0.0', exportedAt: '2026-12-01T10:00:00Z', recordings: good + bad, types: 0 })],
    ['settings/speech.json', json({ format: 1, endpoint: ADDRESS })],
  ];
  for (let i = 0; i < good + bad; i++) {
    const audio = randomBytes(bytes);
    const title = i < good ? `Roadmap review ${i + 1}` : `Supplier call ${i - good + 1}`;
    const folder = `items/2026-12-01 ${title} (${i})`;
    const sha256 = i < good ? createHash('sha256').update(audio).digest('hex') : '0'.repeat(64);
    entries.push([`${folder}/recording.json`, json({
      format: 1, id: randomUUID(), title, uploadedAt: '2026-12-01T10:00:00Z', recordedAt: null, attendees: [], tags: [], locales: 'nl-NL',
      state: 'Done', failureReason: null, failureDetail: null, detailsConfirmed: true, typeId: null, processedAt: null,
      fileName: 'original.m4a', contentType: 'audio/mp4', sizeBytes: audio.length, parts: [], steps: [], joinedFrom: [],
      files: [{ name: 'original.m4a', size: audio.length, sha256 }],
    })], [`${folder}/original.m4a`, audio]);
  }
  return zip(entries);
}

const dir = mkdtempSync(join(tmpdir(), 'tatl-import-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const saved = (name, data) => {
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
};

const card = (page) => page.locator('#import');
const choose = (page) => card(page).getByRole('button', { name: 'Choose a file' });
const pick = async (page, path) => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose(page).click()]);
  await chooser.setFiles(path);
};
const says = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor();
const noImport = (page) => page.evaluate(() => fetch('/api/import', { method: 'DELETE' }).then((r) => r.status));

async function openImport(options) {
  const { context, page } = await open('/settings.html#data', options);
  await noImport(page);
  await page.reload();
  await choose(page).waitFor();
  return { context, page };
}

/** The chunk number `from` of an upload waits until `go` is called; the ones before it pass. */
async function hold(page, from = 2) {
  let chunks = 0;
  let go;
  const released = new Promise((resolve) => { go = resolve; });
  let held;
  const stands = new Promise((resolve) => { held = resolve; });
  await page.route('**/api/import/upload/**', async (route) => {
    if (route.request().method() !== 'PATCH' || ++chunks < from) return route.continue();
    held();
    await released;
    await route.continue().catch(() => {});
  });
  return { stands, go };
}

for (const [width, height] of [[390, 844], [1440, 900]]) {
  for (const scheme of ['light', 'dark']) {
    test(`${width} px ${scheme}: a person imports a file, sees the progress and the result, also after a reload`, async () => {
      const { context, page } = await openImport({ width, height, scheme });
      await card(page).scrollIntoViewIfNeeded();
      await shot(page, `import-before-${width}-${scheme}`);
      await axe(page);
      const upload = await hold(page);
      await pick(page, saved(`both-${width}-${scheme}.zip`, exportFile({ good: 2, bad: 1, bytes: 3 * 1024 ** 2 })));
      await upload.stands;
      await says(page, '#import-line', /^Uploading [1-9]\d%$/);
      assert.match(await card(page).innerText(), /Keep this page open until the upload is done\./);
      await card(page).scrollIntoViewIfNeeded();
      await shot(page, `import-during-${width}-${scheme}`);
      await fits(page);
      await axe(page);
      upload.go();
      await says(page, '#import-result', '2 recordings added.');
      await says(page, '#export-amount', /^\d+ recordings?, /);
      for (let i = 0; i < 2; i++) {
        const text = await card(page).innerText();
        assert.match(text, /1 recording could not be read:\s+2026-12-01 Supplier call 1 \(2\): one of its files is damaged/);
        assert.match(text, /Your Speech key and Claude token are missing\./);
        assert.ok(text.includes(ADDRESS), text);
        await page.reload();
        await says(page, '#import-result', '2 recordings added.');
      }
      await card(page).scrollIntoViewIfNeeded();
      await shot(page, `import-after-${width}-${scheme}`);
      await fits(page);
      await axe(page);
      await card(page).getByRole('link', { name: 'See your recordings' }).click();
      await page.getByText('Roadmap review 1').first().waitFor();
      await context.close();
    });
  }
}

test('a reload halfway: the same file goes on where it was', async () => {
  const { context, page } = await openImport();
  const path = saved('halfway.zip', exportFile({ bytes: 12 * 1024 ** 2 }));
  const upload = await hold(page);
  await pick(page, path);
  await upload.stands;
  await page.reload();
  await says(page, '#import-note', 'Choose the same file again to go on.');
  await page.unroute('**/api/import/upload/**');
  const sent = [];
  page.on('request', (r) => r.url().includes('/api/import/upload') && sent.push([r.method(), r.headers()['upload-offset']]));
  await pick(page, path);
  await says(page, '#import-result', '1 recording added.');
  assert.ok(!sent.some(([method]) => method === 'POST'), JSON.stringify(sent));
  assert.ok(Number(sent.find(([method]) => method === 'PATCH')[1]) > 0, JSON.stringify(sent));
  await context.close();
});

test('a connection that drops during the upload comes back by itself', async () => {
  const { context, page } = await openImport({ width: 390, height: 844 });
  let chunks = 0;
  await page.route('**/api/import/upload/**', async (route) => {
    if (route.request().method() !== 'PATCH' || ++chunks !== 2) return route.continue();
    await context.setOffline(true);
    await route.abort('internetdisconnected');
  });
  await pick(page, saved('drop.zip', exportFile({ bytes: 12 * 1024 ** 2 })));
  await says(page, '#import-note', 'No connection. The upload goes on by itself.');
  assert.equal(await page.locator('#import-heard').textContent(), 'No connection. The upload goes on by itself.');
  await shot(page, 'import-offline-390');
  await axe(page);
  await context.setOffline(false);
  await says(page, '#import-result', '1 recording added.');
  await context.close();
});

test('Stop asks first; a yes ends the upload and says that the added recordings stay', async () => {
  const { context, page } = await openImport();
  const upload = await hold(page);
  await pick(page, saved('stop.zip', exportFile({ bytes: 12 * 1024 ** 2 })));
  await upload.stands;
  const questions = [];
  page.once('dialog', (d) => { questions.push(d.message()); d.dismiss(); });
  await card(page).getByRole('button', { name: 'Stop' }).click();
  await card(page).getByRole('button', { name: 'Stop' }).waitFor();
  page.once('dialog', (d) => { questions.push(d.message()); d.accept(); });
  await card(page).getByRole('button', { name: 'Stop' }).click();
  await says(page, '#import-note', 'Import stopped. The recordings that are already added stay.');
  assert.deepEqual(questions, Array(2).fill('Stop the import? The recordings that are already added stay.'));
  upload.go();
  await until(async () => assert.equal(await page.evaluate(() => fetch('/api/import').then((r) => r.status)), 404));
  await context.close();
});

test('a file that is no export is refused in plain words', async () => {
  const { context, page } = await openImport({ width: 390, height: 844, scheme: 'dark' });
  await pick(page, saved('notes.zip', Buffer.from('these are notes')));
  await says(page, '#import-error', 'This is not an export of Tatl.');
  await shot(page, 'import-refused-390-dark');
  await axe(page);
  await context.close();
});

test('another device sees how far the reading is', async () => {
  const { context, page } = await open('/', { width: 390, height: 844 });
  let done = 12;
  await page.route('**/api/import', (route) => route.fulfill({ json: { phase: 'reading', done: done++, total: 40, added: 0, alreadyThere: 0, problems: [], reason: null, speechEndpoint: null, speechKeyMissing: false, claudeTokenMissing: false } }));
  await page.goto(`${base}/settings.html#data`);
  await says(page, '#import-line', '12 of 40 recordings');
  await says(page, '#import-line', '13 of 40 recordings');
  assert.equal(await page.locator('#import-heard').textContent(), 'Import started.', 'the steps are not said');
  assert.equal(await page.locator('#import-line').getAttribute('role'), null);
  await card(page).scrollIntoViewIfNeeded();
  await shot(page, 'import-reading-390');
  await axe(page);
  await context.close();
});

test('keyboard only: choose a file, and the end is said', async () => {
  const { context, page } = await openImport();
  const chosen = page.waitForEvent('filechooser'); // listens early: a press right after the first listener can miss it
  await button(page).focus();
  for (let i = 0; i < 10 && !await choose(page).evaluate((e) => e === document.activeElement); i++) await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.outerHTML), '<button type="button" class="primary">Choose a file</button>');
  await page.keyboard.press('Enter');
  await (await chosen).setFiles(saved('keys.zip', exportFile()));
  await says(page, '#import-heard', 'Import finished. 1 recording added.');
  await choose(page).focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Go to Connections');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Azure Speech' }).waitFor();
  assert.equal(new URL(page.url()).hash, '#connections');
  await context.close();
});
