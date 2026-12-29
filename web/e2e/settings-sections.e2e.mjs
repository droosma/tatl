// Run: node web/e2e/settings-sections.e2e.mjs. Settings: the list of sections, people and tags.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, faults, sleep, until } from './harness.mjs';
import { open, ADMIN, PHONE, link, hash, shot, visible } from './settings-open.mjs';

const SECTION = [['connections', 'Connections', '#speech'], ['care', 'How carefully I work', '#steps .set-step'], ['types', 'What I write', '#types .type-row'],
  ['people', 'People', '#people .set-chip'], ['tags', 'Tags', '#tags .set-chip'], ['data', 'Export and import', '#export'], ['users', 'Users', '#user-list .user'],
  ['version', 'Version', '#version-state']];

test('each section opens by press, by keyboard and by its address; one at a time; Back and Forward', async () => {
  const { context, page } = await open({ me: ADMIN });
  assert.deepEqual(await visible(page), ['connections']);
  assert.equal(await page.locator('#types').count(), 0, 'a section is not built before it opens');
  for (const [id, title, ready] of [...SECTION.slice(1), SECTION[0]]) {
    await link(page, title).click();
    await page.locator(ready).first().waitFor();
    assert.deepEqual([hash(page), await visible(page), await page.textContent('#title')], [`#${id}`, [id], title]);
    assert.equal(await link(page, title).getAttribute('aria-current'), 'page');
  }
  await link(page, 'People').focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await visible(page), ['people']);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.deepEqual(await visible(page), ['tags']);
  await page.goBack();
  await page.locator('#people').waitFor();
  assert.equal(hash(page), '#people');
  await page.goBack();
  await page.locator('#speech').waitFor();
  await page.goForward();
  await page.locator('#people').waitFor();
  assert.deepEqual(await visible(page), ['people']);
  for (const [id, , ready] of SECTION) {
    await page.goto(`${base}/users.html`); // another page, so that the address loads Settings anew
    await page.goto(`${base}/settings.html#${id}`);
    await page.locator(ready).first().waitFor();
    assert.deepEqual(await visible(page), [id]);
  }
  await context.close();
});

test('a person who is no admin has no Users; an unknown address gives the first section', async () => {
  const { context, page } = await open({ me: { ...ADMIN, role: 'User' }, hash: '#users', ready: '#speech' });
  assert.deepEqual(await visible(page), ['connections']);
  assert.equal(await link(page, 'Users').count(), 0);
  await context.close();
});

test('unsaved text outside the types: the browser asks, and No stays', async () => {
  const { context, page } = await open();
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#key', 'abc');
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
  await link(page, 'Tags').click();
  assert.equal(asked, 'You have text that is not saved. Leave this section?');
  assert.deepEqual([await visible(page), await page.inputValue('#key')], [['connections'], 'abc']);
  await context.close();
});

