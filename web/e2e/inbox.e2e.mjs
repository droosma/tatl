// Run: node web/e2e/inbox.e2e.mjs. Save to OneDrive on a finished recording: every state, the keyboard and the phone bar.
// The recording and OneDrive are answers of this file. SHOTS=<folder> also writes the screens of a save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, faults, holds, until } from './harness.mjs';

const AT = () => new Date().toISOString();
const REC = {
  id: 'r1', state: 'Done', title: 'Weekly sync', recordedAt: '2026-12-17T09:00:00Z', uploadedAt: '2026-12-17T09:00:00Z', attendees: ['Mara', 'Bram'], tags: ['planning'],
  locales: 'en-US', fileName: 'a.m4a', contentType: 'audio/mp4', sizeBytes: 10, typeId: 't1', outputHtml: 'none',
  artifacts: { raw: true, corrected: true, output: true }, outputVersion: 'v1', inbox: null,
};
const CONNECTED = { available: true, connected: true, account: 'mara@example.com', trouble: null };
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/**
 * A finished recording with a fake OneDrive. `answer()` gives the next answer to a save; a save waits while `hold` is set.
 */
async function open({ viewport = DESKTOP, status = CONNECTED, over = {}, path = '/recording.html?id=r1', colorScheme = 'light' } = {}) {
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const rec = { ...REC, ...over };
  const drive = { saves: 0, patches: [], hold: null, answer: null, status };
  let text = 'The team is on track.';
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [rec] }));
  await page.route('**/api/recordings/r1', (route) => {
    if (route.request().method() === 'PATCH') drive.patches.push(route.request().postDataJSON());
    return route.fulfill({ json: rec });
  });
  await page.route('**/api/recordings/r1/output-view', (route) => route.fulfill({ body: `<p>${text}</p>`, contentType: 'text/html' }));
  await page.route('**/api/recordings/r1/artifacts/**', (route) => route.fulfill({ body: text, contentType: 'text/markdown' }));
  await page.route('**/api/recordings/r1/output', (route) => {
    text = route.request().postDataJSON().text;
    Object.assign(rec, { outputEdited: true, outputVersion: 'v2', inbox: rec.inbox && { ...rec.inbox, changed: true } });
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/api/recordings/r1/inbox', async (route) => {
    drive.saves += 1;
    await drive.hold;
    if (drive.answer) return drive.answer(route);
    const date = AT();
    rec.inbox = { name: 'note.md', date, changed: false };
    return route.fulfill({ json: { name: 'note.md', date, earlier: null } });
  });
  await page.route('**/api/settings/onedrive', (route) => (typeof drive.status === 'function' ? drive.status(route) : route.fulfill({ json: drive.status })));
  await page.routeWebSocket('**/api/live', (ws) => ws.close());
  await page.route('**/api/types', (route) => route.fulfill({ json: [{ id: 't1', name: 'Minutes' }] }));
  await page.goto(`${base}${path}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).waitFor();
  return { context, page, errors, rec, drive };
}

const button = (page) => page.locator('#saveInbox');
const says = (page) => page.locator('.inbox-says');
const reads = (locator, pattern) => until(async () => assert.match(await locator.innerText(), pattern));
const focused = (page) => page.evaluate(() => document.activeElement?.id);
const gate = () => { let go; const wait = new Promise((r) => { go = r; }); return { wait, go }; };

test('one press saves, a second press during it does nothing, and the recording shows when that was', async () => {
  const { context, page, drive, errors } = await open();
  const held = gate();
  drive.hold = held.wait;
  await button(page).focus();
  await page.keyboard.press('Enter');
  await reads(button(page), /^Saving…$/);
  assert.equal(await button(page).getAttribute('aria-disabled'), 'true');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  held.go();
  await reads(button(page), /^Saved to your inbox, \d{1,2}:\d{2}( [AP]M)?$/);
  assert.equal(drive.saves, 1);
  assert.equal(await focused(page), 'saveInbox');
  await page.keyboard.press('Enter');
  assert.equal(drive.saves, 1);
  assert.deepEqual(drive.patches, [], 'a save does not mark the recording as processed');
  assert.equal(await page.locator('#processed').getAttribute('data-processed'), 'false');
  await page.reload();
  await reads(button(page), /^Saved to your inbox, /);
  assert.deepEqual(errors, []);
  await context.close();
});

test('after an edit it says Save again, and the answer says that a new note was made', async () => {
  const { context, page, drive, rec } = await open({ over: { inbox: { name: 'note.md', date: AT(), changed: false } } });
  await reads(button(page), /^Saved to your inbox, /);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('textbox', { name: 'Text in Markdown' }).fill('My own words.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await reads(button(page), /^Save again$/);
  await reads(says(page), /^Saved to your inbox, /);
  drive.answer = (route) => {
    rec.inbox = { name: 'note 2.md', date: AT(), changed: false };
    return route.fulfill({ json: { ...rec.inbox, earlier: 'changed' } });
  };
  await button(page).click();
  await reads(says(page), /^You changed the earlier note, so I made a new one\.$/);
  await reads(button(page), /^Saved to your inbox, /);
  await context.close();
});

test('a lost sign-in gives one sentence and a button to Settings, which takes the focus', async () => {
  const { context, page, drive } = await open();
  drive.answer = (route) => route.fulfill({ status: 409, json: { reason: 'signed-out' } });
  await button(page).focus();
  await page.keyboard.press('Enter');
  await reads(says(page), /^Microsoft wants you to sign in to OneDrive again\.$/);
  assert.equal(await button(page).isVisible(), false);
  assert.equal(await focused(page), 'inboxSettings');
  await page.keyboard.press('Enter');
  await page.waitForURL(/settings\.html/);
  await context.close();
});

for (const [reason, sentence] of [['signed-out', 'Microsoft wants you to sign in to OneDrive again.'], ['not-connected', 'OneDrive is not connected any more.']]) {
  test(`after a ${reason} answer a new text brings no button back`, async () => {
    const { context, page, drive } = await open();
    drive.answer = (route) => route.fulfill({ status: 409, json: { reason } });
    await button(page).click();
    await reads(says(page), new RegExp(`^${sentence}$`));
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('textbox', { name: 'Text in Markdown' }).fill('My own words.');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await reads(page.locator('#outputText'), /My own words\./);
    assert.equal(await button(page).isVisible(), false);
    assert.equal(await page.getByRole('link', { name: 'Open Settings' }).isVisible(), true);
    assert.equal(await says(page).innerText(), sentence);
    assert.equal(drive.saves, 1);
    await context.close();
  });
}

test('a broken connection shows that at once, with no button that fails', async () => {
  const { context, page, drive } = await open({ status: { ...CONNECTED, trouble: 'signed-out' } });
  await page.getByRole('link', { name: 'Open Settings' }).waitFor();
  assert.equal(await button(page).isVisible(), false);
  assert.equal(drive.saves, 0);
  await context.close();
});

test('without a network it says why and offers Try again, which works once the network is back', async () => {
  const { context, page, drive } = await open();
  drive.answer = (route) => route.abort('internetdisconnected');
  await button(page).focus();
  assert.equal(await says(page).evaluate((n) => getComputedStyle(n).display !== 'none'), true, 'the live region is there before its text');
  await page.keyboard.press('Enter');
  await reads(says(page), /^I could not reach Tatl\. Check your connection\.$/);
  await reads(button(page), /^Try again$/);
  assert.equal(await focused(page), 'saveInbox');
  drive.answer = null;
  await page.keyboard.press('Enter');
  await reads(button(page), /^Saved to your inbox, /);
  assert.equal(await says(page).innerText(), '');
  assert.equal(await focused(page), 'saveInbox');
  await context.close();
});

const OFF = { available: true, connected: false };
for (const viewport of [PHONE, DESKTOP]) {
  const at = `at ${viewport.width} px`;
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${viewport.width}.png` }); };
  const nothingOffered = async (page) => {
    assert.equal(await button(page).isVisible(), false);
    assert.equal(await page.locator('a[href*="settings.html#connections"]:visible').count(), 0);
  };

  test(`${at}, connected: the button reads Save to OneDrive`, async () => {
    const { context, page } = await open({ viewport });
    await reads(button(page), /^Save to OneDrive$/);
    if (viewport === DESKTOP) {
      const title = await page.getByRole('heading', { name: 'Weekly sync' }).boundingBox();
      assert.ok((await button(page).boundingBox()).y < title.y + title.height, 'a short title keeps the actions beside it');
    }
    await shot(page, 'connected');
    await context.close();
  });

  test(`${at}, not connected and never saved: no button, no link and no line`, async () => {
    let asked = 0;
    const { context, page, drive, errors } = await open({ viewport, status: (route) => { asked += 1; return route.fulfill({ json: OFF }); } });
    await page.locator('.inbox').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.inbox').isVisible(), false);
    await nothingOffered(page);
    assert.equal(asked, 1);
    assert.equal(drive.saves, 0);
    assert.deepEqual(errors, []);
    await shot(page, 'unconnected');
    await context.close();
  });

  test(`${at}, not connected and saved earlier: one quiet line, no button and no link`, async () => {
    const { context, page } = await open({ viewport, status: OFF, over: { inbox: { name: 'note.md', date: AT(), changed: false } } });
    await reads(says(page), /^Saved to your inbox, /);
    await nothingOffered(page);
    await shot(page, 'unconnected-saved');
    await context.close();
  });

  test(`${at}, a connection that broke: the reason and Open Settings`, async () => {
    const { context, page } = await open({ viewport, status: { ...CONNECTED, trouble: 'signed-out' } });
    await reads(says(page), /^Microsoft wants you to sign in to OneDrive again\.$/);
    assert.equal(await page.getByRole('link', { name: 'Open Settings' }).isVisible(), true);
    assert.equal(await button(page).isVisible(), false);
    await context.close();
  });
}

