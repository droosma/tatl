// Run: node web/e2e/profile-menu.e2e.mjs. The profile menu with the picture and the access requests, with stubbed API routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, sleep } from './harness.mjs';

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" fill="#3A33A8"/><circle cx="48" cy="38" r="20" fill="#FFD66B"/></svg>';
const NAMES = ['Nia New', 'Bram Baker', 'Cleo Carter', 'Dex Dunn', 'Elin Eriksen', 'Femi Falade', 'Gus Grant', 'Hana Horvat', 'Ivo Ilic', 'Juno Jansen', 'Kofi Kusi', 'Lena Lindqvist'];
const people = (n) => NAMES.slice(0, n).map((name, i) => ({ provider: 'github', id: String(100 + i), login: name.toLowerCase().replace(' ', '-'), name, date: '2026-01-01T00:00:00Z' }));

// The signed-in user is the fake login; `o` sets the role, the open requests and the failures.
async function open(o = {}) {
  const width = o.width ?? 1440;
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: o.scheme ?? 'light', serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?userId=1&post_login_redirect_uri=/manifest.webmanifest`); // no app page before the stubs are in place
  if (o.clock) await page.clock.install();
  const state = { people: o.people ?? people(o.requests ?? 0), reads: 0, listReads: 0, answers: [] };
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/avatars/**', (route) => (o.noPicture ? route.fulfill({ status: 404 }) : route.fulfill({ contentType: 'image/svg+xml', body: PICTURE })));
  await page.route('**/api/me', (route) => { state.reads++; return route.fulfill({ json: { provider: 'github', userId: '1', role: o.role ?? 'Admin' } }); });
  await page.route('**/api/access-requests', (route) => {
    state.listReads++;
    return o.listFails ? route.fulfill({ status: 500 }) : route.fulfill({ json: state.people });
  });
  await page.route('**/api/access-requests/*/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    state.answers.push([id, route.request().postDataJSON()]);
    const status = o.answerStatus?.(state.answers.length) ?? 204;
    if (status === 204) state.people = state.people.filter((p) => p.id !== id);
    return route.fulfill(status === 409 ? { status, json: { reason: o.answerReason } } : { status });
  });
  await page.goto(`${base}${o.path ?? '/'}`);
  await page.locator('details.profile .who strong').filter({ hasText: /./ }).waitFor({ state: 'attached' });
  return { context, page, state };
}

const summary = (page) => page.locator('details.profile > summary');
const badge = (page) => page.locator('details.profile .badge');
const rows = (page) => page.locator('.requests li');
const row = (page, name) => rows(page).filter({ hasText: name });
const axe = async (page) => assert.deepEqual((await new AxeBuilder({ page }).include('header.top').analyze()).violations.map((v) => v.id), []);
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });
const loaded = (img) => img.evaluate((i) => i.decode().then(() => i.naturalWidth > 0));
const inView = async (page) => {
  const box = await page.locator('details.profile .menu').boundingBox();
  const { width, height } = page.viewportSize();
  assert.ok(box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height, `menu ${JSON.stringify(box)} in ${width}x${height}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= width, 'no sideways scroll');
};