test('390 px: the list shows each value; a section opens alone and Back goes to the list', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ viewport: PHONE, scheme, me: ADMIN, requests: [{ provider: 'github', id: '9', login: 'nia', name: 'Nia' }] });
    const rows = () => page.$$eval('#sections a', (els) => els.map((a) => [a.querySelector('.set-label > span').textContent, a.querySelector('.set-value').textContent]));
    await link(page, 'Users').getByText(/asks for access/).waitFor();
    assert.deepEqual(await rows(), [['Connections', 'Both set, not tested'], ['How carefully I work', 'Write it up: my-own-model'], ['What I write', 'Meeting, Interview'],
      ['People', '4 names'], ['Tags', '2 tags'], ['Export and import', 'Everything in one file'], ['Users', '2 people, 1 asks for access'], ['Version', 'Tatl 0.5.0']]);
    assert.equal(await page.locator('#cards > div:not([hidden])').count(), 0);
    await shot(page, `settings-list-390-${scheme}`);
    const axe = async () => assert.deepEqual((await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id), []);
    await axe();
    for (const [id, title, ready] of SECTION) {
      await link(page, title).click();
      await page.locator(ready).first().waitFor();
      assert.equal(hash(page), `#${id}`);
      assert.equal(await page.locator('#sections').isHidden(), true);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${id}: no horizontal scroll`);
      const small = await page.$$eval('#cards button', (els) => els.filter((e) => e.offsetParent && (e.getBoundingClientRect().height < 44 || e.getBoundingClientRect().width < 44)).map((e) => e.textContent));
      assert.deepEqual(small, []);
      await shot(page, `settings-${id}-390-${scheme}`);
      await page.locator('a.backlink').click();
      await link(page, title).waitFor();
      assert.equal(hash(page), '');
    }
    await context.close();
  }
});

test('390 px: Back of a section that was opened by its address goes to the list', async () => {
  const { context, page } = await open({ viewport: PHONE, hash: '#people' });
  await page.locator('a.backlink').click();
  await link(page, 'People').waitFor();
  assert.equal(new URL(page.url()).pathname + hash(page), '/settings.html');
  assert.equal(await page.getAttribute('a.backlink', 'href'), '/');
  await context.close();
});

test('across 700 px: the list comes back as the list, an open section stays', async () => {
  const { context, page } = await open({ viewport: PHONE });
  const wide = async () => { await page.setViewportSize({ width: 844, height: 390 }); await page.locator('#speech').waitFor(); };
  const narrow = () => page.setViewportSize(PHONE);
  await wide();
  await narrow();
  await link(page, 'People').waitFor();
  await until(async () => assert.deepEqual([hash(page), await visible(page)], ['', []]));
  await link(page, 'Tags').click();
  await page.locator('#tags .set-chip').first().waitFor();
  await page.setViewportSize({ width: 844, height: 390 });
  await link(page, 'People').waitFor();
  await narrow();
  await page.locator('#sections').waitFor({ state: 'hidden' });
  assert.deepEqual([hash(page), await visible(page)], ['#tags', ['tags']]);
  await context.close();
});

test('a press on the section that is on screen as the fallback puts it in the address', async () => {
  const { context, page } = await open();
  assert.equal(hash(page), '');
  await link(page, 'Connections').click();
  assert.equal(hash(page), '#connections');
  await context.close();
});

test('an access request that is answered in the profile menu takes the number off Users', async () => {
  const requests = [{ provider: 'github', id: '9', login: 'nia', name: 'Nia' }];
  const { context, page } = await open({ me: ADMIN, requests });
  await link(page, 'Users').getByText('1', { exact: true }).waitFor();
  await page.route('**/api/access-requests/*/*', (route) => { requests.length = 0; route.fulfill({ status: 204 }); });
  await page.locator('details:has(.who) > summary').click();
  await page.getByRole('button', { name: 'Add Nia', exact: true }).click();
  await link(page, 'Users').getByText('1', { exact: true }).waitFor({ state: 'hidden' });
  await context.close();
});

test('1440 px: the list at the left and one section at the right, in light and dark', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ viewport: { width: 1440, height: 900 }, scheme, me: ADMIN });
    for (const [id, title, ready] of SECTION) {
      await link(page, title).click();
      await page.locator(ready).first().waitFor();
      const [nav, sheet] = await Promise.all(['#sections', '.set-sheet'].map((s) => page.locator(s).boundingBox()));
      assert.ok(nav.x + nav.width <= sheet.x, 'the list is at the left');
      assert.deepEqual((await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id), []);
      await shot(page, `settings-${id}-1440-${scheme}`);
    }
    await context.close();
  }
});

test('merge two people: the question has the count, then one rename call; Cancel sends nothing', async () => {
  const { context, page, calls } = await open({ hash: '#people' });
  const chip = (n) => page.locator('#people .set-chip', { hasText: n });
  await chip('Ines').click();
  await chip('Inez').click();
  const make = page.locator('#people').getByRole('button', { name: 'Make Inez the same person as Ines' });
  await make.click();
  assert.match(await page.locator('#people .set-panel').innerText(), /Make Inez the same person as Ines\? 3 recordings change\./);
  await page.locator('#people .set-panel').getByRole('button', { name: 'Cancel' }).click();
  assert.equal(calls.length, 0);
  await page.locator('#people').getByRole('button', { name: 'Make Inez the same person as Ines' }).click();
  await page.locator('#people .set-panel').getByRole('button', { name: 'Make them one' }).click();
  await page.locator('#attendees-status').getByText('Merged in 3 recordings.').waitFor();
  assert.deepEqual(calls, [['attendees', 'rename', { from: 'Inez', to: 'Ines' }]]);
  assert.equal(await chip('Inez').count(), 0);
  await context.close();
});

test('rename and remove one tag; the filter keeps long lists short', async () => {
  const { context, page, calls } = await open({ hash: '#tags' });
  const chip = (n) => page.locator('#tags .set-chip', { hasText: n });
  await chip('retro').click();
  await page.fill('#tags-rename', 'review');
  await page.locator('#tags .set-panel').getByRole('button', { name: 'Rename' }).click();
  await page.locator('#tags-status').getByText('Renamed in 3 recordings.').waitFor();
  assert.deepEqual(calls[0], ['tags', 'rename', { from: 'retro', to: 'review' }]);
  await chip('budget').click();
  await page.locator('#tags .set-panel').getByRole('button', { name: 'Remove budget' }).click();
  assert.match(await page.locator('#tags .set-panel').innerText(), /Remove budget from 7 recordings\?/);
  await page.locator('#tags .set-panel').getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('#tags-status').getByText('Removed from 3 recordings.').waitFor();
  assert.deepEqual(calls[1], ['tags', 'delete', { value: 'budget' }]);
  await link(page, 'People').click();
  await page.locator('#people .set-chip').first().waitFor(); // the section loads when it opens
  await page.fill('#attendees-filter', 'in');
  assert.equal(await page.locator('#people .set-chip').count(), 2);
  await context.close();
});

test('the edit form opens under the row of the chosen chip, among 300 people; merge two tags', async () => {
  const attendees = Array.from({ length: 300 }, (_, i) => ({ value: `Person ${i}`, count: 1 }));
  for (const viewport of [{ width: 1440, height: 900 }, PHONE]) {
    const { context, page } = await open({ viewport, attendees, hash: '#people' });
    const chip = page.getByRole('button', { name: 'Person 150, 1 recording' });
    const under = async () => {
      const [c, p, next] = await Promise.all([chip.boundingBox(), page.locator('#people .set-panel').boundingBox(),
        page.locator('#people .set-panel + .set-chip').boundingBox()]);
      assert.ok(p.y >= c.y + c.height && p.y - (c.y + c.height) < 30, 'the form is right under the chip');
      assert.ok(next.y >= p.y + p.height, 'the next chips are under the form');
    };
    await chip.click();
    await under();
    await page.fill('#attendees-rename', 'Typed');
    await page.setViewportSize({ width: viewport.width - 40, height: viewport.height });
    await page.waitForTimeout(100);
    await under();
    assert.equal(await page.inputValue('#attendees-rename'), 'Typed', 'a new width keeps what was typed');
    await context.close();
  }
  const { context, page, calls } = await open({ hash: '#tags' });
  await page.locator('#tags .set-chip', { hasText: 'budget' }).click();
  await page.locator('#tags .set-chip', { hasText: 'retro' }).click();
  await page.locator('#tags').getByRole('button', { name: 'Make retro the same tag as budget' }).click();
  await page.locator('#tags .set-panel').getByRole('button', { name: 'Make them one' }).click();
  await page.locator('#tags-status').getByText('Merged in 3 recordings.').waitFor();
  assert.deepEqual(calls, [['tags', 'rename', { from: 'retro', to: 'budget' }]]);
  await context.close();
});

for (const requests of [[], [{ provider: 'github', id: '7', login: 'nia', name: 'Nia', date: '2026-12-01T10:00:00Z' }]]) {
  test(`at 390 px the icons stand in a round tone, ${requests.length ? 'and she sits at Users while somebody asks' : 'and she is not at Users'}`, async () => {
    const { context, page } = await open({ viewport: PHONE, me: ADMIN, requests });
    await link(page, 'Users').locator('.set-value', { hasText: requests.length ? 'asks for access' : '2 people' }).waitFor();
    const icons = await page.$$eval('#sections .set-icon', (els) => els.map((e) => {
      const r = e.getBoundingClientRect(), s = getComputedStyle(e);
      return [r.width, r.height, s.borderRadius, s.backgroundColor !== 'rgba(0, 0, 0, 0)'];
    }));
    assert.deepEqual(icons, Array(8).fill([44, 44, '50%', true]));
    const seat = () => page.evaluate(async () => (await import('/lib/light.js')).state().seat?.className ?? '');
    if (requests.length) {
      await until(async () => assert.equal(await seat(), 'set-perch'));
      assert.equal(await link(page, 'Users').locator('.set-perch').isVisible(), true);
      // She sits there, so the number is not seen; a screen reader still gets it, and the line has room.
      assert.deepEqual(await link(page, 'Users').locator('.set-dot').evaluate((e) => [e.textContent, e.getBoundingClientRect().width, getComputedStyle(e).clipPath]), ['1', 1, 'inset(50%)']);
      const lines = () => link(page, 'Users').locator('.set-value').evaluate((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight));
      assert.equal(await lines(), 1);
      await page.setViewportSize({ width: 360, height: PHONE.height });
      assert.equal(await lines(), 1, 'at 360 px');
      await page.setViewportSize(PHONE);
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await sleep(500);
        assert.deepEqual(await faults(page), [], scheme);
      }
      await page.emulateMedia({ colorScheme: 'light' });
      await link(page, 'Tags').click();
      await until(async () => assert.notEqual(await seat(), 'set-perch'));
    } else {
      await sleep(800);
      assert.notEqual(await seat(), 'set-perch');
      assert.equal(await page.locator('.set-perch').isVisible(), false);
    }
    await shot(page, `settings-list-${requests.length}`);
    await context.close();
  });
}

test('at 390 px a control in a section stands on the paper and has its tone', async () => {
  const { context, page } = await open({ viewport: PHONE, hash: '#connections' });
  assert.equal(await page.locator('#speech-test').evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(255, 253, 246, 0.62)');
  await context.close();
});
