// Run: node web/e2e/remove.e2e.mjs (also in npm run e2e). Remove a file that did not upload, on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const NAME = 'Supplier call.m4a';

test('a failed file is removed after the question, Cancel keeps it, and it stays away after a reload', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  await page.route('**/api/uploads**', (route) => route.fulfill({ status: 404 })); // as an earlier server: the upload fails
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', { name: NAME, mimeType: 'audio/mp4', buffer: Buffer.alloc(4096, 1) });
  await page.waitForURL(/\/add\.html\?local=/);
  const sheet = page.locator('.sheet-row');
  await sheet.getByRole('button', { name: `Remove ${NAME}` }).waitFor();

  const addPage = page.url();
  assert.equal(await page.locator('.upload-bar').isHidden(), true, 'the add page says it in the rows');
  await page.goto(`${base}/`);
  await page.locator('.upload-bar summary').click();
  const remove = page.locator('.upload-bar').getByRole('button', { name: `Remove ${NAME}` });
  await remove.waitFor();
  await shot(page, 'remove-1-bar');
  await remove.click();
  const question = page.getByRole('dialog', { name: 'Remove this file?' });
  assert.match(await question.innerText(), /only copy/);
  await shot(page, 'remove-2-question');
  await question.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).length), 1);
  assert.equal(await remove.count(), 1);

  await remove.click();
  await question.getByRole('button', { name: 'Remove' }).click();
  await page.locator('.upload-bar').waitFor({ state: 'hidden' });
  await shot(page, 'remove-3-after');

  await page.goto(addPage);
  await page.locator('.sheet h1').waitFor();
  await sleep(2500); // the bar reads the outbox again
  assert.equal(await sheet.count(), 0);
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await sleep(500);
  assert.equal(await page.locator('.upload-bar').isHidden(), true);
  await context.close();
});

test('removing the lead in the joined add sheet leaves the other file as a normal recording', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  await page.route('**/api/uploads**', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', ['One.m4a', 'Two.m4a'].map((name) => ({ name, mimeType: 'audio/mp4', buffer: Buffer.alloc(4096, 1) })));
  await page.waitForURL(/\/add\.html\?local=/);
  await page.getByRole('switch').check();
  await page.locator('#parts li').nth(1).waitFor();
  await page.locator('#parts').getByRole('button', { name: 'Remove One.m4a' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await page.locator('.sheet-row').getByRole('button', { name: 'Remove Two.m4a' }).waitFor();
  assert.equal(await page.locator('.sheet-row').count(), 1);
  const joins = await page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).map((r) => r.join));
  assert.deepEqual(joins, [null]);
  await context.close();
});

test('after a removal in the add sheet the focus goes to the next Remove button, then to the heading', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  await page.route('**/api/uploads**', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.setInputFiles('#pick', ['One.m4a', 'Two.m4a', 'Three.m4a'].map((name) => ({ name, mimeType: 'audio/mp4', buffer: Buffer.alloc(4096, 1) })));
  await page.waitForURL(/\/add\.html\?local=/);
  await page.locator('.sheet-row').nth(2).waitFor();
  const focused = () => page.evaluate(() => document.activeElement.ariaLabel ?? document.activeElement.tagName);
  const removeByKeyboard = async (scope, name) => {
    await scope.getByRole('button', { name: `Remove ${name}` }).press('Enter');
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).press('Enter');
  };
  const rowNames = await page.locator('.sheet-row').evaluateAll((rows) => rows.map((r) => r.dataset.file));

  await page.getByRole('switch').check(); // the joined list has its own buttons
  await page.locator('#parts li').nth(2).waitFor();
  const parts = await page.locator('#parts li strong').allInnerTexts();
  await removeByKeyboard(page.locator('#parts'), parts[0]);
  await until(async () => (await focused()) === `Remove ${parts[1]}`, 'no focus on the next part');

  await page.getByRole('switch').uncheck();
  const [first, last] = rowNames.filter((n) => n !== parts[0]);
  await removeByKeyboard(page.locator('.sheet-row'), first);
  await until(async () => (await focused()) === `Remove ${last}`, 'no focus on the next row');
  await removeByKeyboard(page.locator('.sheet-row'), last);
  await until(async () => (await focused()) === 'H1', 'no focus on the heading');
  await context.close();
});

