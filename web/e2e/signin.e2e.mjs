// Run: npm run e2e --prefix web. The home page shows the sign-in view, the no access view or the app (#556).
// Without access the person can ask for it (#576).
// E2E_SHOTS=<dir> saves the screenshots of both views for the PR proof.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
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

test('a light system theme keeps the paper ground away from the sign-in view', async () => {
  const { context, page } = await open({ colorScheme: 'light' });
  await page.goto(`${base}/`);
  await page.getByRole('link', { name: 'Sign in with GitHub' }).waitFor();
  assert.deepEqual(await visible(page, '.backdrop'), []);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(13, 12, 30)');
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
  assert.equal((await page.locator('#noAccessText').innerText()).includes('signed in as'), false);
  await context.close();
});

// A real person who is not on the list. Each test takes its own, because of the limit of calls for each person.
async function stranger(userId, options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await context.request.get(`${base}/.auth/login/github?userId=${userId}&post_login_redirect_uri=/`);
  const posts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/api/access-request')) posts.push(r.url()); });
  return { context, page, posts };
}
const askButton = (page) => page.getByRole('button', { name: 'Ask for access' });
const heading = (page, name) => page.getByRole('heading', { name }).waitFor();
const buttons = (page) => page.locator('#noAccess button').evaluateAll((els) => els.filter((e) => e.checkVisibility()).map((e) => e.innerText));
const axe = async (page) => assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id), []);

for (const [width, height, userId] of [[1440, 900, '21'], [390, 844, '22']]) {
  test(`at ${width} px: ask once with two quick presses, and see it at once after a reload`, async () => {
    const { context, page, posts } = await stranger(userId, { viewport: { width, height }, reducedMotion: 'reduce' });
    await page.goto(`${base}/`);
    await askButton(page).waitFor();
    assert.deepEqual(await buttons(page), ['Ask for access', 'Sign out']);
    await axe(page);
    await shots(page, `ask-before-${userId}`);
    await page.setViewportSize({ width, height });
    await askButton(page).evaluate((b) => { b.click(); b.click(); });
    await heading(page, 'I asked the admin');
    await page.getByText('You can come in as soon as you are added. Reload this page to try again.').waitFor();
    assert.deepEqual(await buttons(page), ['Sign out']);
    assert.equal(posts.length, 1);
    await axe(page);
    await shots(page, `ask-after-${userId}`);
    await page.reload();
    await heading(page, 'I asked the admin');
    assert.deepEqual(await buttons(page), ['Sign out']);
    assert.equal(posts.length, 1);
    await context.close();
  });

  test(`at ${width} px: a failure shows a message and the button stays`, async () => {
    const { context, page } = await stranger(`3${userId}`, { viewport: { width, height } });
    await page.route('**/api/access-request', (route) => route.request().method() === 'POST' ? route.fulfill({ status: 503, body: '' }) : route.continue());
    await page.goto(`${base}/`);
    await askButton(page).click();
    await page.getByRole('alert').filter({ hasText: 'I could not ask. Try again.' }).waitFor();
    assert.deepEqual(await buttons(page), ['Ask for access', 'Sign out']);
    await axe(page);
    await page.unroute('**/api/access-request');
    await askButton(page).click();
    await heading(page, 'I asked the admin');
    assert.equal(await page.getByRole('alert').count(), 0);
    await context.close();
  });

  test(`at ${width} px: a blocked person sees no button, and an added person comes in after a reload`, async () => {
    const id = `4${userId}`;
    const { context, page } = await stranger(id, { viewport: { width, height } });
    await page.goto(`${base}/`);
    await askButton(page).click();
    await heading(page, 'I asked the admin');
    const admin = await browser.newContext();
    await admin.request.get(`${base}/.auth/login/github?userId=1&post_login_redirect_uri=/`);
    assert.equal((await admin.request.post(`${base}/api/access-requests/github/${id}`, { data: { add: true } })).status(), 204);
    await page.reload();
    await page.locator('#add').waitFor();
    assert.equal((await admin.request.patch(`${base}/api/users/github/${id}`, { data: { status: 'blocked' } })).ok(), true);
    await page.reload();
    await heading(page, 'You are not on the list yet');
    await sleep(500); // the answer about the request is in
    assert.deepEqual(await buttons(page), ['Sign out']);
    await axe(page);
    await admin.close();
    await context.close();
  });
}

test('the button does not show before the answer about an earlier request', async () => {
  const { context, page } = await stranger('50');
  let answer;
  const held = new Promise((r) => { answer = r; });
  await page.route('**/api/access-request', async (route) => { await held; await route.continue(); });
  await page.goto(`${base}/`);
  await heading(page, 'You are not on the list yet');
  assert.deepEqual(await buttons(page), ['Sign out']);
  answer();
  await askButton(page).waitFor();
  await context.close();
});
