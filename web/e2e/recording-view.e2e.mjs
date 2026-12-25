// Run: node web/e2e/recording-view.e2e.mjs. The recording view mounts in any element and unmounts without a leftover.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const REC = { fileName: 's.m4a', contentType: 'audio/mp4', sizeBytes: 1024, recordedAt: '2026-12-01T10:00:00Z', attendees: [], tags: [], locales: 'en-US' };
const WORKING = { ...REC, id: 'ra', state: 'Transcribing', title: 'Recording A' };
const OTHER = { ...REC, id: 'rb', state: 'Queued', title: 'Recording B' };
const SPEAKING = { ...REC, id: 'rs', state: 'AwaitingSpeakers', title: 'Speakers', attendees: ['Ann'] };
const SPEAKERS = { attendees: ['Ann'], asking: null, labels: [{ label: 'Guest-1', proposal: null, saved: null, hasMore: false, sample: { line: 2 }, excerpts: [{ label: 'Guest-1', line: 2, context: [{ line: 2, label: 'Guest-1', text: 'hello all' }] }] }] };
// The view's timers are the ones created from its modules. The page mounts its own view too: compare with the timers before.
const leftover = async (page, before) => (await page.evaluate(() => window.__ourTimers())).filter((id) => !before.includes(id));

const open = async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 740 } });
  const page = await context.newPage();
  const errors = [], requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.addInitScript(() => {
    const live = new Map(), st = window.setTimeout, si = window.setInterval, ct = window.clearTimeout, ci = window.clearInterval;
    window.__ourTimers = () => [...live].filter(([, s]) => /recording-view|\/recording\/|flight\.js|fairy\.js|live\.js/.test(s)).map(([id]) => id);
    window.setTimeout = (fn, ms, ...a) => { const id = st(() => { live.delete(id); fn(...a); }, ms); live.set(id, new Error().stack); return id; };
    window.setInterval = (fn, ms, ...a) => { const id = si(fn, ms, ...a); live.set(id, new Error().stack); return id; };
    window.clearTimeout = (id) => { live.delete(id); ct(id); };
    window.clearInterval = (id) => { live.delete(id); ci(id); };
    window.__playing = false;
    HTMLMediaElement.prototype.play = function play() { window.__playing = true; return Promise.resolve(); };
    HTMLMediaElement.prototype.pause = function pause() { window.__playing = false; };
  });
  for (const r of [WORKING, OTHER, SPEAKING]) await page.route(`**/api/recordings/${r.id}`, (route) => route.fulfill({ json: r }));
  await page.route('**/api/recordings/rs/speakers', (route) => route.fulfill({ json: SPEAKERS }));
  await page.route('**/api/recordings/rs/clips', (route) => route.fulfill({ status: 200, body: '' }));
  await page.route('**/api/types', (route) => route.fulfill({ json: [] }));
  await page.goto(`${base}/recording.html?id=ra`);
  await page.waitForSelector('#state');
  await page.evaluate(async () => {
    const { mountRecording } = await import('/lib/recording-view.js');
    const host = Object.assign(document.createElement('div'), { id: 'host' });
    document.body.append(host);
    window.__titles = [];
    window.__mount = (id) => (window.__view = mountRecording(host, { id, onTitle: (t) => window.__titles.push(t) }));
  });
  return { context, page, errors, requests };
};

test('mount A, unmount, mount B in the same element: only B is left, no request for A follows, no timer of A is left', async () => {
  const { context, page, errors, requests } = await open();
  const before = await page.evaluate(() => window.__ourTimers());
  await page.evaluate(() => window.__mount('ra'));
  await page.waitForSelector('#host #state');
  await page.waitForFunction(() => window.__titles.includes('Recording A'));
  await page.waitForSelector('#host #pipeline.work');
  assert.ok((await leftover(page, before)).length > 0, 'the busy view has timers');
  await page.evaluate(() => window.__view.unmount());
  assert.deepEqual(await leftover(page, before), []);
  assert.equal(await page.locator('#host *').count(), 0);
  const mark = requests.length;
  await page.evaluate(() => window.__mount('rb'));
  await page.waitForFunction(() => window.__titles.includes('Recording B'));
  assert.equal(await page.locator('#host #pipeline').count(), 1);
  assert.equal(await page.locator('#host #heading').count(), 0);
  await sleep(300);
  assert.deepEqual(requests.slice(mark).filter((p) => p.endsWith('/ra')), []);
  assert.deepEqual(errors, []);
  await context.close();
});

test('unmount while the first answer is on its way: no error and no change', async () => {
  const { context, page, errors } = await open();
  const before = await page.evaluate(() => window.__ourTimers());
  await page.route('**/api/recordings/ra', async (route) => { await sleep(400); await route.fulfill({ json: WORKING }).catch(() => {}); });
  await page.evaluate(() => { window.__mount('ra'); window.__view.unmount(); });
  await sleep(900);
  assert.equal(await page.locator('#host *').count(), 0);
  assert.equal(await page.evaluate(() => window.__titles.length), 0);
  assert.deepEqual(await leftover(page, before), []);
  assert.deepEqual(errors, []);
  await context.close();
});

test('unmount while a voice sample plays: the audio stops', async () => {
  const { context, page, errors } = await open();
  const before = await page.evaluate(() => window.__ourTimers());
  await page.evaluate(() => window.__mount('rs'));
  await page.locator('#host button.play.voice').click();
  await page.waitForFunction(() => window.__playing === true);
  await page.evaluate(() => window.__view.unmount());
  assert.equal(await page.evaluate(() => window.__playing), false);
  assert.deepEqual(await leftover(page, before), []);
  assert.deepEqual(errors, []);
  await context.close();
});

for (const [name, breakStorage] of [
  ['the outbox cannot be read', () => { indexedDB.open = () => { throw new Error('storage blocked'); }; }],
  ['the clean-up of the outbox fails', () => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (store, mode) {
      if (mode === 'readwrite') throw new Error('storage broken');
      return transaction.call(this, store, mode);
    };
  }],
]) {
  test(`Save when ${name}: the PATCH is sent and Saved shows`, async () => {
    const { context, page, errors } = await open();
    const sent = [];
    await page.route('**/api/recordings/rd', (route) => {
      const patch = route.request().method() === 'PATCH' && route.request().postDataJSON();
      if (patch) sent.push(patch);
      return route.fulfill({ json: { ...REC, id: 'rd', state: 'Done', title: patch ? patch.title : 'Old' } });
    });
    // A kept value of an earlier Save gives the clean-up something to write.
    await page.evaluate(async () => {
      const outbox = await import('/lib/outbox.js');
      const localId = await outbox.addToOutbox(new File(['x'], 's.m4a'));
      await outbox.markUploaded(localId, 'rd');
      await outbox.setMetadata(localId, { title: 'Old' });
    });
    await page.evaluate(breakStorage);
    // The upload bar of the header reads the outbox too. On a busy machine it starts only now.
    await page.evaluate(async () => (await import('/lib/upload-bar.js')).startUploadBar());
    await page.evaluate(() => window.__mount('rd'));
    await page.waitForFunction(() => document.querySelector('#host #title')?.value === 'Old');
    await page.locator('#host').getByRole('tab', { name: 'Details' }).click();
    await page.locator('#host #title').fill('New');
    await page.locator('#host .rec-bar').getByRole('button', { name: 'Save' }).click(); // on a phone Save is in the bar
    await page.locator('#host #recStatus', { hasText: 'Saved.' }).waitFor();
    assert.deepEqual(sent.map((p) => p.title), ['New']);
    assert.deepEqual(errors, []);
    await context.close();
  });
}