// The service worker uploads and the server never answers the PATCH, so only an abort ends the run.
async function held() {
  const context = await browser.newContext();
  const requests = [];
  await context.route('**/api/uploads**', (route) => {
    const request = route.request();
    requests.push({ method: request.method(), worker: !!request.serviceWorker(), metadata: request.headers()['upload-metadata'] });
    if (request.method() === 'POST') return route.fulfill({ status: 201, headers: { Location: '/api/uploads/held', 'Tus-Resumable': '1.0.0' } });
  });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [] }) : route.continue()));
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await page.evaluate(async () => {
    window.messages = [];
    window.results = [];
    new BroadcastChannel('tatl-upload').onmessage = (e) => window.messages.push(e.data);
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'sync-result') window.results.push(e.data); });
    await navigator.serviceWorker.ready;
  });
  return { context, page, requests };
}
const syncWorker = (page) => page.evaluate(async () => (await navigator.serviceWorker.ready).active.postMessage({ type: 'sync' }));
const until = async (check, what) => {
  for (let i = 0; !(await check()); i++) { assert.ok(i < 100, what); await sleep(100); }
};
const addFiles = (page, names) => page.evaluate(async (files) => {
  const outbox = await import('/lib/outbox.js');
  const ids = [];
  for (const name of files) ids.push(await outbox.addToOutbox(new File([new Uint8Array(4096)], name, { type: 'audio/mp4' })));
  if (ids.length > 1) for (const [i, id] of ids.entries()) await outbox.setJoin(id, { lead: ids[0], part: i + 1 });
  return ids;
}, names);
const records = (page) => page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).map((r) => ({ localId: r.localId, join: r.join, file: !!r.file, recordingId: r.recordingId })));