test('without a client id nothing about OneDrive shows and nothing is asked', async () => {
  let asked = 0;
  const { context, page, drive } = await open({ status: (route) => { asked += 1; return route.fulfill({ json: { available: false } }); }, over: { inbox: undefined } });
  await page.locator('#outputText p').waitFor();
  assert.equal(await page.locator('.inbox').count(), 0);
  assert.equal(asked + drive.saves, 0);
  await context.close();
});

test('when the connection cannot be asked no button shows, and it asks again when the network is back', async () => {
  let asked = 0;
  const { context, page, drive, errors } = await open({ status: (route) => { asked += 1; return route.fulfill({ status: 500 }); } });
  await until(() => assert.ok(asked >= 1));
  assert.equal(await page.locator('.inbox').count(), 0);
  drive.status = CONNECTED;
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await button(page).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

for (const [name, answer] of [['never answers', () => {}], ['answers with nothing', (route) => route.fulfill({ status: 200, body: '' })]]) {
  test(`when the question about the connection ${name} no button shows and the text stays usable`, async () => {
    let asked = 0;
    const { context, page, errors } = await open({ status: (route) => { asked += 1; return answer(route); } });
    await until(() => assert.ok(asked >= 1));
    await page.locator('#outputText p').waitFor();
    assert.equal(await page.locator('.inbox').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Copy' }).isEnabled(), true);
    assert.deepEqual(errors, []);
    await context.close();
  });
}

test('the list view has the button beside Copy and Edit', async () => {
  const { context, page } = await open({ path: '/?open=r1' });
  await reads(button(page), /^Save to OneDrive$/);
  assert.equal(await page.locator('#paneActions #saveInbox').count(), 1);
  await context.close();
});

for (const width of [320, 390]) {
  test(`at ${width} px the note has its own row and the other actions stay on one line`, async () => {
    const { context, page, drive } = await open({ viewport: { width, height: 700 } });
    const check = async () => {
      const boxes = await page.locator('.rec-bar button:visible, .rec-bar a.btn:visible').evaluateAll((list) => list.map((b) => { const r = b.getBoundingClientRect(); return { id: b.id, top: Math.round(r.top), left: r.left, right: r.right, height: r.height, fits: b.scrollWidth <= b.clientWidth }; }));
      const others = boxes.filter((b) => !b.id.startsWith('inbox') && b.id !== 'saveInbox');
      assert.equal(others.length, 3);
      assert.equal(new Set(others.map((b) => b.top)).size, 1, JSON.stringify(boxes));
      assert.ok(boxes.every((b) => b.fits && b.left >= 0 && b.right <= width && b.height >= 44), JSON.stringify(boxes));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
    };
    await button(page).waitFor();
    await check();
    await button(page).click();
    await reads(button(page), /^Saved to your inbox, /);
    await check();
    drive.status = { ...CONNECTED, trouble: 'signed-out' };
    await page.reload();
    await page.getByRole('link', { name: 'Open Settings' }).waitFor();
    await check();
    await context.close();
  });
}

for (const [viewport, colorScheme] of [[PHONE, 'light'], [PHONE, 'dark'], [DESKTOP, 'light'], [DESKTOP, 'dark']]) {
  test(`before, during and after a save pass axe at ${viewport.width} px in ${colorScheme}`, async () => {
    const { context, page, drive } = await open({ viewport, colorScheme });
    const held = gate();
    drive.hold = held.wait;
    const shot = async (name) => {
      await holds(page, () => document.querySelector('.read').getAnimations({ subtree: true }).length === 0);
      assert.deepEqual(await faults(page), [], name);
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${viewport.width}-${colorScheme}.png` });
    };
    await reads(button(page), /^Save to OneDrive$/);
    await shot('before');
    await button(page).click();
    await reads(button(page), /^Saving…$/);
    await shot('during');
    held.go();
    await reads(button(page), /^Saved to your inbox, /);
    await shot('after');
    await context.close();
  });
}
