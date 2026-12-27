// Run: node web/e2e/onedrive.e2e.mjs. Settings: the OneDrive card of Connections, against a fake of its API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { until } from './harness.mjs';
import { open, link, shot, PHONE } from './settings-open.mjs';

const NONE = { available: true, connected: false, account: null, date: null, trouble: null };
const MINE = { available: true, connected: true, account: 'Mara Lind', date: '2026-12-02T10:00:00Z', trouble: null, folder: '', place: 'Apps/Tatl' };
const BROKEN = { ...MINE, trouble: 'signed-out' };
const WIDE = { width: 1440, height: 900 };

// Opens Connections with a fake OneDrive API. `server.poll` is what Microsoft says at the next question about the open code.
async function onedrive({ status = NONE, viewport = WIDE, scheme } = {}) {
  const { context, page } = await open({ hash: '#connections', viewport, scheme });
  const server = { status, poll: 'waiting', attempt: false, calls: [] };
  const code = () => ({ state: 'waiting', code: 'HX7K9QPL', address: 'https://www.microsoft.com/link', expiresAt: server.expiresAt, pause: 1, trouble: null });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await context.route('https://www.microsoft.com/**', (route) => route.fulfill({ body: '<title>Microsoft</title>', contentType: 'text/html' }));
  await page.route('**/api/settings/onedrive', (route) => {
    if (route.request().method() === 'DELETE') { server.calls.push('disconnect'); server.status = NONE; return route.fulfill({ status: 204 }); }
    return route.fulfill({ json: server.status });
  });
  await page.route('**/api/settings/onedrive/connect', (route) => {
    const method = route.request().method();
    if (method === 'DELETE') { server.calls.push('cancel'); server.attempt = false; return route.fulfill({ status: 204 }); }
    if (method === 'POST') {
      server.calls.push('connect');
      server.attempt = true;
      server.expiresAt = new Date(Date.now() + 900_000).toISOString();
      return route.fulfill({ json: code() });
    }
    if (!server.attempt) return route.fulfill({ json: { state: 'too-late' } });
    if (server.poll === 'waiting') return route.fulfill({ json: code() });
    server.attempt = false;
    if (server.poll === 'done') server.status = MINE;
    return route.fulfill({ json: { state: server.poll } });
  });
  await page.route('**/api/settings/onedrive/folder', (route) => {
    const { folder } = route.request().postDataJSON();
    server.calls.push(`folder ${folder}`);
    if (folder.includes(':')) return route.fulfill({ status: 400, json: { reason: 'character' } });
    server.status = { ...server.status, folder, place: folder ? `Apps/Tatl/${folder}` : 'Apps/Tatl' };
    return route.fulfill({ json: { folder, place: server.status.place } });
  });
  await page.reload();
  const card = page.locator('#onedrive');
  await card.waitFor();
  const says = (text) => page.locator('#onedrive-state').getByText(text, { exact: true }).waitFor();
  const button = (name) => card.getByRole('button', { name, exact: true });
  return { context, page, server, card, says, button };
}

const focused = (page) => page.evaluate(() => document.activeElement?.textContent);
async function tabTo(page, text) {
  for (let i = 0; i < 40; i++) {
    if (await focused(page) === text) return;
    await page.keyboard.press('Tab');
  }
  assert.fail(`no Tab reaches ${text}`);
}

test('connect: the code, Microsoft in a new tab, and the card goes on by itself; disconnect asks first', async () => {
  const { context, page, server, card, says, button } = await onedrive();
  await says('Not connected');
  assert.match(await card.innerText(), /I get my own folder, Apps\/Tatl\. I cannot see your other files\./);
  await button('Connect OneDrive').click();
  await says('Waiting for Microsoft');
  assert.equal(await page.textContent('#onedrive-code'), 'HX7K9QPL');
  assert.match(await card.innerText(), /Choose the personal account that has your notes\./);
  assert.match(await card.innerText(), /Microsoft asks if Tatl may use its own folder in your OneDrive\. I use it only to save the notes that you send there, and I cannot see your other files\./);
  assert.match(await page.textContent('#onedrive-left'), /^Time left: 1[45]:\d\d$/);
  const tab = context.waitForEvent('page');
  await card.getByRole('link', { name: 'Open Microsoft' }).click();
  const microsoft = await tab;
  await microsoft.waitForURL('https://www.microsoft.com/link');
  await microsoft.close();
  server.poll = 'done';
  await says('Connected');
  assert.match(await page.textContent('#onedrive-current'), /^Mara LindConnected since [^/]+$/);
  assert.equal(await page.textContent('#onedrive-path'), 'Apps/Tatl');
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
  await button('Disconnect').click();
  assert.match(asked, /notes that I saved stay in your OneDrive/);
  assert.deepEqual(server.calls, ['connect']);
  page.once('dialog', (d) => d.accept());
  await button('Disconnect').click();
  await says('Disconnected. Your notes stay in your OneDrive.');
  assert.deepEqual(server.calls, ['connect', 'disconnect']);
  await context.close();
});