for (const width of [1440, 390]) {
  test(`${width} px: an admin without requests sees the picture, Admin and Users`, async () => {
    const { context, page } = await open({ width });
    await page.locator('.who .role').waitFor({ state: 'attached' });
    assert.equal(await loaded(summary(page).locator('img')), true);
    assert.equal(await summary(page).locator('img').evaluate((i) => i.parentElement.getBoundingClientRect().width), 44);
    await summary(page).click();
    await page.locator('.who .role').getByText('Admin').waitFor();
    assert.equal(await page.locator('.who .avatar').evaluate((e) => e.getBoundingClientRect().width), 36);
    const [name, role] = await Promise.all(['.who strong', '.who .role'].map((s) => page.locator(s).boundingBox()));
    assert.ok(Math.abs(name.y + name.height / 2 - (role.y + role.height / 2)) < 4, 'name and role on one line');
    const menu = await page.locator('details.profile .menu').boundingBox();
    const button = await summary(page).boundingBox();
    assert.deepEqual([menu.x + menu.width, menu.width].map(Math.round), width === 390 ? [width - 16, width - 32] : [Math.round(button.x + button.width), 320]);
    await page.getByRole('link', { name: 'Users' }).waitFor();
    assert.equal(await page.locator('.requests').isVisible(), false);
    assert.equal(await badge(page).isVisible(), false);
    assert.equal(await summary(page).textContent(), 'Profile');
    await inView(page);
    await context.close();
  });

  test(`${width} px: an admin adds one person and does not add the other`, async () => {
    const { context, page, state } = await open({ width, requests: 2 });
    await badge(page).getByText('2').waitFor();
    assert.equal(await summary(page).locator('.vh').textContent(), 'Profile, 2 people ask for access');
    assert.deepEqual(await badge(page).evaluate((e) => [getComputedStyle(e).backgroundColor, getComputedStyle(e).color, e.getBoundingClientRect().height]),
      ['rgb(245, 147, 0)', 'rgb(43, 22, 0)', 22]);
    await summary(page).click();
    await page.getByRole('heading', { name: 'Asks for access' }).waitFor();
    assert.equal(await row(page, 'Nia New').locator('img').evaluate((i) => i.parentElement.getBoundingClientRect().width), 36);
    assert.match(await row(page, 'Nia New').innerText(), /nia-new/);

    await page.getByRole('button', { name: 'Add Nia New', exact: true }).click();
    await rows(page).getByText('Nia New can use Tatl now.').waitFor();
    await badge(page).getByText('1').waitFor();
    assert.equal(await page.locator('details.profile').evaluate((e) => e.open), true);
    await page.getByRole('button', { name: 'Do not add Bram Baker' }).click();
    await rows(page).getByText('Bram Baker is not added.').waitFor();
    assert.deepEqual(state.answers, [['100', { add: true }], ['101', { add: false }]]);
    assert.equal(await badge(page).isVisible(), false);
    assert.equal(await page.locator('.requests h2').isVisible(), false);
    assert.equal(await summary(page).textContent(), 'Profile');

    await page.keyboard.press('Escape'); // the lines go with the menu
    await summary(page).click();
    assert.equal(await page.locator('.requests').isVisible(), false);
    await context.close();
  });

  test(`${width} px: 12 requests show 9+ and the menu scrolls inside itself`, async () => {
    const { context, page } = await open({ width, requests: 12 });
    await badge(page).getByText('9+').waitFor();
    assert.equal(await summary(page).locator('.vh').textContent(), 'Profile, 12 people ask for access');
    await summary(page).click();
    assert.equal(await rows(page).count(), 12);
    await inView(page);
    assert.equal(await page.locator('.menu').evaluate((m) => m.scrollHeight > m.clientHeight), true);
    await page.getByRole('button', { name: 'Sign out' }).scrollIntoViewIfNeeded();
    await inView(page);
    await context.close();
  });

  test(`${width} px: a user sees no requests and no Users item`, async () => {
    const { context, page, state } = await open({ width, role: 'User', requests: 2 });
    await summary(page).click();
    await page.getByRole('link', { name: 'Settings' }).waitFor();
    await sleep(300);
    assert.equal(state.listReads, 0);
    assert.equal(await page.locator('.requests').isVisible(), false);
    assert.equal(await page.locator('.users-link').isVisible(), false);
    assert.equal(await page.locator('.who .role').textContent(), 'User');
    assert.equal(await badge(page).isVisible(), false);
    await context.close();
  });

  for (const scheme of ['light', 'dark']) {
    test(`${width} px ${scheme}: axe on the button with the badge and on the open menu`, async () => {
      const { context, page } = await open({ width, scheme, requests: 2 });
      await badge(page).getByText('2').waitFor();
      await loaded(summary(page).locator('img'));
      await shot(page, `profile-closed-${width}-${scheme}`);
      await axe(page);
      await summary(page).click();
      for (const img of await page.locator('.menu img').all()) await loaded(img);
      await shot(page, `profile-open-${width}-${scheme}`);
      await axe(page);
      await context.close();
    });
  }
}

test('a login that says no more than the name is in the row once', async () => {
  const [noName, sameName] = people(2);
  const { context, page } = await open({ people: [{ ...noName, name: null }, { ...sameName, login: 'BramBaker', name: 'brambaker' }] });
  await badge(page).getByText('2').waitFor();
  await summary(page).click();
  for (const login of ['nia-new', 'brambaker']) {
    assert.equal((await row(page, login).innerText()).match(new RegExp(login, 'gi')).length, 1, login);
  }
  await context.close();
});

test('a picture that fails shows the icon in the button and the menu', async () => {
  const { context, page } = await open({ noPicture: true, requests: 1 });
  await summary(page).locator('.g-profile').waitFor();
  await summary(page).click();
  await page.locator('.who .g-profile').waitFor();
  await rows(page).locator('.g-profile').waitFor();
  assert.equal(await page.locator('details.profile img').count(), 0);
  await context.close();
});

