import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import AxeBuilder from '@axe-core/playwright';
import { base, sleep, until } from './harness.mjs';
import { open, ADMIN, PHONE, RELEASE, link, hash, shot, visible } from './settings-open.mjs';

const NOW = new Date('2026-12-29T10:00:00Z');
const NEWER = { ...RELEASE, latest: '0.6.0', available: true, notesUrl: 'https://github.com/droosma/tatl/releases/tag/v0.6.0' };
const running = (step) => ({ ...NEWER, state: 'running', step, from: '0.5.0', to: '0.6.0' });
const DONE = { ...RELEASE, current: '0.6.0', latest: '0.6.0', state: 'done', from: '0.5.0', to: '0.6.0' };
const FAILED = { ...NEWER, state: 'failed', from: '0.5.0', to: '0.6.0', message: 'The checksum of <b>the release</b> is wrong.' };
const INSTALLING = 'I install it. Tatl is away for a moment.';
const QUESTION = 'Update to Tatl 0.6.0?';
function server(now, post = { status: 202, body: running(null) }) {
  const s = { now, post, gets: 0, posts: 0 };
  s.route = (route) => {
    const posted = route.request().method() === 'POST';
    s[posted ? 'posts' : 'gets']++;
    const answer = posted ? s.post : s.now;
    if (answer === 'never') return;
    if (answer === 'away') return route.abort();
    if (posted && answer.status === 202 && answer.body?.state) s.now = answer.body;
    return 'status' in answer ? route.fulfill({ status: answer.status, json: answer.body ?? {} }) : route.fulfill({ json: answer });
  };
  return s;
}

async function version(now, o = {}) {
  const s = server(now, o.post);
  const opened = await open({ me: ADMIN, hash: '#version', update: s.route, clock: NOW, ...o });
  return { ...opened, s, card: opened.page.locator('#version') };
}
const says = (page, text) => page.locator('#version-state').getByText(text, { exact: true }).waitFor();
const buttons = (page) => page.locator('#version button:visible').allTextContents();
const note = (page) => page.locator('#version-note');
const dialog = (page) => page.getByRole('dialog', { name: QUESTION });
const inCard = (page) => page.evaluate(() => !!document.activeElement.closest('#version'));
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const faults = async (page) => (await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id);
const startUpdate = async (page) => {
  await page.getByRole('button', { name: 'Update now' }).click();
  await dialog(page).getByRole('button', { name: 'Update', exact: true }).click();
};
const poll = async (page, s, ms = 3000) => {
  const before = s.gets;
  await page.clock.runFor(ms);
  await until(async () => assert.ok(s.gets > before, 'the page asks again'));
};

