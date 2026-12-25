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
  const before = page.viewportSize();
  if (!process.env.E2E_SHOTS) return;
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const colorScheme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await sleep(300); // the stars and her seat follow the new size
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${width}-${colorScheme}.png` });
    }
  }
  await page.setViewportSize(before);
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
  assert.deepEqual(await visible(page, 'body > .backdrop'), []);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(10, 9, 24)');
  // The night with its horizon: the foot of the sky is the dark of the hills, not paper.
  await page.waitForFunction(() => document.querySelector('#gate > .backdrop')?.dataset.draws);
  const foot = await page.$eval('#gate > .backdrop', (c) => [...c.getContext('2d').getImageData(2, c.height - 2, 1, 1).data]);
  assert.ok(foot[0] < 60 && foot[1] < 60 && foot[2] < 90, `foot of the sky is ${foot}`);
  await context.close();
});

for (const height of [844, 600]) {
  test(`the sign-in view at 390 x ${height} fits without a scroll, with the button at the bottom`, async () => {
    const { context, page } = await open({ viewport: { width: 390, height } });
    await page.goto(`${base}/`);
    const link = page.getByRole('link', { name: 'Sign in with GitHub' });
    await link.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const size = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight]);
    assert.ok(size[0] <= 390 && size[1] <= height, `page is ${size}`);
    const box = await link.boundingBox();
    assert.ok(height - (box.y + box.height) <= 32, `the button ends at ${box.y + box.height}`);
    await axe(page);
    await context.close();
  });
}

const show = (page) => page.locator('#gate').getAttribute('data-show');
const lit = (page) => page.locator('#signin .w').evaluateAll((words) => [words.filter((w) => w.classList.contains('lit')).length, words.length]);

test('the button works in the first 100 ms of the show', async () => {
  const { context, page } = await open();
  await page.route('**/.auth/login/github**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>GitHub</h1>' }));
  await page.goto(`${base}/`);
  await page.locator('#gate[data-show]').waitFor();
  const [state, onTop] = await page.evaluate(() => {
    const button = document.querySelector('#signin .gate-button'), r = button.getBoundingClientRect();
    return [document.getElementById('gate').dataset.show, button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))];
  });
  assert.deepEqual([state, onTop], ['run', true]);
  // A press at the place of the button, without a wait for anything to stand still.
  const box = await page.locator('#signin .gate-button').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByRole('heading', { name: 'GitHub' }).waitFor({ timeout: 2000 });
  await context.close();
});

test('the show runs once, lights all words, and does not run again after a return from GitHub', async () => {
  const { context, page } = await open();
  await page.goto(`${base}/`);
  await page.locator('#gate[data-show="run"]').waitFor();
  const [first, all] = await lit(page);
  assert.ok(first < all, 'the words get their light during the show');
  const started = Date.now();
  await page.locator('#gate[data-show="done"]').waitFor({ timeout: 10000 });
  assert.ok(Date.now() - started < 6500, `the show took ${Date.now() - started} ms`);
  assert.deepEqual(await lit(page), [all, all]);
  assert.equal(await page.locator('#signin .ticked').count(), 2);
  await axe(page);
  await sleep(1500); // she lands
  await shots(page, 'signin-end');
  await page.goto(`${base}/`); // back from GitHub without a session
  await page.locator('#gate[data-show]').waitFor();
  assert.equal(await show(page), 'done');
  assert.deepEqual(await lit(page), [all, all]);
  await context.close();
});

test('a touch of the button ends the show', async () => {
  const { context, page } = await open();
  await page.goto(`${base}/`);
  await page.locator('#gate[data-show="run"]').waitFor();
  await page.getByRole('link', { name: 'Sign in with GitHub' }).focus();
  assert.equal(await show(page), 'done');
  await context.close();
});

// Has she stopped, and where? The lowest and the outer drawn pixels of her body, in window pixels.
const herBox = (page) => page.$eval('canvas.gate-fairy', (c) => {
  const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height), k = c.width / c.clientWidth, at = c.getBoundingClientRect();
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 128) continue;
    const x = ((i - 3) / 4) % c.width, y = Math.floor((i - 3) / 4 / c.width);
    l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
  }
  return { x: at.x + (l + r) / 2 / k, y: at.y + (t + b) / 2 / k };
});

test('reduced motion: everything is lit at once and she sits at the button', async () => {
  const { context, page } = await open({ reducedMotion: 'reduce' });
  await page.goto(`${base}/`);
  await page.locator('#gate[data-show]').waitFor();
  assert.equal(await show(page), 'done');
  const [some, all] = await lit(page);
  assert.equal(some, all);
  await page.locator('canvas.gate-fairy').waitFor({ state: 'attached' });
  const her = await herBox(page), button = await page.locator('#signin .gate-button').boundingBox();
  assert.ok(her.x > button.x && her.x < button.x + button.width && her.y < button.y && button.y - her.y < 100, `she is at ${JSON.stringify(her)}`);
  await sleep(500);
  assert.deepEqual(await herBox(page), her);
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
    await heading(page, 'I asked');
    await page.getByText('You can come in as soon as you are added.').waitFor();
    assert.deepEqual(await buttons(page), ['Try again', 'Sign out']);
    assert.equal(posts.length, 1);
    await axe(page);
    await shots(page, `ask-after-${userId}`);
    await page.reload(); // asked before
    await heading(page, 'I asked');
    assert.deepEqual(await buttons(page), ['Try again', 'Sign out']);
    const answer = page.locator('#notYet');
    assert.notEqual(await answer.evaluate((p) => getComputedStyle(p).display), 'none'); // a live region before its text
    const retry = page.getByRole('button', { name: 'Try again' });
    await page.locator('canvas.gate-fairy').waitFor({ state: 'attached' });
    await sleep(500);
    const above = async () => (await retry.boundingBox()).y - (await herBox(page)).y;
    const [before, top] = [await above(), (await retry.boundingBox()).y];
    await retry.click();
    await page.getByText('Not yet. Nobody has answered.').waitFor();
    await sleep(300);
    if (width > 699) assert.ok((await retry.boundingBox()).y - top > 5, 'the answer moves the button down');
    assert.ok(Math.abs((await above()) - before) < 4, `she was ${before} px above the button, now ${await above()}`);
    await axe(page);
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
    await heading(page, 'I asked');
    assert.equal(await page.getByRole('alert').count(), 0);
    await context.close();
  });

  test(`at ${width} px: a blocked person sees no button, and an added person comes in after a reload`, async () => {
    const id = `4${userId}`;
    const { context, page } = await stranger(id, { viewport: { width, height } });
    await page.goto(`${base}/`);
    await askButton(page).click();
    await heading(page, 'I asked');
    const admin = await browser.newContext();
    await admin.request.get(`${base}/.auth/login/github?userId=1&post_login_redirect_uri=/`);
    assert.equal((await admin.request.post(`${base}/api/access-requests/github/${id}`, { data: { add: true } })).status(), 204);
    await page.getByRole('button', { name: 'Try again' }).click(); // added: Try again lets the person in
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

test('Try again during the flight with the note removes the note, and the title keeps its size', async () => {
  const { context, page } = await stranger('51', { viewport: { width: 900, height: 800 } });
  await page.goto(`${base}/`);
  await page.locator('canvas.gate-fairy').waitFor({ state: 'attached' });
  await askButton(page).click();
  await page.locator('.gate-note').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#noAccessTitle').evaluate((e) => getComputedStyle(e).fontSize), '42px');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('Not yet. Nobody has answered.').waitFor();
  assert.equal(await page.locator('.gate-note').count(), 0);
  await context.close();
});

for (const [width, height] of [[390, 844], [320, 700]]) {
  test(`the sign-in title has the size of the prototype and breaks between words at ${width} px`, async () => {
    const { context, page } = await open({ viewport: { width, height } });
    await page.goto(`${base}/`);
    await page.getByRole('link', { name: 'Sign in with GitHub' }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const title = await page.locator('#signin h1').evaluate((h) => {
      const text = h.firstChild, range = document.createRange(), broken = [];
      for (const word of text.data.matchAll(/\S+/g)) {
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        if (range.getClientRects().length > 1 || range.getBoundingClientRect().right > innerWidth) broken.push(word[0]);
      }
      const style = getComputedStyle(h);
      return { size: style.fontSize, line: style.lineHeight, serif: /serif|Palatino/.test(style.fontFamily), broken, wide: document.documentElement.scrollWidth > innerWidth };
    });
    assert.deepEqual(title, { size: '46px', line: '49px', serif: true, broken: [], wide: false });
    await context.close();
  });
}
