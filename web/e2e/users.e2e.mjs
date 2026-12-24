// Run: node web/e2e/users.e2e.mjs. The Users page of an admin, with stubbed API routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

const person = (id, login, name, role = 'User', status = 'active', isMe = false) => ({ provider: 'github', id, login, name, role, status, isMe });
const PEOPLE = () => [
  person('1', 'ada-admin', 'Ada Admin', 'Admin', 'active', true),
  person('2', 'uma-user', 'Uma User'),
  person('3', 'rex-removed', 'Rex Removed', 'User', 'blocked'),
];
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#3A33A8"/><circle cx="20" cy="16" r="8" fill="#FFD66B"/></svg>';

// Opens the page with invented people. `calls` collects every write. `o.answer` overrides the answer of a write.
async function open(o = {}) {
  const context = await browser.newContext({ viewport: { width: o.width ?? 1440, height: 900 }, colorScheme: o.scheme ?? 'light', serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const calls = [];
  const state = { people: o.people ?? PEOPLE() };
  await page.route('**/api/avatars/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }));
  await page.route(/\/api\/users(\/.*)?$/, async (route) => {
    const request = route.request();
    const method = request.method();
    const [, , , provider, id] = new URL(request.url()).pathname.split('/');
    if (method === 'GET') return o.denied ? route.fulfill({ status: 403 }) : route.fulfill({ json: state.people });
    const body = method === 'DELETE' ? null : request.postDataJSON();
    calls.push([method, provider ? `${provider}/${id}` : '', body]);
    const answer = await o.answer?.(method, body);
    if (answer) return route.fulfill(answer);
    if (method === 'POST') {
      state.people.push(person('9', body.login, 'Nia New'));
      return route.fulfill({ status: 201, json: state.people.at(-1) });
    }
    if (method === 'DELETE') state.people = state.people.filter((p) => p.id !== id);
    else {
      const p = state.people.find((x) => x.id === id);
      if (body.role) p.role = body.role === 'admin' ? 'Admin' : 'User';
      else p.status = body.status;
    }
    return route.fulfill(method === 'DELETE' ? { status: 204 } : { json: {} });
  });
  await page.goto(`${base}/users.html`);
  if (!o.denied) await page.locator('#user-list .user').first().waitFor();
  return { context, page, calls, state };
}

const row = (page, name) => page.locator('#user-list .user', { hasText: name });
const press = (page, name, label) => row(page, name).getByRole('button', { name: `${label}: ${name}` }).click();
const names = (page) => page.locator('#user-list .user strong').allInnerTexts();
const axe = async (page) => assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id), []);
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });

