// Run: npm run e2e --prefix web. Needs docker (postgres) and a Debug build of Tatl.Host.
// E2E_SHOTS=<dir> saves a screenshot per step. E2E_VIDEO=<dir> records a video per test. E2E_PG=<connection string> reuses a database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

async function newPage() {
  const context = await browser.newContext({ recordVideo: process.env.E2E_VIDEO ? { dir: process.env.E2E_VIDEO } : undefined });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { type: 'module' }).then(() => navigator.serviceWorker.ready));
  await page.reload(); // the service worker now controls the page
  assert.ok(await page.evaluate(() => !!navigator.serviceWorker.controller));
  return { context, page };
}

// A multipart POST to /share, as the Android share sheet does it.
async function share(page, name, bytes) {
  await page.evaluate(({ name, bytes }) => {
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share', enctype: 'multipart/form-data' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'audio' });
    const data = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 65536) crypto.getRandomValues(data.subarray(i, Math.min(i + 65536, bytes)));
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], name, { type: 'audio/mp4' }));
    input.files = transfer.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, { name, bytes });
  await page.waitForURL(/\/add\.html\?local=/);
}

// Three files in one multipart POST, as the share sheet sends several.
async function shareMany(page, names) {
  await page.evaluate((names) => {
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share', enctype: 'multipart/form-data' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'audio', multiple: true });
    const transfer = new DataTransfer();
    for (const name of names) transfer.items.add(new File([new Uint8Array(4096)], name, { type: 'audio/mp4' }));
    input.files = transfer.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  }, names);
  await page.waitForURL(/\/add\.html\?local=[^,]+,[^,]+,[^,]+$/);
}

// Not page.waitForFunction: it takes a returned Promise as true, so it passed before the upload ended.
// The outbox file is cleared only when the server has answered the last request.
async function uploaded(page) {
  for (const deadline = Date.now() + 60000; Date.now() < deadline; await sleep(500)) {
    const done = await page.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open('tatl');
      open.onsuccess = () => {
        const all = open.result.transaction('outbox').objectStore('outbox').getAll();
        all.onsuccess = () => { open.result.close(); resolve(all.result.length > 0 && all.result.every((r) => r.recordingId && !r.file)); };
      };
    }));
    if (done) return;
  }
  assert.fail('the upload did not finish');
}

const MB = 1024 * 1024;
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });

test('a multipart POST to /share uploads the file and lists the recording', async () => {
  const { context, page } = await newPage();
  const seen = [];
  page.on('console', (m) => seen.push(`console ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message}`));
  page.on('response', async (r) => seen.push(`${Date.now() % 100000} ${r.status()} ${r.url()}${r.url().endsWith('/api/recordings') ? ` ${await r.text().catch((e) => e.message)}` : ''}`));
  await share(page, 'Weekly 2026-12-01 10-00.m4a', 12 * MB);
  await page.locator('.sheet-row[data-file="Weekly 2026-12-01 10-00.m4a"]').waitFor();
  assert.equal(await page.locator('.row-title').inputValue(), 'Weekly 2026-12-01 10-00');
  // Leaving the page before the last answer aborts the final request, and the home page uploads the file again.
  await uploaded(page);
  await page.goto(`${base}/`);
  try {
    await page.waitForSelector('#recordings li a', { timeout: 30000 });
  } catch (e) {
    const state = await page.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open('tatl');
      open.onsuccess = () => {
        const all = open.result.transaction('outbox').objectStore('outbox').getAll();
        all.onsuccess = () => { open.result.close(); resolve({
          rows: document.getElementById('recordings').children.length,
          empty: !document.getElementById('empty').hidden,
          loadError: !document.getElementById('loadError').hidden,
          view: document.body.dataset.view ?? 'app',
          outbox: all.result.map((r) => ({ localId: r.localId, recordingId: r.recordingId, file: !!r.file })),
        }); };
      };
    }));
    throw new Error(`${e.message}\n${page.url()}\n${JSON.stringify(state)}\n${seen.join('\n')}`);
  }
  assert.ok((await page.locator('#recordings li').count()) >= 1);
  await context.close();
});

test('sharing three files opens one sheet with a row per file', async () => {
  const { context, page } = await newPage();
  await shareMany(page, ['One.m4a', 'Two.m4a', 'Three.m4a']);
  await page.locator('.sheet-row').nth(2).waitFor();
  assert.deepEqual(await page.locator('.sheet-row').evaluateAll((rows) => rows.map((r) => r.dataset.file)), ['One.m4a', 'Two.m4a', 'Three.m4a']);
  assert.equal(await page.locator('h1').innerText(), '3 recordings');
  await context.close();
});

