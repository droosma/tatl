// Run: npm run e2e --prefix web. One header on every page: the same places, and on a phone one row with back, title and profile.
// E2E_SHOTS=<dir> saves the header of each page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const DONE = { id: 'h1', fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, state: 'Done', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann', 'Bob'], tags: ['weekly'], locales: 'nl-NL', artifacts: { raw: true, output: true } };
const PAGES = [['home', '/'], ['recording', '/recording.html?id=h1'], ['add', '/add.html?local=none'], ['settings', '/settings.html'], ['users', '/users.html']];

async function open(width, height, colorScheme = 'light') {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/manifest.webmanifest`);
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // the profile icon, not a picture of a real person in the shots
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [DONE] }));
  await page.route('**/api/recordings/h1', (route) => route.fulfill({ json: DONE }));
  return { context, page };
}

async function visit(page, path) {
  await page.goto(base + path);
  await page.locator('header.top .profile > summary').waitFor();
  await page.locator('details.profile .who strong').filter({ hasText: /./ }).waitFor({ state: 'attached' });
}

const box = async (page, selector) => (await page.locator(selector).isVisible() ? page.locator(selector).boundingBox() : null);

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`${width} px: brand, back and profile have the same place on every page`, async () => {
    const { context, page } = await open(width, height);
    const seen = [];
    for (const [name, path] of PAGES) {
      await visit(page, path);
      seen.push({ name, brand: await box(page, '.top .brand'), back: await box(page, '.top .backlink'), profile: await box(page, '.top .profile > summary'), top: await box(page, 'header.top') });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: sideways scroll`);
    }
    const [home, ...rest] = seen;
    for (const s of rest) assert.deepEqual([s.profile.x, s.profile.y], [home.profile.x, home.profile.y], `${s.name}: profile`);
    if (width >= 700) for (const s of rest) assert.deepEqual([s.brand.x, s.brand.y], [home.brand.x, home.brand.y], `${s.name}: brand`);
    else {
      assert.ok(home.brand.x <= 16, `home brand at ${home.brand.x}`);
      for (const s of rest) {
        assert.equal(s.brand, null, `${s.name}: no brand on a phone`);
        assert.equal(s.back.x, rest[0].back.x, `${s.name}: back`);
        assert.equal(s.top.height, 56, `${s.name}: one row`);
        assert.equal(s.back.y + s.back.height / 2, s.profile.y + s.profile.height / 2, `${s.name}: back and profile share the row`);
      }
    }
    await context.close();
  });
}

test('at 390 px the title comes into the header after a scroll and goes away at the top', async () => {
  const { context, page } = await open(390, 500);
  for (const [name, path] of PAGES.slice(1)) {
    await visit(page, path);
    const title = page.locator('.top .top-title');
    await page.locator('h1').filter({ hasText: /./ }).waitFor();
    assert.equal(await title.getAttribute('aria-hidden'), 'true');
    assert.equal(await title.getAttribute('data-shown'), null, `${name}: at the top`);
    await page.evaluate(() => { document.body.style.minHeight = '2000px'; scrollTo(0, 600); }); // short pages scroll too
    await page.locator('.top .top-title[data-shown]').waitFor();
    // One read of both, until they agree: the recording page writes its title late.
    await page.waitForFunction((late) => {
      const heading = document.querySelector('h1').textContent;
      return heading !== '' && (!late || heading === late) && document.querySelector('.top .top-title').textContent === heading;
    }, name === 'recording' ? DONE.title : null);
    assert.equal((await page.locator('header.top').boundingBox()).y, 0, `${name}: the header stays`);
    await page.evaluate(() => scrollTo(0, 0));
    await page.locator('.top .top-title:not([data-shown])').waitFor();
  }
  await context.close();
});

const twoFrames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

async function settingsAtPhoneBeforeTheFairy() {
  const { context, page } = await open(390, 500);
  await visit(page, '/settings.html');
  await page.locator('#settings h1').waitFor();
  await page.evaluate(() => { document.body.style.minHeight = '2000px'; });
  await page.evaluate(() => { document.styleSheets[0].insertRule('.title-perch { position: absolute !important; }', document.styleSheets[0].cssRules.length); });
  await twoFrames(page);
  return { context, page };
}

const heading = (page, text) => page.evaluate((words) => { document.querySelector('#settings h1').textContent = words; }, text);

test('at 390 px a title that is written after the scroll shows in the header', async () => {
  const { context, page } = await settingsAtPhoneBeforeTheFairy();
  await heading(page, '');
  await twoFrames(page);
  await page.evaluate(() => scrollTo(0, 600));
  await twoFrames(page);
  assert.equal(await page.locator('.top .top-title').getAttribute('data-shown'), null, 'no title to show');
  await heading(page, 'Written late');
  await page.locator('.top .top-title[data-shown]').filter({ hasText: 'Written late' }).waitFor({ timeout: 5000 });
  await context.close();
});

test('at 390 px a title that is emptied and written again out of sight leaves and comes back', async () => {
  const { context, page } = await settingsAtPhoneBeforeTheFairy();
  await page.evaluate(() => scrollTo(0, 600));
  await page.locator('.top .top-title[data-shown]').waitFor({ timeout: 5000 });
  await heading(page, '');
  await page.locator('.top .top-title:not([data-shown])').waitFor({ state: 'attached', timeout: 5000 });
  await heading(page, 'Written again');
  await page.locator('.top .top-title[data-shown]').filter({ hasText: 'Written again' }).waitFor({ timeout: 5000 });
  await context.close();
});

test('at 390 px a page that shows and scrolls in one frame names itself in the header', async () => {
  const { context, page } = await settingsAtPhoneBeforeTheFairy();
  await page.evaluate(() => { document.querySelector('#settings').hidden = true; });
  await twoFrames(page);
  await page.evaluate(() => { document.querySelector('#settings').hidden = false; scrollTo(0, 600); });
  await page.locator('.top .top-title[data-shown]').waitFor({ timeout: 5000 });
  await context.close();
});

test('the back link keeps its name and works with the keyboard on a phone', async () => {
  const { context, page } = await open(390, 844);
  for (const [name, path] of PAGES.slice(1)) {
    await visit(page, path);
    // Users is a section of Settings: on a phone its Back goes to the list of sections.
    const [label, target] = name === 'users' ? ['Settings', '/settings.html'] : ['Recordings', '/'];
    const back = page.getByRole('link', { name: label, exact: true }).and(page.locator('a.backlink'));
    await back.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(`${base}${target}`);
  }
  await context.close();
});

test('proof shots', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    for (const scheme of ['light', 'dark']) {
      const { context, page } = await open(width, height, scheme);
      for (const [name, path] of PAGES) {
        await visit(page, path);
        await new Promise((r) => setTimeout(r, 500));
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/header-${name}-${width}-${scheme}.png`, clip: { x: 0, y: 0, width, height: 200 } });
      }
      await context.close();
    }
  }
});