for (const width of [1440, 390]) {
  test(`${width} px: add, not found, make admin, remove, let in again`, async () => {
    const { context, page, calls } = await open({
      width,
      answer: (method, body) => body?.login === 'nobody' ? { status: 404, json: { reason: 'not-found' } }
        : body?.login === 'slow' ? { status: 503, json: { reason: 'github-unavailable' } } : null,
    });
    assert.deepEqual(await names(page), ['Ada Admin', 'Uma User', 'Rex Removed']);
    assert.equal(await row(page, 'Uma User').locator('img').evaluate((i) => i.width), 40);

    await page.fill('#login', 'nobody');
    await page.locator('#add').click();
    await page.locator('#add-error').getByText('GitHub has no account of a person with this name.').waitFor();
    await page.fill('#login', 'slow');
    await page.locator('#add').click();
    await page.locator('#add-error').getByText('GitHub does not answer. Try again later.').waitFor();

    await page.fill('#login', ' @nia-new ');
    await page.locator('#add').click();
    await page.locator('#users-status').getByText('Added nia-new.').waitFor();
    assert.deepEqual(calls.at(-1), ['POST', '', { login: 'nia-new' }]);
    assert.equal(await page.inputValue('#login'), '');
    assert.equal(await page.locator('#add-error').textContent(), '');
    await row(page, 'Nia New').waitFor();

    await press(page, 'Uma User', 'Make admin');
    await row(page, 'Uma User').getByRole('button', { name: 'Make user: Uma User' }).waitFor();
    assert.deepEqual(calls.at(-1), ['PATCH', 'github/2', { role: 'admin' }]);

    await press(page, 'Uma User', 'Remove');
    await row(page, 'Uma User').getByText('Removed', { exact: true }).waitFor();
    assert.deepEqual(calls.at(-1), ['PATCH', 'github/2', { status: 'blocked' }]);
    assert.deepEqual(await names(page), ['Ada Admin', 'Nia New', 'Rex Removed', 'Uma User']);

    await press(page, 'Uma User', 'Let in again');
    await row(page, 'Uma User').getByRole('button', { name: 'Remove: Uma User' }).waitFor();
    assert.deepEqual(calls.at(-1), ['PATCH', 'github/2', { status: 'active' }]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
    await context.close();
  });

  test(`${width} px: clear data needs the yes`, async () => {
    const { context, page, calls } = await open({ width });
    const question = page.locator('.user-question');
    await press(page, 'Rex Removed', 'Clear data');
    assert.equal(await question.locator('p').innerText(), 'This deletes all recordings, settings and saved keys of Rex Removed. You cannot undo it.');
    await question.getByRole('button', { name: 'Cancel: Rex Removed' }).click();
    assert.equal(await question.count(), 0);
    assert.equal(calls.length, 0, 'Cancel sends nothing');
    await press(page, 'Rex Removed', 'Clear data');
    await question.getByRole('button', { name: 'Clear data: Rex Removed' }).click();
    await page.locator('#users-status').getByText('Cleared the data of Rex Removed.').waitFor();
    assert.deepEqual(calls, [['DELETE', 'github/3', null]]);
    assert.equal(await row(page, 'Rex Removed').count(), 0);
    await context.close();
  });

  for (const scheme of ['light', 'dark']) {
    test(`${width} px, ${scheme}: the last admin, the question and axe`, async () => {
      const { context, page } = await open({ width, scheme });
      const ada = row(page, 'Ada Admin');
      await ada.getByText('Last admin').waitFor();
      await ada.getByText('You', { exact: true }).waitFor();
      assert.equal(await ada.getByRole('button').count(), 0, 'no Remove and no Make user');
      await axe(page);
      await shot(page, `users-${width}-${scheme}`);
      await press(page, 'Rex Removed', 'Clear data');
      await axe(page);
      await shot(page, `users-question-${width}-${scheme}`);
      await context.close();
    });
  }
}

test('a row is busy until its change is done, and takes one request at a time', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { context, page, calls } = await open({ answer: () => gate });
  await press(page, 'Uma User', 'Make admin');
  await row(page, 'Uma User').getByText('Working…').waitFor();
  assert.equal(await row(page, 'Uma User').getAttribute('aria-busy'), 'true');
  await row(page, 'Uma User').getByRole('button', { name: 'Remove: Uma User' }).click({ force: true });
  assert.equal(calls.length, 1);
  release();
  await row(page, 'Uma User').getByRole('button', { name: 'Make user: Uma User' }).waitFor();
  assert.equal(await row(page, 'Uma User').getAttribute('aria-busy'), 'false');
  await context.close();
});

test('the server says that the last admin must stay', async () => {
  const { context, page } = await open({ answer: () => ({ status: 409, json: { reason: 'last-admin' } }) });
  await press(page, 'Uma User', 'Remove');
  await row(page, 'Uma User').getByRole('alert').getByText('The last admin must stay. Make another person an admin first.').waitFor();
  await context.close();
});

