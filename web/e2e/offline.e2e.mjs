// Run: npm run e2e --prefix web. The shell is precached, so the home page renders offline after one visit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until } from './harness.mjs';

test('the home page renders offline after one visit', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  const cdp = await context.newCDPSession(page);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  console.log('installabilityErrors:', JSON.stringify(installabilityErrors));
  assert.deepEqual(installabilityErrors, []);
  const { url, errors } = await cdp.send('Page.getAppManifest');
  console.log('manifest:', url, 'errors:', JSON.stringify(errors));
  const title = await page.title();
  await context.setOffline(true);
  await page.reload();
  assert.equal(await page.title(), title);
  assert.ok(await page.locator('h1').first().isVisible());
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/offline-home.png` });
  await context.close();
});

// E2E_SHOTS=<dir> saves the screenshots used as PR proof.
test('a file saved offline reaches the server through the service worker, with no page uploading', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js', { type: 'module' }).then(() => navigator.serviceWorker.ready));
  await page.reload();
  await context.setOffline(true);
  await page.evaluate(() => {
    const form = Object.assign(document.createElement('form'), { method: 'POST', action: '/share', enctype: 'multipart/form-data' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'audio' });
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(300000)], 'Train 2026-12-03 08-15.m4a', { type: 'audio/mp4' }));
    input.files = transfer.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  });
  await page.waitForURL(/\/add\.html\?local=/);
  await page.waitForFunction(() => !!document.querySelector('.row-title')?.value); // the default title is in
  await page.fill('.row-title', 'Saved on the train');
  await page.click('button.start');
  await page.waitForURL(/\/recording\.html\?local=/);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/offline-1-saved-offline.png` });
  await page.close(); // no page is left to upload
  await context.setOffline(false);

  const next = await context.newPage();
  await next.goto(`${base}/settings.html`);
  await next.evaluate(() => navigator.serviceWorker.ready.then((r) => r.active.postMessage({ type: 'sync' })));
  let list = [];
  for (let i = 0; i < 60 && !list.some((r) => r.title === 'Saved on the train'); i++) {
    await sleep(500);
    list = await next.evaluate(() => fetch('/api/recordings').then((r) => r.json()));
  }
  assert.ok(list.some((r) => r.title === 'Saved on the train'), 'the worker uploaded the recording: ' + JSON.stringify(list));
  await next.goto(`${base}/`);
  await next.getByText('Saved on the train').first().waitFor();
  if (process.env.E2E_SHOTS) await next.screenshot({ path: `${process.env.E2E_SHOTS}/offline-2-home-after-reconnect.png` });
  await context.close();
});

const NO_CONNECTION = 'No connection, I try again.';
const NOT_LOADED = 'The recordings did not load, and I try again.';
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const RECORDS = ['Plan the sprint', 'Call with Vertimart'].map((title, i) => (
  { id: `r${i}`, title, state: 'Done', recordedAt: '2026-12-01T09:00:00Z', uploadedAt: '2026-12-01T10:00:00Z', tags: [], attendees: [], parts: 0 }));

// One visit of a signed-in person, so that the shell is there without a connection. The list answer is RECORDS.
async function visited(size = PHONE, options = {}) {
  const context = await browser.newContext({ viewport: size, ...options });
  await context.route('**/api/recordings', (route) => route.fulfill({ json: RECORDS }));
  const page = await context.newPage();
  // Counts each change that makes a screen reader read the alert again: it shows, or its words change.
  await page.addInitScript(() => {
    window.__said = 0;
    addEventListener('DOMContentLoaded', () => {
      const box = document.getElementById('loadError');
      if (!box) return;
      new MutationObserver((changes) => {
        if (!box.hidden && changes.some((c) => c.target === box || c.target.closest?.('h2'))) window.__said++;
      }).observe(box, { subtree: true, childList: true, attributeFilter: ['hidden'] });
    });
  });
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  return { context, page };
}
const rows = (page) => page.locator('#recordings li').count();
const message = (page, text = NO_CONNECTION) => page.locator('#loadError h2', { hasText: text });
const tryNow = (page) => page.getByRole('button', { name: 'Try now' });
const focused = (page) => page.evaluate(() => document.activeElement.id);
// Holds each session check until the test answers it.
async function holdChecks(page) {
  const checks = [];
  await page.route('**/.auth/me', (route) => { checks.push(route); });
  return checks;
}