async function front(t, now) {
  const s = { now, post: 'never', gets: 0, posts: 0, open: 0 };
  const listener = http.createServer((req, res) => {
    if (req.url !== '/api/update') {
      const up = http.request(new URL(req.url, base), { method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      up.on('error', () => res.destroy());
      res.on('close', () => up.destroy());
      return req.pipe(up);
    }
    const posted = req.method === 'POST';
    s[posted ? 'posts' : 'gets']++;
    const answer = posted ? s.post : s.now;
    if (answer === 'never' || answer.endless) {
      s.open++;
      res.on('close', () => s.open--);
      if (answer !== 'never') res.writeHead(answer.endless, { 'Content-Type': 'application/json' }).write('{"supported":');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise((done) => listener.listen(0, '127.0.0.1', done));
  s.origin = `http://127.0.0.1:${listener.address().port}`;
  t.after(() => { listener.closeAllConnections(); listener.close(); });
  return s;
}
const passLimit = async (page) => {
  await page.clock.runFor(15_000);
  await sleep(100);
  await page.clock.runFor(3000);
  await sleep(100);
};

test('8 requests without an answer during an update are cancelled, and the page shows the end of the update', async (t) => {
  const s = await front(t, running('installing'));
  const { context, page } = await version(s.now, { origin: s.origin, update: null });
  t.after(() => context.close());
  await says(page, INSTALLING);
  s.now = 'never';
  await page.clock.runFor(3000);
  await sleep(100);
  for (let held = 0; held < 8; held++) await passLimit(page);
  s.now = DONE;
  await passLimit(page);
  await says(page, 'Tatl 0.6.0 runs now.');
  await until(async () => assert.equal(s.open, 0, 'no request stays open'));
});

test('an answer whose body never ends counts as no answer, and its request is cancelled', async (t) => {
  for (const status of [200, 401, 403]) {
    const s = await front(t, { endless: status });
    const { context, page } = await version(s.now, { origin: s.origin, update: null, viewport: PHONE });
    t.after(() => context.close());
    await until(async () => assert.ok(s.open > 0));
    await page.clock.runFor(15_000);
    await says(page, 'I could not read the version of Tatl.');
    assert.deepEqual(await buttons(page), ['Try again'], String(status));
    await until(async () => assert.equal(s.open, 0, `${status}`));
  }
});

test('a POST without a full answer is cancelled, and the page reads the state again', async (t) => {
  for (const post of ['never', { endless: 202 }]) {
    const s = await front(t, NEWER);
    s.post = post;
    const { context, page } = await version(s.now, { origin: s.origin, update: null });
    t.after(() => context.close());
    await says(page, 'Tatl 0.6.0 is ready.');
    await startUpdate(page);
    await until(async () => assert.equal(s.open, 1));
    const gets = s.gets;
    await page.clock.runFor(15_000);
    await until(async () => assert.equal(await note(page).textContent(), 'The update did not start.'));
    assert.equal(s.gets, gets + 1);
    await until(async () => assert.equal(s.open, 0, 'the POST is cancelled'));
  }
});

test('a person who is no admin has no row, and the page makes no call to /api/update', async () => {
  const { context, page, s } = await version(NEWER, { me: { ...ADMIN, role: 'User' }, ready: '#speech' });
  assert.equal(await link(page, 'Version').count(), 0);
  assert.equal(await page.locator('#version').count(), 0);
  assert.deepEqual(await visible(page), ['connections']);
  await page.clock.runFor(10_000);
  assert.equal(s.gets + s.posts, 0);
  await context.close();
});

test('the row of an admin stands after Users and has a mark only for a newer release', async () => {
  for (const [now, mark] of [[RELEASE, false], [NEWER, true]]) {
    const { context, page } = await version(now);
    const names = await page.$$eval('#sections a .set-label > span:first-child', (els) => els.map((e) => e.textContent));
    assert.deepEqual(names.slice(-2), ['Users', 'Version']);
    assert.equal(hash(page), '#version');
    await until(async () => assert.equal(await link(page, 'Version').locator('.set-dot').isVisible(), mark));
    await context.close();
  }
});

test('each answer of the table has its words and buttons', async () => {
  const cannot = 'This Tatl cannot update itself from here.';
  const rows = [
    [RELEASE, 'Tatl 0.5.0', 'This is the newest release.', []],
    [{ ...RELEASE, latest: null, notesUrl: null }, 'Tatl 0.5.0', 'I could not ask GitHub for a newer release. Try again later.', []],
    [NEWER, 'Tatl 0.5.0', 'Tatl 0.6.0 is ready.', ['Update now']],
    [{ ...RELEASE, supported: false, latest: null }, 'Tatl 0.5.0', cannot, []],
    [{ ...RELEASE, supported: false, latest: null, current: null }, '', cannot, []],
    [running('checking'), 'Tatl 0.5.0', 'I get Tatl 0.6.0 and check it.', []],
    [running('waiting'), 'Tatl 0.5.0', 'I finish the work that still runs. This can take 8 minutes.', []],
    [running('saving'), 'Tatl 0.5.0', 'I make a backup.', []],
    [running('installing'), 'Tatl 0.5.0', INSTALLING, []],
    [DONE, '', 'Tatl 0.6.0 runs now.', []],
    [FAILED, '', 'The update did not work. Tatl 0.5.0 still runs.', ['Update now']],
    [{ ...FAILED, latest: null, available: false }, '', 'The update did not work. Tatl 0.5.0 still runs.', []],
  ];
  for (const [now, title, line, want] of rows) {
    const { context, page, card } = await version(now);
    await says(page, line);
    assert.equal((await card.locator('strong').textContent()), title, line);
    assert.deepEqual(await buttons(page), want, line);
    const notes = card.getByRole('link', { name: 'What is new' });
    assert.equal(await notes.isVisible(), line === 'Tatl 0.6.0 is ready.', line);
    if (await notes.isVisible()) assert.deepEqual([await notes.getAttribute('href'), await notes.getAttribute('target'), await notes.getAttribute('rel')], [NEWER.notesUrl, '_blank', 'noopener']);
    if (now.state === 'failed') assert.equal(await card.locator('#version-detail').textContent(), FAILED.message, 'the text of the server is text');
    assert.equal(await page.locator('#version-state').getAttribute('role'), 'status');
    await context.close();
  }
});

test('the question: Not now and Escape start nothing, Update starts the update', async () => {
  const { context, page, s } = await version(NEWER);
  const update = page.getByRole('button', { name: 'Update now' });
  await update.click();
  assert.equal(await dialog(page).locator('p').textContent(), 'I first finish the work that still runs and make a backup. Then everybody has to wait about a minute.');
  await dialog(page).getByRole('button', { name: 'Not now' }).click();
  await dialog(page).waitFor({ state: 'detached' });
  await update.click();
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  assert.equal(s.posts, 0);
  await startUpdate(page);
  await says(page, 'I start the update.');
  assert.equal(s.posts, 1);
  assert.deepEqual(await buttons(page), []);
  await context.close();
});

test('from the click, through a time without answers, to "runs now"', async () => {
  const { context, page, s } = await version(NEWER);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    window.__asked = 0;
    ServiceWorkerRegistration.prototype.update = function () { window.__asked++; return Promise.resolve(); };
  });
  await startUpdate(page);
  await says(page, 'I start the update.');
  s.now = running('waiting');
  await poll(page, s);
  await says(page, 'I finish the work that still runs. This can take 8 minutes.');
  for (const gone of ['away', { status: 502 }, { status: 503 }, { status: 504 }, { status: 500 }, {}]) {
    s.now = running('saving');
    await poll(page, s);
    await says(page, 'I make a backup.');
    s.now = gone;
    await poll(page, s);
    await says(page, INSTALLING);
    assert.deepEqual(await buttons(page), [], JSON.stringify(gone));
  }
  s.now = DONE;
  await poll(page, s);
  await says(page, 'Tatl 0.6.0 runs now.');
  await until(async () => assert.equal(await page.evaluate(() => window.__asked) > 0, true, 'the page asks for its new version'));
  await until(async () => assert.equal(await link(page, 'Version').locator('.set-dot').isVisible(), false));
  assert.equal(await page.locator('.update-bar').count(), 0, 'no second reload button');
  const gets = s.gets;
  await page.clock.runFor(20_000);
  await sleep(200);
  assert.ok(s.gets - gets <= 1, 'a finished update is not asked again');
  await context.close();
});

test('an update that fails shows the reason and offers it again', async () => {
  const { context, page, s } = await version(running('saving'));
  await says(page, 'I make a backup.');
  s.now = FAILED;
  await poll(page, s);
  await says(page, 'The update did not work. Tatl 0.5.0 still runs.');
  await says(page, FAILED.message);
  assert.deepEqual(await buttons(page), ['Update now']);
  s.post = { status: 202, body: running('checking') };
  await startUpdate(page);
  await says(page, 'I get Tatl 0.6.0 and check it.');
  await context.close();
});

test('after 10 minutes without an answer the page gives up, and Try again asks once more', async () => {
  const { context, page, s } = await version(running('installing'));
  await says(page, INSTALLING);
  s.now = 'away';
  await poll(page, s);
  await poll(page, s, 9 * 60_000);
  await says(page, INSTALLING);
  assert.deepEqual(await buttons(page), []);
  await page.clock.fastForward('01:00');
  await says(page, 'Tatl does not come back. Look at it on the server.');
  assert.deepEqual(await buttons(page), ['Try again']);
  const gets = s.gets;
  await page.clock.runFor(30_000);
  assert.equal(s.gets, gets, 'it stops asking');
  await page.getByRole('button', { name: 'Try again' }).click();
  await says(page, INSTALLING);
  assert.equal(await inCard(page), true);
  s.now = DONE;
  await poll(page, s);
  await says(page, 'Tatl 0.6.0 runs now.');
  await context.close();
});

test('each refusal of the start shows its own end', async () => {
  const no = 'The update did not start.';
  const refused = (status, reason) => ({ status, body: reason ? { reason } : {} });
  const cases = [
    ['update-running', refused(409, 'update-running'), running('saving'), 'I make a backup.', ''],
    ['already-current', refused(409, 'already-current'), RELEASE, 'This is the newest release.', ''],
    ['not-supported', refused(503, 'not-supported'), { ...RELEASE, supported: false, latest: null }, 'This Tatl cannot update itself from here.', no],
    ['not-started', refused(503, 'not-started'), NEWER, 'Tatl 0.6.0 is ready.', no],
    ['an unknown answer', refused(500), NEWER, 'Tatl 0.6.0 is ready.', no],
    ['no answer', 'away', NEWER, 'Tatl 0.6.0 is ready.', no],
    ['no answer, yet it runs', 'away', running('checking'), 'I get Tatl 0.6.0 and check it.', ''],
    ['a time-out', 'never', NEWER, 'Tatl 0.6.0 is ready.', no],
    ['an answer without a view', { status: 202 }, running('checking'), 'I get Tatl 0.6.0 and check it.', ''],
  ];
  for (const [name, post, after, line, said] of cases) {
    const { context, page, s } = await version(NEWER, { post });
    await says(page, 'Tatl 0.6.0 is ready.');
    s.now = after;
    await startUpdate(page);
    if (post === 'never') {
      await until(async () => assert.equal(s.posts, 1));
      assert.equal(await page.getByRole('button', { name: 'Update now' }).getAttribute('aria-disabled'), 'true');
      await page.clock.runFor(15_000);
    }
    await says(page, line);
    await until(async () => assert.equal(await note(page).textContent(), said, name));
    assert.equal(s.posts, 1, name);
    assert.equal(await inCard(page), true, name);
    await context.close();
  }
});

test('a first read without a usable answer says so and offers Try again', async () => {
  for (const bad of ['away', 'never', { status: 500 }, { status: 503 }, {}]) {
    const { context, page, s } = await version(bad);
    if (bad === 'never') {
      await until(async () => assert.ok(s.gets > 0));
      await page.clock.runFor(15_000);
    }
    await says(page, 'I could not read the version of Tatl.');
    assert.deepEqual(await buttons(page), ['Try again'], JSON.stringify(bad));
    s.now = RELEASE;
    await page.getByRole('button', { name: 'Try again' }).click();
    await says(page, 'This is the newest release.');
    assert.equal(await inCard(page), true);
    await context.close();
  }
});

test('a server that waits its full time for GitHub still gets its answer on the page', async () => {
  let held;
  const { context, page } = await open({ me: ADMIN, hash: '#version', update: (route) => { held ??= route; }, clock: NOW });
  await until(async () => assert.ok(held, 'the page asks'));
  await page.clock.runFor(11_000);
  await held.fulfill({ json: { ...RELEASE, latest: null, notesUrl: null } });
  await says(page, 'I could not ask GitHub for a newer release. Try again later.');
  await context.close();
});

test('403: the role was taken away, so no button; 401 goes to the sign-in', async () => {
  const line = 'Only an admin can see the version and update Tatl.';
  const read = await version({ status: 403 });
  await says(read.page, line);
  assert.deepEqual(await buttons(read.page), []);
  await read.context.close();

  const post = await version(NEWER, { post: { status: 403 } });
  await startUpdate(post.page);
  await says(post.page, line);
  assert.deepEqual(await buttons(post.page), []);
  await post.context.close();

  for (const when of ['now', 'post']) {
    const { context, page, s } = await version(NEWER);
    await says(page, 'Tatl 0.6.0 is ready.');
    s[when] = { status: 401 };
    const loaded = page.waitForEvent('load');
    if (when === 'post') await startUpdate(page);
    else {
      await link(page, 'Tags').click();
      await link(page, 'Version').click();
    }
    await loaded;
    s[when] = RELEASE;
    await context.close();
  }
});

test('the page asks again only while the section is on screen', async () => {
  const { context, page, s } = await version(running('saving'));
  await says(page, 'I make a backup.');
  await link(page, 'Tags').click();
  await page.locator('#tags .set-chip').first().waitFor();
  await sleep(300);
  let gets = s.gets;
  await page.clock.runFor(20_000);
  await sleep(200);
  assert.equal(s.gets, gets, 'another section');
  await link(page, 'Version').click();
  await until(async () => assert.ok(s.gets > gets));
  await poll(page, s);
  const see = (state) => page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
  await see('hidden');
  await sleep(300);
  gets = s.gets;
  await page.clock.runFor(20_000);
  await sleep(200);
  assert.equal(s.gets, gets, 'a hidden page');
  s.now = DONE;
  await see('visible');
  await says(page, 'Tatl 0.6.0 runs now.');
  await context.close();
});

test('keyboard only: the question starts at Not now, and the focus stays in the section', async () => {
  const { context, page, s } = await version(NEWER);
  await page.getByRole('button', { name: 'Update now' }).focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Not now');
  await page.keyboard.press('Enter');
  await dialog(page).waitFor({ state: 'detached' });
  assert.equal(s.posts, 0);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await says(page, 'I start the update.');
  assert.equal(s.posts, 1);
  assert.equal(await inCard(page), true);
  await context.close();
});

test('390 px: the list says the release and that a newer one is ready', async () => {
  for (const [now, value] of [[RELEASE, 'Tatl 0.5.0'], [NEWER, 'Tatl 0.5.0, 0.6.0 is ready']]) {
    const { context, page } = await version(now, { viewport: PHONE, hash: '', ready: '#sections a' });
    await link(page, 'Version').getByText(value, { exact: true }).waitFor();
    assert.equal(await link(page, 'Version').locator('.set-dot').isVisible(), now.available);
    assert.ok(await sideways(page));
    assert.deepEqual(await faults(page), []);
    await context.close();
  }
});

test('390, 1024 and 1440 px, light and dark: axe passes, nothing scrolls sideways, one filled button', async () => {
  const states = [['ready', NEWER, 'Tatl 0.6.0 is ready.'], ['running', running('waiting'), 'I finish the work that still runs. This can take 8 minutes.'],
    ['done', DONE, 'Tatl 0.6.0 runs now.'], ['failed', FAILED, 'The update did not work. Tatl 0.5.0 still runs.']];
  for (const width of [390, 1024, 1440]) {
    for (const scheme of ['light', 'dark']) {
      for (const [name, now, line] of states) {
        const { context, page } = await version(now, { viewport: { width, height: 844 }, scheme });
        await says(page, line);
        await sleep(400);
        assert.ok(await sideways(page), `${name} ${width}`);
        assert.ok((await page.locator('#version .primary:visible').count()) <= 1);
        assert.deepEqual(await faults(page), [], `${name} ${width} ${scheme}`);
        await shot(page, `version-${name}-${width}-${scheme}`, false);
        if (name === 'ready') {
          await page.getByRole('button', { name: 'Update now' }).click();
          await dialog(page).waitFor();
          assert.deepEqual((await new AxeBuilder({ page }).include('dialog').analyze()).violations.map((v) => v.id), []);
          assert.ok(await sideways(page), `question ${width}`);
        }
        await context.close();
      }
    }
  }
});
