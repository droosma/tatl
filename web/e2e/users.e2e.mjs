// Run: node web/e2e/users.e2e.mjs. The Users page of an admin, with stubbed API routes.
// E2E_SHOTS=<dir> saves the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, until } from './harness.mjs';

const person = (id, login, name, role = 'User', status = 'active', isMe = false) => ({ provider: 'github', id, login, name, role, status, isMe });
const PEOPLE = () => [
  person('1', 'ada-admin', 'Ada Admin', 'Admin', 'active', true),
  person('2', 'uma-user', 'Uma User'),
  person('3', 'rex-removed', 'Rex Removed', 'User', 'blocked'),
];
const ASK = (id, login, name) => ({ provider: 'github', id, login, name, date: '2026-12-01T10:00:00Z' });
const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#3A33A8"/><circle cx="20" cy="16" r="8" fill="#FFD66B"/></svg>';

// Opens the page with invented people. `calls` collects every write. `o.answer` overrides the answer of a write,
// `o.reply` the one to an access request, `o.list` the one to a read of the people.
async function open(o = {}) {
  const context = await browser.newContext({ viewport: { width: o.width ?? 1440, height: o.width === 390 ? 844 : 900 }, colorScheme: o.scheme ?? 'light', serviceWorkers: 'block', reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const calls = [];
  const state = { people: o.people ?? PEOPLE(), requests: o.requests ?? [], answers: [] };
  await page.route('**/api/access-requests', (route) => route.fulfill({ json: state.requests }));
  await page.route('**/api/access-requests/*/*', async (route) => {
    const [provider, id] = new URL(route.request().url()).pathname.split('/').slice(-2);
    const { add } = route.request().postDataJSON();
    state.answers.push([`${provider}/${id}`, { add }]);
    const reply = await o.reply?.(state, id);
    if (reply === 'none') return route.abort();
    if (reply) return route.fulfill(reply);
    const asked = state.requests.find((r) => r.id === id);
    state.requests = state.requests.filter((r) => r !== asked);
    if (add) state.people.push(person(id, asked.login, asked.name));
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/avatars/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: PICTURE }));
  await page.route(/\/api\/users(\/.*)?$/, async (route) => {
    const request = route.request();
    const method = request.method();
    const [, , , provider, id] = new URL(request.url()).pathname.split('/');
    if (method === 'GET') {
      if (o.denied) return route.fulfill({ status: 403 });
      const listed = await o.list?.();
      return listed === 'none' ? route.abort() : route.fulfill({ json: state.people });
    }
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
const IN_MENU = ['Make admin', 'Make user', 'Remove'];
const item = (page, name, label) => row(page, name).getByRole('button', { name: `${label}: ${name}` });
const press = async (page, name, label) => {
  if (IN_MENU.includes(label)) await row(page, name).getByRole('button', { name: `Change ${name}` }).click();
  await item(page, name, label).click();
};
// The menu of a row has this item. Opens and closes it.
const offers = async (page, name, label) => {
  const toggle = row(page, name).getByRole('button', { name: `Change ${name}` });
  await toggle.click();
  await item(page, name, label).waitFor();
  await toggle.click();
};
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
    assert.equal(await row(page, 'Uma User').locator('.avatar').evaluate((a) => a.getBoundingClientRect().width), 40);

    await page.fill('#login', 'nobody');
    await page.locator('#add').click();
    await page.locator('#add-error').getByText('GitHub has no account of a person with this name.').waitFor();
    await page.fill('#login', 'slow');
    await page.locator('#add').click();
    await page.locator('#add-error').getByText('GitHub does not answer. Try again later.').waitFor();

    await page.fill('#login', ' @nia-new ');
    await page.locator('#add').click();
    await page.locator('#users-status').getByText('Nia New can use Tatl now.').waitFor();
    assert.deepEqual(calls.at(-1), ['POST', '', { login: 'nia-new' }]);
    assert.equal(await page.inputValue('#login'), '');
    assert.equal(await page.locator('#add-error').textContent(), '');
    await row(page, 'Nia New').waitFor();

    await press(page, 'Uma User', 'Make admin');
    await page.locator('#users-status').getByText('Uma User is an admin now.').waitFor();
    await offers(page, 'Uma User', 'Make user');
    assert.deepEqual(calls.at(-1), ['PATCH', 'github/2', { role: 'admin' }]);

    await press(page, 'Uma User', 'Remove');
    await row(page, 'Uma User').and(page.locator('.removed')).waitFor();
    assert.deepEqual(calls.at(-1), ['PATCH', 'github/2', { status: 'blocked' }]);
    assert.deepEqual(await names(page), ['Ada Admin', 'Nia New', 'Rex Removed', 'Uma User']);

    await press(page, 'Uma User', 'Let in again');
    await offers(page, 'Uma User', 'Remove');
    assert.deepEqual(calls.at(-1), ['PATCH', 'github/2', { status: 'active' }]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
    await context.close();
  });

  test(`${width} px: clear data needs the yes`, async () => {
    const { context, page, calls } = await open({ width });
    const question = page.locator('.user-question');
    await press(page, 'Rex Removed', 'Clear data');
    assert.equal(await question.locator('p').innerText(), 'Delete all recordings, settings and keys of Rex Removed? You cannot undo it.');
    await question.getByRole('button', { name: 'Keep: Rex Removed' }).click();
    assert.equal(await question.count(), 0);
    assert.equal(calls.length, 0, 'Keep sends nothing');
    await press(page, 'Rex Removed', 'Clear data');
    await question.getByRole('button', { name: 'Delete it all: Rex Removed' }).click();
    await page.locator('#users-status').getByText('The data of Rex Removed is gone.').waitFor();
    assert.deepEqual(calls, [['DELETE', 'github/3', null]]);
    await row(page, 'Rex Removed').waitFor({ state: 'detached' });
    await context.close();
  });

  for (const scheme of ['light', 'dark']) {
    test(`${width} px, ${scheme}: the last admin, the question and axe`, async () => {
      const { context, page } = await open({ width, scheme });
      const ada = row(page, 'Ada Admin');
      await ada.getByText('The last admin stays.').waitFor();
      await ada.getByText('ada-admin, Admin, you', { exact: true }).waitFor();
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
  await row(page, 'Uma User').getByRole('button', { name: 'Change Uma User' }).click();
  await item(page, 'Uma User', 'Remove').click({ force: true });
  assert.equal(calls.length, 1);
  release();
  await page.locator('#users-status').getByText('Uma User is an admin now.').waitFor();
  await row(page, 'Uma User').and(page.locator('[aria-busy="false"]')).waitFor();
  await context.close();
});

// The next read of the people waits for `end`. `asked` settles when the page asks for it.
function heldList() {
  let asked, end, held = false;
  const wanted = new Promise((resolve) => { asked = resolve; });
  const gate = new Promise((resolve) => { end = resolve; });
  return { hold: () => { held = true; }, asked: wanted, end, list: () => { if (held) { asked(); return gate; } } };
}

for (const [what, start, target, said] of [
  ['a change of a person', (page) => press(page, 'Uma User', 'Make admin'), (page) => row(page, 'Uma User'), 'Uma User is an admin now.'],
  ['an answer to a request', (page) => page.locator('#ask-list').getByRole('button', { name: 'Add Nia New', exact: true }).click(), (page) => asks(page).filter({ hasText: 'Nia New' }), 'Nia New can use Tatl now.'],
]) {
  test(`${what}: the page says that it is done only when the row takes a press again`, async () => {
    const held = heldList();
    const { context, page } = await open({ requests: TWO(), list: held.list });
    held.hold();
    await start(page);
    await held.asked;
    assert.equal(await target(page).getAttribute('aria-busy'), 'true');
    assert.equal(await page.textContent('#users-status'), '');
    held.end();
    await page.locator('#users-status').getByText(said).waitFor();
    assert.equal(await page.locator('li[aria-busy="true"]').count(), 0);
    await context.close();
  });
}

test('a change with no new list after it: the page says both, and the row takes a press', async () => {
  let fails = false;
  const { context, page, calls } = await open({ list: () => (fails ? 'none' : null) });
  fails = true;
  await press(page, 'Uma User', 'Make admin');
  await page.locator('#users-status').getByText('Uma User is an admin now.').waitFor();
  await page.locator('#list-error').getByText('Could not load the people. Load the page again.').waitFor();
  await row(page, 'Uma User').and(page.locator('[aria-busy="false"]')).waitFor();
  await press(page, 'Uma User', 'Make admin');
  await until(() => assert.equal(calls.length, 2));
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
  await row(page, 'Rex Removed').and(page.locator('.removed')).waitFor();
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
  await question.getByRole('button', { name: 'Delete it all: Rex Removed' }).click();
  await row(page, 'Rex Removed').getByText('Working…').waitFor();
  const cancel = question.getByRole('button', { name: 'Keep: Rex Removed' });
  await cancel.click({ force: true });
  assert.equal(await question.count(), 1, 'Keep keeps the question');
  await cancel.press('Escape');
  assert.equal(await question.count(), 1, 'Escape keeps the question');
  release();
  await page.locator('#users-status').getByText('The data of Rex Removed is gone.').waitFor();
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
      await page.locator('.user-question').getByRole('button', { name: `Delete it all: ${name}` }).click();
    }
    await page.locator('#users-status').getByText(`${name} is not in the list any more.`).waitFor();
    await row(page, name).waitFor({ state: 'detached' });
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

  await tabTo('Change Uma User');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  assert.equal(await item(page, 'Uma User', 'Make admin').isVisible(), false, 'Escape closes the menu');
  assert.equal(await focused(), 'Change Uma User');
  await page.keyboard.press('Enter');
  await tabTo('Make admin: Uma User');
  await page.keyboard.press('Enter');
  await page.locator('#users-status').getByText('Uma User is an admin now.').waitFor();
  await row(page, 'Uma User').and(page.locator('[aria-busy="false"]')).waitFor();
  assert.equal(await focused(), 'Change Uma User', 'the focus stays in the row');

  await tabTo('Clear data: Rex Removed');
  await page.keyboard.press('Enter');
  assert.equal(await focused(), 'Keep: Rex Removed', 'a second Enter does not delete');
  await page.keyboard.press('Escape');
  assert.equal(await focused(), 'Clear data: Rex Removed');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.locator('#users-status').getByText('The data of Rex Removed is gone.').waitFor();
  assert.deepEqual(calls.map((c) => c[0]), ['POST', 'PATCH', 'DELETE']);
  await context.close();
});

const asks = (page) => page.locator('#ask-list .ask');
const badge = (page) => page.locator('details.profile .badge');
const mood = (page) => page.evaluate(async () => (await import('/lib/light.js')).state().mood);
const TWO = () => [ASK('7', 'nia-new', 'Nia New'), ASK('8', 'bram-baker', 'Bram Baker')];

for (const width of [1440, 390]) {
  test(`${width} px: a request is added and another refused, and the badge follows`, async () => {
    const { context, page, state } = await open({ width, requests: TWO() });
    await badge(page).getByText('2').waitFor();
    await page.getByRole('heading', { name: 'Asks for access' }).waitFor();
    assert.match(await asks(page).first().innerText(), /nia-new, Asked /);
    assert.ok((await page.locator('#ask-list').boundingBox()).y < (await page.locator('#add-form').boundingBox()).y, 'the requests come first');
    await until(async () => assert.equal(await mood(page), 'ask'));
    assert.ok(await page.evaluate(async () => (await import('/lib/light.js')).state().seat.matches('#ask-list .ask-seat')), 'she sits at the request');

    await page.locator('#ask-list').getByRole('button', { name: 'Add Nia New', exact: true }).click();
    await page.locator('#users-status').getByText('Nia New can use Tatl now.').waitFor();
    await badge(page).getByText('1').waitFor();
    await row(page, 'Nia New').waitFor();
    await page.locator('#ask-list').getByRole('button', { name: 'Do not add Bram Baker' }).click();
    await page.locator('#users-status').getByText('Bram Baker is not added.').waitFor();
    await badge(page).waitFor({ state: 'hidden' });
    await page.locator('#asks').waitFor({ state: 'hidden' });
    assert.equal(await row(page, 'Bram Baker').count(), 0);
    assert.deepEqual(state.answers, [['github/7', { add: true }], ['github/8', { add: false }]]);
    await until(async () => assert.equal(await mood(page), 'rest'));
    await context.close();
  });

  for (const scheme of ['light', 'dark']) {
    test(`${width} px, ${scheme}: the frame of Settings with a request, axe and no sideways scroll`, async () => {
      const { context, page } = await open({ width, scheme, requests: TWO().slice(0, 1) });
      await asks(page).first().waitFor();
      assert.equal(await page.textContent('#title'), 'Users');
      const nav = page.getByRole('navigation', { name: 'Settings' });
      if (width === 390) {
        assert.equal(await nav.isVisible(), false);
        assert.equal(await page.getAttribute('a.backlink', 'href'), '/settings.html');
      } else {
        assert.equal(await nav.getByRole('link', { name: 'Users' }).getAttribute('aria-current'), 'page');
        assert.equal(await nav.getByRole('link', { name: 'People' }).getAttribute('href'), '/settings.html#people');
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
      await axe(page);
      await shot(page, `users-request-${width}-${scheme}`);
      await context.close();
    });
  }
}

test('a request that another admin answered first: the page says it and drops the request', async () => {
  const { context, page } = await open({
    requests: TWO(),
    reply: (state, id) => {
      state.requests = state.requests.filter((r) => r.id !== id);
      return { status: 404 };
    },
  });
  await page.locator('#ask-list').getByRole('button', { name: 'Add Nia New', exact: true }).click();
  await page.locator('#users-status').getByText('Nia New is not in the list any more.').waitFor();
  await badge(page).getByText('1').waitFor();
  assert.equal(await asks(page).count(), 1);
  assert.equal(await page.locator('#ask-list').getByRole('alert').count(), 0);
  await context.close();
});

for (const [what, reply, text] of [
  ['a refusal with a reason', { status: 409, json: { reason: 'busy' } }, 'Another change for this person is running. Try again in a moment.'],
  ['no answer', 'none', 'That did not work. Try again.'],
]) {
  test(`a request with ${what}: the row says why and can be used again`, async () => {
    let fails = true;
    const { context, page, state } = await open({ requests: TWO(), reply: () => (fails ? reply : null) });
    const nia = asks(page).filter({ hasText: 'Nia New' });
    const add = nia.getByRole('button', { name: 'Add Nia New', exact: true });
    await add.click();
    await nia.getByRole('alert').getByText(text).waitFor();
    await nia.and(page.locator('[aria-busy="false"]')).waitFor();
    assert.equal(await add.getAttribute('aria-disabled'), null);
    fails = false;
    await add.click();
    await page.locator('#users-status').getByText('Nia New can use Tatl now.').waitFor();
    assert.equal(state.answers.length, 2);
    await context.close();
  });
}

for (const [button, said, next] of [
  ['Add Nia New', 'Nia New can use Tatl now.', 'Change Nia New'],
  ['Do not add Nia New', 'Nia New is not added.', 'login'],
]) {
  test(`keyboard, ${button}: the focus does not go to the next request`, async () => {
    const { context, page, state } = await open({ requests: TWO() });
    const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.id);
    await page.locator('#ask-list').getByRole('button', { name: button, exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.locator('#users-status').getByText(said).waitFor();
    await asks(page).filter({ hasText: 'Nia New' }).waitFor({ state: 'detached' });
    assert.equal(await focused(), next);
    await page.keyboard.press('Enter');
    assert.equal(state.answers.length, 1, 'a second Enter answers nobody');
    await context.close();
  });
}

test('the progress text of Add stays while the server takes long', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { context, page } = await open({ answer: () => gate });
  await page.clock.install();
  await page.fill('#login', 'nia-new');
  await page.locator('#add').click();
  await page.clock.runFor(10_000);
  assert.equal(await page.textContent('#users-status'), 'Adding…');
  release();
  await page.locator('#users-status').getByText('Nia New can use Tatl now.').waitFor();
  await page.clock.runFor(10_000);
  assert.equal(await page.textContent('#users-status'), '', 'a final message goes');
  await context.close();
});

test('a request that is answered in the profile menu leaves the page too', async () => {
  const { context, page } = await open({ requests: TWO() });
  await asks(page).nth(1).waitFor();
  await page.locator('details.profile > summary').click();
  await page.locator('.requests').getByRole('button', { name: 'Add Nia New', exact: true }).click();
  await row(page, 'Nia New').waitFor();
  assert.equal(await asks(page).count(), 1);
  await context.close();
});

test('the menu gives the last admin no Remove: a second admin ends that', async () => {
  const { context, page } = await open();
  assert.equal(await row(page, 'Ada Admin').getByRole('button').count(), 0);
  await press(page, 'Uma User', 'Make admin');
  await offers(page, 'Ada Admin', 'Remove');
  await context.close();
});

test('the titles of the parts are serif titles with their count at the right edge', async () => {
  const { context, page } = await open({ width: 390, requests: [ASK('4', 'nia', 'Nia New')] });
  const titles = page.locator('#users .user-part h2');
  await titles.nth(2).waitFor();
  const got = await titles.evaluateAll((els) => els.map((h) => {
    const style = getComputedStyle(h), count = h.lastElementChild.getBoundingClientRect();
    return [h.textContent, /serif|Palatino/.test(style.fontFamily), style.fontSize, Math.abs(h.getBoundingClientRect().right - count.right) < 1];
  }));
  assert.deepEqual(got, [['Asks for access 1', true, '21px', true], ['Can come in 2', true, '21px', true], ['Removed 1', true, '21px', true]]);
  await context.close();
});

test('with two requests only the first Add is the filled button', async () => {
  const { context, page } = await open({ requests: [ASK('7', 'joost', 'Joost'), ASK('8', 'nia', 'Nia')] });
  const add = page.locator('#ask-list .primary');
  await add.nth(1).waitFor();
  assert.deepEqual(await add.evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundImage !== 'none')), [true, false]);
  await context.close();
});