for (const size of [PHONE, DESKTOP]) {
  test(`${size.width}: without a connection the home page says so, and the list comes when it returns`, async () => {
    const { context, page } = await visited(size);
    await context.setOffline(true);
    await page.reload();
    await message(page).waitFor({ timeout: 2000 });
    await tryNow(page).waitFor();
    assert.equal(await rows(page), 0);
    assert.equal(await page.locator('#add').isVisible(), false);
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/no-connection-${size.width}-${scheme}.png` });
    }
    // Try now without a connection keeps the message and the focus.
    await tryNow(page).focus();
    await page.keyboard.press('Enter');
    await sleep(500);
    assert.equal(await message(page).isVisible(), true);
    assert.equal(await focused(page), 'tryNow');
    assert.equal(await page.evaluate(() => window.__said), 1);
    await page.evaluate(() => { window.__samePage = true; });
    await context.setOffline(false);
    await page.locator('#recordings li').first().waitFor({ timeout: 5000 }); // no press
    assert.equal(await rows(page), RECORDS.length);
    assert.equal(await page.evaluate(() => window.__samePage), true);
    assert.equal(await page.locator('#loadError').isVisible(), false);
    assert.equal(await page.locator('#add').isVisible(), true);
    await context.close();
  });
}

test('without a connection and signed out, the sign-in page shows when the connection returns', async () => {
  const { context, page } = await visited();
  await context.clearCookies();
  await context.setOffline(true);
  await page.reload();
  await message(page).waitFor({ timeout: 2000 });
  assert.equal(await rows(page), 0);
  await context.setOffline(false);
  await page.locator('#signin').waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#loadError').isVisible(), false);
  assert.equal(await rows(page), 0);
  await context.close();
});

test('a connection that drops during the check keeps the message, and one check runs at a time', async () => {
  const { context, page } = await visited();
  const checks = await holdChecks(page);
  await context.setOffline(true);
  await page.reload();
  await until(() => assert.equal(checks.length, 1));
  await checks[0].abort();
  await message(page).waitFor();
  await context.setOffline(false); // the event online starts a check
  await until(() => assert.equal(checks.length, 2));
  await tryNow(page).click();
  await tryNow(page).click();
  await sleep(300);
  assert.equal(checks.length, 2);
  await checks[1].abort(); // dropped again: the press during the check makes one more
  await until(() => assert.equal(checks.length, 3));
  assert.equal(await message(page).isVisible(), true);
  assert.equal(await rows(page), 0);
  await checks[2].continue();
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await rows(page), RECORDS.length);
  assert.equal(checks.length, 3);
  await context.close();
});

test('a connection that drops after the check, before the list, keeps the message until the list comes', async () => {
  const { context, page } = await visited();
  await context.setOffline(true);
  await page.reload();
  await message(page).waitFor();
  let down = true;
  await page.route('**/api/recordings', (route) => (down ? route.abort() : route.fulfill({ json: RECORDS })));
  await context.setOffline(false);
  await page.locator('#add').waitFor(); // the session is known
  assert.equal(await message(page).isVisible(), true);
  down = false;
  await tryNow(page).click();
  await page.locator('#recordings li').first().waitFor({ timeout: 5000 });
  await context.close();
});

test('a session check with a server error says that the list did not load, and tries again by itself', async () => {
  const { context, page } = await visited();
  let answer = { status: 500 };
  await page.route('**/.auth/me', (route) => (answer ? route.fulfill(answer) : route.continue()));
  await page.reload();
  await message(page, NOT_LOADED).waitFor();
  assert.equal(await rows(page), 0);
  answer = { contentType: 'application/json', body: '{"provider":' }; // an answer that breaks off
  await tryNow(page).click();
  await sleep(300);
  assert.equal(await message(page, NOT_LOADED).isVisible(), true);
  answer = null;
  await page.locator('#recordings li').first().waitFor({ timeout: 20000 }); // no press, no event
  await context.close();
});

test('a session check without an answer ends, says that there is no connection, and can run again', async () => {
  const { context, page } = await visited();
  const checks = await holdChecks(page);
  await page.reload();
  await message(page).waitFor({ timeout: 25000 });
  await tryNow(page).click();
  await until(() => assert.equal(checks.length, 2));
  await checks[1].continue();
  await page.locator('#recordings li').first().waitFor();
  await context.close();
});

test('an answer that says no access, after a start without a connection, shows its own view', async () => {
  const { context, page } = await visited();
  await context.setOffline(true);
  await page.reload();
  await message(page).waitFor();
  await page.route('**/.auth/me', (route) => route.fulfill({ status: 403 }));
  await page.route('**/api/access-request', (route) => route.fulfill({ json: { state: 'none' } }));
  await tryNow(page).click(); // a routed answer: it comes while the browser is still offline
  await page.locator('#noAccess').waitFor();
  assert.equal(await rows(page), 0);
  assert.equal(await page.locator('#loadError').isVisible(), false);
  await context.close();
});
