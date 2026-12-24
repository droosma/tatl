// Run: npm run e2e --prefix web. The upload bar in the new top bar: files on their way, a failed upload, at three widths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const RECORDS = [{ id: 'a', title: 'Roadmap review', state: 'Done', uploadedAt: '2026-12-05T10:05:00Z', attendees: ['Mara Jansen'], tags: ['planning'] }];
const NAMES = ['Roadmap review with the whole team.m4a', 'Supplier call about packaging and the new pallets, part two.m4a', 'Budget check-in.m4a', 'Interview with a candidate for the planner job, long version.m4a'];

async function openWithFiles(viewport, { failed = false, colorScheme = 'light', names = NAMES } = {}) {
  const context = await browser.newContext({ viewport, colorScheme, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: RECORDS }));
  await page.route('**/api/uploads**', () => {}); // the files stay on their way
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#add').waitFor({ state: 'visible' });
  // Put files in the outbox, then tell the bar about them on its own channel.
  await page.evaluate(async ({ names, failed }) => {
    const outbox = await import('/lib/outbox.js');
    const ids = [];
    for (const n of names) ids.push(await outbox.addToOutbox(new File([new Uint8Array(4000)], n, { type: 'audio/mp4' })));
    const send = new BroadcastChannel('tatl-upload');
    send.postMessage({ localId: ids[0], sent: 0, total: 4000 }); // an unknown id makes the bar read the outbox
    await new Promise((r) => setTimeout(r, 500));
    ids.forEach((id, i) => send.postMessage({ localId: id, sent: [3000, 1000, 0, 0][i], total: 4000 }));
    if (failed) { await new Promise((r) => setTimeout(r, 300)); send.postMessage({ localId: ids[1], failed: true }); }
    send.close();
  }, { names, failed });
  await page.locator('.upload-bar:not([hidden]) summary').waitFor();
  if (failed) await page.locator('.ub-act button').waitFor();
  return { context, page };
}

const box = (page, sel) => page.locator(sel).first().boundingBox();
const overlap = (a, b) => a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;

for (const width of [1440, 1024, 390]) {
  for (const failed of [false, true]) {
    test(`at ${width} px the upload bar ${failed ? 'with a failed upload' : 'with files on their way'} fits the top bar`, async () => {
      const { context, page } = await openWithFiles({ width, height: 900 }, { failed });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sideways scroll');
      // On a phone the search is a button.
      const parts = ['.top .brand', width < 700 ? '#searchButton' : '.top .search', '.top .upload-bar > details > summary', '#add', '.top .profile summary'];
      const boxes = await Promise.all(parts.map((p) => box(page, p)));
      for (let i = 0; i < boxes.length; i++) {
        assert.ok(boxes[i], `${parts[i]} has a box`);
        assert.ok(boxes[i].x >= 0 && boxes[i].x + boxes[i].width <= width, `${parts[i]} inside the screen`);
        for (let j = i + 1; j < boxes.length; j++) assert.equal(overlap(boxes[i], boxes[j]), false, `${parts[i]} overlaps ${parts[j]}`);
      }
      if (width >= 1024) { // one center line
        const [, search, bar, add, avatar] = boxes;
        const mid = [search, bar, add, avatar].map((b) => b.y + b.height / 2);
        assert.ok(Math.max(...mid) - Math.min(...mid) <= 1, `center lines ${mid}`);
      }
      await page.locator('.upload-bar summary').click(); // open the list of files
      const list = await box(page, '.upload-bar details[open] > ul');
      assert.ok(list.x >= 0 && list.x + list.width <= width && list.y >= 0 && list.y + list.height <= 900, `list ${JSON.stringify(list)}`);
      assert.equal(await page.locator('.upload-bar li:not(:has(.ub-open))').count(), NAMES.length);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sideways scroll with the list open');
      for (const sel of ['.top .btn', '.top .upload-bar summary', '.top .profile summary', '.ub-act button']) {
        for (const el of await page.locator(sel).all()) {
          const b = await el.boundingBox();
          if (b) assert.ok(b.height >= 43.5 && b.width >= 43.5, `${sel} is ${b.width}x${b.height}`);
        }
      }
      await context.close();
    });
  }
}

test('the header label counts one and two files, and says what is left after a failed upload', async () => {
  for (const count of [1, 2]) {
    const { context, page } = await openWithFiles({ width: 1440, height: 900 }, { names: NAMES.slice(0, count) });
    const label = page.locator('.top .upload-bar .ub-text');
    await label.filter({ hasText: count === 1 ? /^1 file, 75%$/ : /^2 files, 50%$/ }).waitFor();
    assert.equal(await page.locator('.upload-bar summary progress').count(), 0, 'one label, no bar in it');
    await context.close();
  }
  const { context, page } = await openWithFiles({ width: 1440, height: 900 }, { failed: true });
  assert.equal(await page.locator('.upload-bar .ub-text').innerText(), '4 files are not uploaded yet.');
  await context.close();
});

test('offline at 390 px the long label wraps inside the header of the settings page', async () => {
  const { context, page } = await openWithFiles({ width: 390, height: 844 });
  await page.goto(`${base}/settings.html`);
  await page.locator('header.top .upload-bar summary').waitFor();
  await context.setOffline(true);
  await page.locator('.ub-text', { hasText: 'wait for a connection' }).waitFor();
  const avatar = await box(page, '.top .profile summary');
  assert.ok(avatar.x + avatar.width <= 390, `profile ${JSON.stringify(avatar)}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'sideways scroll');
  await context.close();
});

test('the header shows the upload on settings and users, and not on the add page', async () => {
  const { context, page } = await openWithFiles({ width: 390, height: 844 });
  for (const path of ['/settings.html', '/users.html']) {
    await page.goto(`${base}${path}`);
    const summary = page.locator('header.top .upload-bar summary');
    await summary.waitFor();
    const [label, avatar] = await Promise.all([summary.boundingBox(), box(page, '.top .profile summary')]);
    assert.equal(overlap(label, avatar), false, `${path}: the label overlaps the profile`);
    assert.ok(avatar.x + avatar.width <= 390 && avatar.x - (label.x + label.width) < 40, `${path}: the label stands beside the profile`);
    await summary.click();
    const list = await box(page, '.upload-bar details[open] > ul');
    assert.ok(list.x >= 0 && list.x + list.width <= 390, `${path}: list ${JSON.stringify(list)}`);
  }
  await page.goto(`${base}/add.html`);
  await page.getByRole('button', { name: 'Choose files' }).or(page.locator('.sheet-row').first()).first().waitFor();
  await page.locator('.upload-bar').waitFor({ state: 'attached' });
  await sleep(2500); // past one look at the outbox
  assert.equal(await page.locator('.upload-bar').isHidden(), true);
  await context.close();
});

test('proof shots', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const { context, page } = await openWithFiles({ width, height }, { failed: true, colorScheme: 'dark' });
    await page.locator('.upload-bar summary').click();
    await new Promise((r) => setTimeout(r, 600));
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/upload-bar-top-${width}.png` });
    await context.close();
  }
});