test('keyboard only: connect, copy, cancel and disconnect; a screen reader hears the code and the end', async () => {
  const { context, page, server, says } = await onedrive();
  const spoken = page.locator('#onedrive-spoken');
  assert.equal(await spoken.getAttribute('aria-live'), 'polite');
  assert.equal(await page.locator('#onedrive-state').getAttribute('role'), 'status');
  await says('Not connected');
  await tabTo(page, 'Connect OneDrive');
  await page.keyboard.press('Enter');
  await says('Waiting for Microsoft');
  assert.equal(await spoken.textContent(), 'Your code is H X 7 K 9 Q P L.');
  await until(async () => assert.equal(await focused(page), 'Copy'));
  await page.keyboard.press('Enter');
  await page.locator('#onedrive-copied').getByText('Copied.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'HX7K9QPL');
  await tabTo(page, 'Cancel');
  await page.keyboard.press('Enter');
  await says('Cancelled. OneDrive is not connected.');
  await until(async () => assert.equal(await focused(page), 'Connect OneDrive'));
  await page.keyboard.press('Enter');
  await says('Waiting for Microsoft');
  server.poll = 'done';
  await says('Connected');
  await until(async () => assert.equal(await focused(page), 'Disconnect'));
  page.once('dialog', (d) => d.accept());
  await page.keyboard.press('Enter');
  await says('Disconnected. Your notes stay in your OneDrive.');
  await until(async () => assert.equal(await focused(page), 'Connect OneDrive'));
  assert.deepEqual(server.calls, ['connect', 'cancel', 'connect', 'disconnect']);
  await context.close();
});

test('a reload during the code shows it again; too late says so and gives the button back', async () => {
  const { context, page, server, says, button } = await onedrive();
  await button('Connect OneDrive').click();
  await says('Waiting for Microsoft');
  await page.reload();
  await says('Waiting for Microsoft');
  assert.equal(await page.textContent('#onedrive-code'), 'HX7K9QPL');
  server.poll = 'too-late';
  await says('The code was too old. Press Connect OneDrive for a new one.');
  assert.equal(await button('Connect OneDrive').isVisible(), true);
  assert.equal(await page.locator('#onedrive-code').isVisible(), false);
  assert.deepEqual(server.calls, ['connect']);
  await context.close();
});

test('not connected does not need you; a broken connection does, and Cancel keeps it', async () => {
  const quiet = await onedrive({ viewport: PHONE });
  await quiet.says('Not connected');
  await quiet.context.close();
  const { context, page, server, says, button } = await onedrive();
  await says('Not connected');
  assert.equal(await link(page, 'Connections').getByText('!').count(), 0);
  server.status = BROKEN;
  await page.reload();
  await says('Microsoft wants you to sign in again');
  await link(page, 'Connections').getByText('!').waitFor();
  await button('Connect OneDrive').click();
  await says('Waiting for Microsoft');
  await button('Cancel').click();
  await says('Cancelled. Microsoft still wants you to sign in again.');
  assert.equal(await page.locator('#onedrive').getAttribute('data-state'), 'rejected');
  assert.deepEqual(server.calls, ['connect', 'cancel']);
  await context.close();
});

test('keyboard only: change the folder, cancel and a refused name; the focus goes back to Change', async () => {
  const { context, page, server, card, button } = await onedrive({ status: MINE });
  await button('Change').waitFor();
  assert.match(await card.innerText(), /Notes go to Apps\/Tatl\s+i\s+Change/);
  assert.doesNotMatch(await card.innerText(), /vault/);
  const tip = page.locator('#tip-onedrive');
  await tabTo(page, 'i');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'About the folder of Tatl');
  await page.keyboard.press('Enter');
  await tip.waitFor();
  assert.match(await tip.innerText(), /I cannot see anything outside it\. The folder can move[\s\S]+Leave the folder field empty\.[\s\S]+move the folder Tatl to where you want it[\s\S]+Open this page again\. I show the new place\./);
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'onedrive.com');
  assert.equal(await tip.getByRole('link', { name: 'onedrive.com' }).getAttribute('href'), 'https://onedrive.live.com');
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await focused(page), 'i');
  const field = page.getByLabel('Folder inside the folder of Tatl');
  await tabTo(page, 'Change');
  await page.keyboard.press('Enter');
  await field.waitFor();
  assert.equal(await field.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.type('Draft');
  await tabTo(page, 'Cancel');
  await page.keyboard.press('Enter');
  await field.waitFor({ state: 'hidden' });
  assert.equal(await focused(page), 'Change');
  await page.keyboard.press('Enter');
  assert.equal(await field.inputValue(), '');
  assert.equal(await page.textContent('#onedrive-folder-front'), 'Apps/Tatl /');
  await page.keyboard.type('a:b');
  await page.keyboard.press('Enter');
  await card.getByRole('alert').getByText('A folder name cannot have " * : < > ? | in it.').waitFor();
  assert.equal(await field.getAttribute('aria-invalid'), 'true');
  assert.equal(await field.inputValue(), 'a:b');
  await page.keyboard.press('Control+A');
  await page.keyboard.type('Meetings\\Inbox');
  assert.equal(await field.getAttribute('aria-invalid'), null);
  await page.keyboard.press('Enter');
  await card.getByText('Saved. New notes go there.').waitFor();
  assert.equal(await page.textContent('#onedrive-path'), 'Apps/Tatl/Meetings/Inbox');
  assert.equal(await focused(page), 'Change');
  assert.deepEqual(server.calls, ['folder a:b', 'folder Meetings/Inbox']);
  await context.close();
});