test('the other pages have the badge and the requests too', async () => {
  for (const path of ['/settings.html', '/add.html', '/users.html', '/recording.html?id=none']) {
    const { context, page } = await open({ path, requests: 3 });
    await badge(page).getByText('3').waitFor();
    await summary(page).click();
    assert.equal(await rows(page).count(), 3, path);
    await context.close();
  }
});

test('the list is read at most once a minute, on menu open and window focus', async () => {
  const { context, page, state } = await open({ requests: 1, clock: true });
  await badge(page).getByText('1').waitFor();
  await summary(page).click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await sleep(300);
  assert.equal(state.listReads, 1);
  await page.keyboard.press('Escape');
  state.people = people(2);
  await page.clock.fastForward(61_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await badge(page).getByText('2').waitFor();
  assert.equal(state.listReads, 2);
  state.people = people(3);
  await page.clock.fastForward(61_000);
  await summary(page).click();
  await badge(page).getByText('3').waitFor();
  await context.close();
});

test('a failed read shows no badge and no error', async () => {
  const { context, page, state } = await open({ requests: 2, listFails: true });
  await summary(page).click();
  await page.getByRole('link', { name: 'Users' }).waitFor();
  await sleep(300);
  assert.equal(state.listReads, 1);
  assert.equal(await badge(page).isVisible(), false);
  assert.equal(await page.locator('.requests').isVisible(), false);
  assert.equal(await page.locator('.menu [role=alert]').count(), 0);
  await context.close();
});

test('a failed answer says so and can be tried again', async () => {
  const { context, page } = await open({ requests: 1, answerStatus: (n) => (n === 1 ? 500 : 204) });
  await summary(page).click();
  await page.getByRole('button', { name: 'Add Nia New', exact: true }).click();
  await rows(page).getByText('That did not work. Try again.').waitFor();
  await page.getByRole('button', { name: 'Add Nia New', exact: true }).click();
  await rows(page).getByText('Nia New can use Tatl now.').waitFor();
  await context.close();
});

for (const [reason, text] of [
  ['clearing', 'The data of this person is being cleared. Try again in a moment.'],
  ['busy', 'Another change for this person is running. Try again in a moment.'],
]) {
  test(`an answer refused with ${reason} says why, the row stays and the buttons work again`, async () => {
    const { context, page, state } = await open({ requests: 1, answerStatus: () => 409, answerReason: reason });
    await summary(page).click();
    await page.getByRole('button', { name: 'Add Nia New', exact: true }).click();
    await row(page, 'Nia New').getByText(text).waitFor();
    assert.equal(await rows(page).count(), 1);
    assert.equal(await row(page, 'Nia New').locator('button').count(), 2);
    assert.equal(await row(page, 'Nia New').locator('button[aria-disabled]').count(), 0);
    await page.getByRole('button', { name: 'Add Nia New', exact: true }).click();
    await row(page, 'Nia New').getByText(text).waitFor();
    assert.equal(state.answers.length, 2);
    await context.close();
  });
}

test('the keyboard alone opens the menu, answers and closes it', async () => {
  const { context, page, state } = await open({ requests: 2 });
  await badge(page).getByText('2').waitFor();
  await summary(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Add Nia New');
  await page.keyboard.press('Enter');
  await rows(page).getByText('Nia New can use Tatl now.').waitFor();
  await page.keyboard.press('Enter'); // the focus is on the line: this answers nobody
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Do not add Bram Baker');
  await page.keyboard.press('Space');
  await rows(page).getByText('Bram Baker is not added.').waitFor();
  assert.equal(state.answers.length, 2);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('details.profile').evaluate((e) => e.open), false);
  assert.equal(await summary(page).evaluate((e) => e === document.activeElement), true);
  await context.close();
});

test('a press outside closes the menu, and the fairy dims while it is open', async () => {
  const { context, page } = await open({ requests: 1 });
  await summary(page).click();
  await page.waitForFunction(() => document.querySelector('canvas.light-body')?.style.opacity === '0.3');
  await page.mouse.click(5, 500);
  assert.equal(await page.locator('details.profile').evaluate((e) => e.open), false);
  await page.waitForFunction(() => document.querySelector('canvas.light-body').style.opacity === '');
  await context.close();
});

test('four requests fit a phone without a scroll in the menu', async () => {
  const { context, page } = await open({ width: 390, requests: 4 });
  await badge(page).getByText('4').waitFor();
  await summary(page).click();
  assert.equal(await rows(page).count(), 4);
  await inView(page);
  assert.equal(await page.locator('.menu').evaluate((m) => m.scrollHeight > m.clientHeight), false);
  await context.close();
});
