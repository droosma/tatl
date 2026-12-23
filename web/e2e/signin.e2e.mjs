// Run: npm run e2e --prefix web. The home page shows the sign-in view, the no access view or the app (#556).
// E2E_SHOTS=<dir> saves the screenshots of both views for the PR proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const APP = 'header.top, #q, #filters, #recordings, #pane, #loadError, #status';
const visible = (page, selector) => page.locator(selector).evaluateAll((els) => els.filter((e) => e.checkVisibility()).map((e) => e.id || e.className));

async function open({ signedIn, list, ...options } = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const requests = [];
  page.on('request', (r) => requests.push(new URL(r.url()).pathname));
  if (signedIn) await context.request.get(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  if (list) await page.route('**/api/recordings', (route) => route.fulfill(list));
  // Every frame notes a view that shows, so a flash does not get past the test.
  await page.addInitScript(() => {
    window.__flashed = [];
    const look = () => {
      for (const id of ['signin', 'noAccess']) if (document.getElementById(id)?.checkVisibility()) window.__flashed.push(id);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return { context, page, requests };
}

async function shots(page, name) {
  if (!process.env.E2E_SHOTS) return;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${width}-${colorScheme}.png` });
    }
  }
}

test('without a session only the sign-in view shows, and no request for recordings goes out', async () => {
  const { context, page, requests } = await open();
  await page.goto(`${base}/`);
  const link = page.getByRole('link', { name: 'Sign in with GitHub' });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/.auth/login/github?post_login_redirect_uri=/');
  await sleep(2500); // past the retry of a failed list load
  assert.deepEqual(await visible(page, APP), []);
  assert.deepEqual(await visible(page, '#noAccess, [role=alert]'), []);
  assert.deepEqual(requests.filter((p) => p.startsWith('/api/recordings')), []);
  await shots(page, 'signin');
  await context.close();
});

test('the phone sign-in view fits without a scroll', async () => {
  const { context, page } = await open({ viewport: { width: 390, height: 844 } });
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Sign in with GitHub' }).waitFor();
  const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
  assert.ok(size[0] <= 390 && size[1] <= 844, `page is ${size}`);
  await context.close();
});

test('a user without access sees only the no access view with their name, and Sign out works', async () => {
  const { context, page } = await open({ signedIn: true, list: { status: 403, body: '' } });
  await page.goto(`${base}/`);
  await page.getByRole('heading', { name: 'You are not on the list yet' }).waitFor();
  const me = await page.evaluate(() => fetch('/.auth/me').then((r) => r.json()));
  assert.equal(await page.locator('#noAccessName').innerText(), me.displayName || `github:${me.userId}`);
  assert.deepEqual(await visible(page, APP), []);
  assert.deepEqual(await visible(page, '#signin, [role=alert]'), []);
  await shots(page, 'no-access');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('link', { name: 'Sign in with GitHub' }).waitFor();
  await context.close();
});

test('a signed-in user never sees either view, also with a slow sign-in answer', async () => {
  const { context, page } = await open({ signedIn: true });
  await page.route('**/.auth/me', async (route) => { await sleep(500); await route.continue(); });
  await page.goto(`${base}/`);
  await page.locator('#add').waitFor();
  await sleep(500);
  assert.deepEqual(await page.evaluate(() => window.__flashed), []);
  assert.deepEqual(await visible(page, '#gate'), []);
  await context.close();
});

test('offline the app shows with the local recording, not a view', async () => {
  const { context, page } = await open({ signedIn: true });
  await page.goto(`${base}/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.evaluate(async () => (await import('/lib/outbox.js')).addToOutbox(new File([new Uint8Array(1000)], 'Train.m4a', { type: 'audio/mp4' })));
  await context.setOffline(true);
  await page.reload();
  await page.locator('.upload-bar', { hasText: 'waits for a connection' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__flashed), []);
  assert.deepEqual(await visible(page, '#gate'), []);
  await context.close();
});

const drop = (page, name) => page.evaluate((n) => {
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array(1000)], n, { type: 'audio/mp4' }));
  document.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
}, name);
const kept = (page) => page.evaluate(async () => (await (await import('/lib/outbox.js')).all()).length);

test('a session answer that takes long shows a waiting state, not the app, and keeps a dropped file', async () => {
  const { context, page } = await open();
  let answer;
  const held = new Promise((r) => { answer = r; });
  await page.route('**/.auth/me', async (route) => { await held; await route.continue(); });
  await page.goto(`${base}/`);
  await page.getByText('Still waiting for Tatl.').waitFor();
  assert.deepEqual(await visible(page, '#q, #filters, #recordings, #pane, #loadError, #gate'), []);
  await drop(page, 'Slow.m4a');
  await page.getByText('Kept on this device.').waitFor();
  assert.equal(await kept(page), 1);
  answer();
  await page.getByRole('link', { name: 'Sign in with GitHub' }).waitFor();
  assert.deepEqual(await visible(page, APP), []);
  await context.close();
});

test('a list answer that takes long never shows the app to an account without access', async () => {
  const { context, page } = await open({ signedIn: true });
  let answer;
  const held = new Promise((r) => { answer = r; });
  await page.route('**/api/recordings', async (route) => { await held; await route.fulfill({ status: 403, body: '' }); });
  await page.goto(`${base}/`);
  await page.getByText('Still waiting for Tatl.').waitFor();
  assert.deepEqual(await visible(page, '#q, #filters, #recordings, #pane, #loadError, #gate'), []);
  answer();
  await page.getByRole('heading', { name: 'You are not on the list yet' }).waitFor();
  assert.deepEqual(await visible(page, APP), []);
  await context.close();
});

test('a file dropped while the session is unknown opens the sheet when the app shows', async () => {
  const { context, page } = await open({ signedIn: true });
  let answer;
  const held = new Promise((r) => { answer = r; });
  await page.route('**/.auth/me', async (route) => { await held; await route.continue(); });
  await page.goto(`${base}/`);
  await page.getByText('Still waiting for Tatl.').waitFor();
  await drop(page, 'Early.m4a');
  await page.getByText('Kept on this device.').waitFor();
  answer();
  await page.locator('#pane.sheet-open').waitFor();
  await context.close();
});

test('a session without access and without a name shows no empty name', async () => {
  const { context, page } = await open();
  await page.route('**/.auth/me', (route) => route.fulfill({ status: 403, body: '' }));
  await page.goto(`${base}/`);
  await page.getByRole('heading', { name: 'You are not on the list yet' }).waitFor();
  assert.equal((await page.locator('.no-access p').innerText()).includes('signed in as'), false);
  await context.close();
});