test('a person whose data is being cleared: the page says why and the row stays', async () => {
  const text = 'The data of this person is being cleared. Try again in a moment.';
  const { context, page } = await open({ answer: () => ({ status: 409, json: { reason: 'clearing' } }) });
  await press(page, 'Rex Removed', 'Let in again');
  await row(page, 'Rex Removed').getByRole('alert').getByText(text).waitFor();
  await row(page, 'Rex Removed').getByText('Removed', { exact: true }).waitFor();
  await row(page, 'Rex Removed').getByRole('button', { name: 'Let in again: Rex Removed' }).waitFor();
  await page.fill('#login', 'rex-removed');
  await page.locator('#add').click();
  await page.locator('#add-error').getByText(text).waitFor();
  assert.equal(await page.inputValue('#login'), 'rex-removed');
  assert.deepEqual(await names(page), ['Ada Admin', 'Uma User', 'Rex Removed']);
  await context.close();
});

test('a clear that runs cannot be cancelled', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { context, page, calls } = await open({ answer: () => gate });
  const question = page.locator('.user-question');
  await press(page, 'Rex Removed', 'Clear data');
  await question.getByRole('button', { name: 'Clear data: Rex Removed' }).click();
  await row(page, 'Rex Removed').getByText('Working…').waitFor();
  const cancel = question.getByRole('button', { name: 'Cancel: Rex Removed' });
  await cancel.click({ force: true });
  assert.equal(await question.count(), 1, 'Cancel keeps the question');
  await cancel.press('Escape');
  assert.equal(await question.count(), 1, 'Escape keeps the question');
  release();
  await page.locator('#users-status').getByText('Cleared the data of Rex Removed.').waitFor();
  assert.equal(calls.length, 1);
  await context.close();
});

for (const method of ['PATCH', 'DELETE']) {
  test(`${method} of a person who is gone: the page says it, and a new row has no old alert`, async () => {
    const name = method === 'PATCH' ? 'Uma User' : 'Rex Removed';
    let gone;
    const { context, page, state } = await open({
      answer: (sent) => {
        if (sent !== method) return null;
        gone = state.people.find((p) => p.name === name);
        state.people = state.people.filter((p) => p !== gone);
        return { status: 404, json: { reason: 'not-found' } };
      },
    });
    if (method === 'PATCH') await press(page, name, 'Remove');
    else {
      await press(page, name, 'Clear data');
      await page.locator('.user-question').getByRole('button', { name: `Clear data: ${name}` }).click();
    }
    await page.locator('#users-status').getByText(`${name} is not in the list any more.`).waitFor();
    assert.equal(await row(page, name).count(), 0);
    state.people.push(gone);
    await page.fill('#login', 'nia-new');
    await page.locator('#add').click();
    await row(page, name).waitFor();
    assert.equal(await row(page, name).getByRole('alert').count(), 0);
    await context.close();
  });
}

test('a person who is not an admin goes to the home page', async () => {
  const { context, page } = await open({ denied: true });
  await page.waitForURL(`${base}/`);
  await context.close();
});

test('the keyboard alone: add, change, clear with Escape and with the yes', async () => {
  const { context, page, calls } = await open();
  const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.id);
  const tabTo = async (label) => {
    for (let i = 0; i < 30; i++) {
      if (await focused() === label) return;
      await page.keyboard.press('Tab');
    }
    assert.fail(`no tab stop: ${label}`);
  };
  await tabTo('login');
  await page.keyboard.type('nia-new');
  await page.keyboard.press('Enter');
  await row(page, 'Nia New').waitFor();

  await tabTo('Make admin: Uma User');
  await page.keyboard.press('Enter');
  await row(page, 'Uma User').getByRole('button', { name: 'Make user: Uma User' }).waitFor();
  await row(page, 'Uma User').and(page.locator('[aria-busy="false"]')).waitFor();
  assert.ok(await page.evaluate(() => document.activeElement.closest('.user')?.textContent.includes('Uma User')), 'the focus stays in the row');

  await tabTo('Clear data: Rex Removed');
  await page.keyboard.press('Enter');
  assert.equal(await focused(), 'Cancel: Rex Removed', 'a second Enter does not delete');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'Clear data: Rex Removed');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await page.locator('#users-status').getByText('Cleared the data of Rex Removed.').waitFor();
  assert.deepEqual(calls.map((c) => c[0]), ['POST', 'PATCH', 'DELETE']);
  await context.close();
});