test('removing a file stops the service worker upload, and the next sync does not bring it back', async () => {
  const { context, page, requests } = await held();
  await addFiles(page, [NAME]);
  await syncWorker(page);
  await until(() => requests.some((r) => r.method === 'PATCH'), 'no PATCH');
  assert.ok(requests.every((r) => r.worker), 'the service worker must be the uploader');

  await page.locator('.upload-bar summary').click();
  await page.locator('.upload-bar').getByRole('button', { name: `Remove ${NAME}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await until(() => page.evaluate(() => window.results.length > 0), 'the worker run did not end');
  const count = requests.length;

  await syncWorker(page);
  await until(() => page.evaluate(() => window.results.length > 1), 'no second run');
  assert.equal(requests.length, count);
  assert.deepEqual(await records(page), []);
  // The page also asks for a sync (a second after load, on focus), so there can be more than two runs: none may upload or fail.
  assert.deepEqual(await page.evaluate(() => window.results.filter((r) => r.uploaded || r.failed)), []);
  assert.equal(await page.evaluate(() => window.messages.some((m) => m.failed)), false);
  await context.close();
});

test('a restart stops the service worker upload, and the worker starts it again from the changed record', async () => {
  const { context, page, requests } = await held();
  const [lead, part] = await addFiles(page, ['One.m4a', 'Two.m4a']);
  await syncWorker(page);
  await until(() => requests.some((r) => r.method === 'PATCH'), 'no PATCH');
  assert.match(requests[0].metadata, /(^|,)join /);

  // Not through the bar, so no page asks for a sync.
  const count = requests.length;
  await page.evaluate(async (id) => (await import('/lib/discard.js')).discardUpload(id, await import('/lib/outbox.js'), 100), part);
  await until(() => requests.slice(count).some((r) => r.method === 'PATCH'), 'the upload did not start again');
  assert.deepEqual(await records(page), [{ localId: lead, join: null, file: true, recordingId: null }]);
  assert.equal(await page.evaluate(() => window.messages.some((m) => m.failed)), false);

  const [created] = requests.slice(count);
  assert.equal(created.method, 'POST');
  assert.equal(created.worker, true);
  assert.doesNotMatch(created.metadata, /(^|,)join /);
  await context.close();
});

// Settings has no tus, so only the service worker can upload there. Safari and Firefox have no Background Sync.
for (const backgroundSync of [true, false]) {
  test(`a removal on Settings restarts the upload of the other file at once, once${backgroundSync ? '' : ', without Background Sync'}`, async () => {
    const { context, page, requests } = await held();
    const worker = context.serviceWorkers()[0];
    if (!backgroundSync) await worker.evaluate(() => Object.defineProperty(self.registration, 'sync', { value: undefined }));
    const [lead] = await addFiles(page, ['One.m4a', 'Two.m4a']);
    await page.goto(`${base}/settings.html`);
    await page.locator('.upload-bar summary').click();
    await syncWorker(page);
    await until(() => requests.some((r) => r.method === 'PATCH'), 'no PATCH');
    await sleep(1500); // the sync that each page asks for a second after its load is over

    const count = requests.length;
    const created = () => requests.slice(count).filter((r) => r.method === 'POST');
    await page.locator('.upload-bar').getByRole('button', { name: 'Remove Two.m4a' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    for (let i = 0; !created().length; i++) { assert.ok(i < 20, 'the upload did not start again within 2 s'); await sleep(100); }
    await sleep(1500);
    assert.equal(created().length, 1);
    assert.equal(created()[0].worker, true);
    assert.doesNotMatch(created()[0].metadata, /(^|,)join /);
    assert.deepEqual(await records(page), [{ localId: lead, join: null, file: true, recordingId: null }]);
    await context.close();
  });
}

test('a removal on Settings starts the other file when no upload runs', async () => {
  const { context, page, requests } = await held();
  await context.serviceWorkers()[0].evaluate(() => Object.defineProperty(self.registration, 'sync', { value: undefined }));
  let down = true; // the first run fails and ends
  await context.route('**/api/uploads**', (route) => (down ? route.fulfill({ status: 500 }) : route.fallback()));
  await addFiles(page, ['One.m4a']);
  await addFiles(page, ['Two.m4a']);
  await page.goto(`${base}/settings.html`);
  await page.locator('.upload-bar summary').click();
  await sleep(2000); // the sync of the page load is over
  down = false;
  assert.equal(requests.length, 0);

  await page.locator('.upload-bar').getByRole('button', { name: 'Remove Two.m4a' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await until(() => requests.some((r) => r.method === 'PATCH'), 'the upload did not start');
  assert.equal(requests.filter((r) => r.method === 'POST').length, 1);
  await context.close();
});

test('after all files are removed no upload starts', async () => {
  const { context, page, requests } = await held();
  await addFiles(page, ['One.m4a', 'Two.m4a']);
  await page.goto(`${base}/settings.html`);
  await page.locator('.upload-bar summary').click();
  await syncWorker(page);
  await until(() => requests.some((r) => r.method === 'PATCH'), 'no PATCH');
  const remove = async (name) => {
    await page.locator('.upload-bar').getByRole('button', { name: `Remove ${name}` }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  };
  await remove('One.m4a'); // the second file uploads now
  await until(() => requests.filter((r) => r.method === 'POST').length === 2, 'the second file did not start');
  await remove('Two.m4a');
  await page.locator('.upload-bar').waitFor({ state: 'hidden' });
  const count = requests.length;
  await sleep(2000);
  assert.equal(requests.length, count);
  assert.deepEqual(await records(page), []);
  await context.close();
});