test('the upload resumes after offline/online and metadata typed meanwhile is saved', async () => {
  const { context, page } = await newPage();
  // Slow each chunk so the upload is still running when the connection drops.
  await context.route('**/api/uploads/*', async (route) => { await sleep(1000); await route.continue(); });
  await share(page, 'Offsite 2026-12-02 09-30.m4a', 12 * MB);
  await page.waitForFunction(() => Number(document.querySelector('.sheet-row progress')?.value) > 0, null, { timeout: 30000 });
  await shot(page, '1-share-progress');
  await page.fill('.row-title', 'Typed during upload');
  await page.click('button.start');
  await page.waitForURL(/\/recording\.html\?local=/);
  await context.setOffline(true);
  await sleep(2000);
  await shot(page, '2-offline-paused');
  assert.ok(Number(await page.locator('#progress').getAttribute('value')) < 100);
  await context.setOffline(false);
  const seen = [];
  page.on('console', (m) => seen.push(`console ${m.type()}: ${m.text()}`));
  page.on('requestfailed', (r) => seen.push(`failed ${r.method()} ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => seen.push(`${r.status()} ${r.request().method()} ${r.url()}`));
  try {
    await page.waitForFunction(() => document.getElementById('title').value === 'Typed during upload', null, { timeout: 90000 });
  } catch (e) {
    const state = await page.evaluate(() => new Promise((resolve) => {
      const open = indexedDB.open('tatl');
      open.onsuccess = () => {
        const all = open.result.transaction('outbox').objectStore('outbox').getAll();
        all.onsuccess = () => { open.result.close(); resolve({
          url: location.href, title: document.getElementById('title').value, status: document.getElementById('status').textContent,
          upload: document.getElementById('uploadText').textContent, progress: document.getElementById('progress').value,
          outbox: all.result.map((r) => ({ recordingId: r.recordingId, file: !!r.file, metadata: r.metadata, uploadUrl: r.uploadUrl })),
        }); };
      };
    }));
    throw new Error(`${e.message}\n${JSON.stringify(state)}\n${seen.join('\n')}`);
  }
  await shot(page, '3-resumed-saved');
  assert.equal(await page.locator('#title').inputValue(), 'Typed during upload');
  const list = await page.evaluate(() => fetch('/api/recordings').then((r) => r.json()));
  assert.ok(list.some((r) => r.title === 'Typed during upload'));
  await context.close();
});

test('the home list recovers when the first list request fails', async () => {
  const { context, page } = await newPage();
  await share(page, 'Retry 2026-12-03 08-00.m4a', 1 * MB);
  await uploaded(page);
  let calls = 0;
  await context.route('**/api/recordings', (route) => (calls++ === 0 ? route.fulfill({ status: 500, body: 'boom' }) : route.continue()));
  await page.goto(`${base}/`);
  await page.waitForSelector('#recordings li a', { timeout: 30000 });
  assert.ok(calls >= 2);
  assert.ok(await page.locator('#loadError').isHidden());
  await context.close();
});

test('the home list shows a recording that the home page itself uploads', async () => {
  const { context, page } = await newPage();
  await share(page, 'Leave 2026-12-04 11-00.m4a', 12 * MB);
  await page.goto(`${base}/`); // aborts the add page upload; the home page sends the file again
  await page.waitForSelector('#recordings li a', { timeout: 60000 });
  await context.close();
});

// A multipart share carries no recorded time: give A, B and C the times 1, 2 and 3 seconds in the outbox.
const dateFiles = (page) => page.evaluate(() => new Promise((resolve) => {
  const open = indexedDB.open('tatl');
  open.onsuccess = () => {
    const tx = open.result.transaction('outbox', 'readwrite');
    const store = tx.objectStore('outbox');
    store.getAll().onsuccess = (e) => {
      for (const r of e.target.result) store.put({ ...r, file: new File([r.file], r.file.name, { type: r.file.type, lastModified: ('ABC'.indexOf(r.file.name[0]) + 1) * 1000 }) });
    };
    tx.oncomplete = () => { open.result.close(); resolve(); };
  };
}));

const names = async (page) => { await page.locator('#parts li').nth(2).waitFor(); return page.locator('#parts li strong').allInnerTexts(); };

test('Join into one recording: ordered list, Move up, Save sends PUT /parts, PATCH and confirm; switching off restores the cards', async () => {
  const { context, page } = await newPage();
  const sent = [];
  context.on('request', (r) => { if (/\/api\/recordings\/[^/]+(\/parts|\/confirm)?$/.test(new URL(r.url()).pathname) && r.method() !== 'GET') sent.push(`${r.method()} ${new URL(r.url()).pathname.replace(/[0-9a-f-]{36}/, ':id')} ${r.postData() ?? ''}`); });
  await context.setOffline(true); // no upload finishes while the switch is used
  await shareMany(page, ['A.m4a', 'B.m4a', 'C.m4a']);
  await page.locator('.sheet-row').nth(2).waitFor();
  await dateFiles(page);
  await page.locator('#join').check();
  await page.locator('#parts').waitFor();
  assert.equal(await page.locator('.sheet-list').isHidden(), true);
  assert.deepEqual(await names(page), ['A.m4a', 'B.m4a', 'C.m4a']);
  await shot(page, 'join-on');

  await page.locator('#join').uncheck();
  await page.locator('.sheet-list').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#parts').count(), 0);
  await page.locator('#join').check();
  await page.locator('#parts').waitFor();
  await context.setOffline(false);

  await page.getByRole('button', { name: 'Move up: C.m4a' }).click();
  await page.locator('#parts li strong').first().waitFor();
  for (const deadline = Date.now() + 5000; (await names(page)).join() !== 'A.m4a,C.m4a,B.m4a' && Date.now() < deadline; await sleep(100));
  assert.deepEqual(await names(page), ['A.m4a', 'C.m4a', 'B.m4a']);
  await page.fill('.joined input', 'Parts meeting');
  await page.click('button.start');
  await page.waitForURL(/\/recording\.html\?(id|local)=/);
  for (const deadline = Date.now() + 60000; !sent.some((r) => r.includes('/confirm')) && Date.now() < deadline; await sleep(500));
  sent.splice(0, sent.length, ...new Set(sent)); // the page and the service worker can both send: the calls repeat safely
  assert.match(sent[0], /^PUT \/api\/recordings\/:id\/parts \{"parts":\[1,3,2\]\}$/);
  assert.match(sent[1], /^PATCH /);
  assert.match(sent[2], /^POST \/api\/recordings\/:id\/confirm/);
  await context.close();
});

test('the upload bar shows progress on the home and settings pages and hides at the end', async () => {
  const { context, page } = await newPage();
  await context.route('**/api/uploads/*', async (route) => { await sleep(1000); await route.continue(); });
  await shareMany(page, ['Bar1.m4a', 'Bar2.m4a', 'Bar3.m4a']);
  await page.goto(`${base}/`);
  const bar = page.locator('.upload-bar');
  await bar.waitFor({ state: 'visible', timeout: 30000 });
  assert.match(await bar.locator('.ub-text').innerText(), /^\d files?, \d+%$/);
  await page.setViewportSize({ width: 390, height: 800 });
  await bar.locator('summary').click();
  await shot(page, 'bar-home-rows');
  await bar.locator('summary').click();
  await page.goto(`${base}/settings.html`);
  await bar.waitFor({ state: 'visible', timeout: 30000 });
  await shot(page, 'bar-settings');
  const percentOf = async () => Number((await bar.locator('.ub-text').innerText()).match(/(\d+)%/)?.[1] ?? -1);
  const first = await percentOf();
  await page.waitForFunction((n) => Number(document.querySelector('.upload-bar .ub-text')?.textContent.match(/(\d+)%/)?.[1]) > n, first, { timeout: 30000 });
  await uploaded(page);
  await bar.waitFor({ state: 'hidden', timeout: 15000 });
  await context.close();
});

test('offline, the upload bar says that files wait for a connection', async () => {
  const { context, page } = await newPage();
  await context.setOffline(true);
  await shareMany(page, ['Off1.m4a', 'Off2.m4a', 'Off3.m4a']);
  await page.goto(`${base}/`).catch(() => {});
  await page.locator('.upload-bar .ub-text').filter({ hasText: 'wait for a connection.' }).waitFor({ timeout: 15000 });
  await shot(page, 'bar-offline');
  await context.setOffline(false);
  await uploaded(page);
  await page.locator('.upload-bar').waitFor({ state: 'hidden', timeout: 30000 });
  await context.close();
});

// The page uploader is gone once the add page is left, so the service worker takes the file: its progress and stops reach the bar.
async function stoppedBar(status, shotName) {
  const { context, page } = await newPage();
  await context.route('**/api/uploads', (route) => (route.request().method() === 'POST' ? route.fulfill({ status, body: 'no' }) : route.continue()));
  await share(page, `Stop${status}.m4a`, 1 * MB);
  await page.goto(`${base}/settings.html`);
  return { context, page, bar: page.locator('.upload-bar'), shot: () => shot(page, shotName) };
}

test('a refused upload shows "not uploaded yet" and Try again uploads it', async () => {
  const { context, page, bar, shot: take } = await stoppedBar(400, 'bar-failed');
  await bar.locator('.ub-text').filter({ hasText: '1 file is not uploaded yet.' }).waitFor({ timeout: 30000 });
  await take();
  await context.unroute('**/api/uploads');
  await bar.getByRole('button', { name: 'Try again' }).click();
  await bar.waitFor({ state: 'hidden', timeout: 30000 });
  await context.close();
});

test('a sign-in failure shows the sign-in text with a login link', async () => {
  const { context, bar, shot: take } = await stoppedBar(401, 'bar-signin');
  await bar.locator('.ub-text').filter({ hasText: 'Sign in to continue the upload.' }).waitFor({ timeout: 30000 });
  assert.match(await bar.locator('.ub-act a').getAttribute('href'), /^\/\.auth\/login\/github/);
  await take();
  await context.close();
});