test('a moved folder shows its new place when the section opens again; typed text is not lost without a question', async () => {
  const { context, page, server, button } = await onedrive({ status: MINE });
  await button('Change').click();
  await page.getByLabel('Folder inside the folder of Tatl').fill('Draft');
  let asked = 0;
  page.once('dialog', (d) => { asked++; d.accept(); });
  await link(page, 'Tags').click();
  assert.equal(asked, 1);
  server.status = { ...MINE, place: 'SecondBrain/Inbox/Tatl' };
  await link(page, 'Connections').click();
  await page.locator('#onedrive-path').getByText('SecondBrain/Inbox/Tatl', { exact: true }).waitFor();
  assert.equal(await page.locator('#onedrive-folder').isVisible(), false);
  assert.deepEqual(server.calls, []);
  await context.close();
});

test('320 px: a long place wraps, also with the field open', async () => {
  const place = `Documents/SecondBrain/${'AVeryLongFolderNameWithoutASpace'.repeat(3)}/Tatl`;
  const { context, page, button } = await onedrive({ status: { ...MINE, place }, viewport: { width: 320, height: 700 } });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth
    && [...document.querySelectorAll('#onedrive *')].every((el) => el.getBoundingClientRect().right <= innerWidth));
  await button('Change').waitFor();
  assert.ok(await fits());
  await button('About the folder of Tatl').click();
  await page.locator('#tip-onedrive').waitFor();
  assert.ok(await fits());
  await page.keyboard.press('Escape');
  await button('Change').click();
  assert.equal(await page.textContent('#onedrive-folder-front'), `${place} /`);
  assert.ok(await fits());
  await context.close();
});

test('without a client id the card is not there', async () => {
  const { context, page } = await open({ hash: '#connections' });
  await page.locator('#onedrive').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#onedrive').isVisible(), false);
  await context.close();
});

for (const viewport of [PHONE, WIDE]) {
  for (const scheme of ['light', 'dark']) {
    test(`${viewport.width} px, ${scheme}: each state passes axe and does not scroll sideways`, async () => {
      const { context, page, server, card, says, button } = await onedrive({ viewport, scheme });
      const check = async (state) => {
        const found = await new AxeBuilder({ page }).include('#onedrive').analyze();
        assert.deepEqual(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), [], state);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state}: no horizontal scroll`);
        await page.locator('#onedrive').scrollIntoViewIfNeeded();
        await shot(page, `onedrive-${state}-${viewport.width}-${scheme}`, false);
      };
      await says('Not connected');
      await check('not-connected');
      await button('Connect OneDrive').click();
      await says('Waiting for Microsoft');
      await check('connecting');
      server.poll = 'done';
      await says('Connected');
      await check('connected');
      await button('About the folder of Tatl').click();
      await page.locator('#tip-onedrive').waitFor();
      const box = await page.locator('#tip-onedrive').boundingBox();
      assert.ok(box.width >= 260 && box.x >= 0 && box.y >= 0 && box.y + box.height <= viewport.height, `the info text is readable: ${JSON.stringify(box)}`);
      await check('info');
      await page.keyboard.press('Escape');
      await button('Change').click();
      await check('folder');
      await page.getByLabel('Folder inside the folder of Tatl').fill('a:b');
      await button('Save').click();
      await card.getByRole('alert').getByText(/cannot have/).waitFor();
      await check('folder-refused');
      server.status = BROKEN;
      await page.reload();
      await says('Microsoft wants you to sign in again');
      await check('trouble');
      await context.close();
    });
  }
}
