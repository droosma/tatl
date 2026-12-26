// Run: npm run e2e --prefix web. Phone layout (360x740) and axe-core on every page, light and dark.
// E2E_SHOTS=<dir> saves a screenshot per page and scheme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, until } from './harness.mjs';

const FAILED = {
  id: 'f1', fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, failureDetail: null, state: 'Failed', failureReason: 'speech-auth', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z',
  uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann', 'Bob', 'Carol'], tags: ['weekly', 'planning'], locales: 'nl-NL,en-US',
};

// Done, then the locales changed: the page offers "Transcribe again".
const OUTDATED = { ...FAILED, id: 'f2', state: 'Done', failureReason: null, locales: 'en-US', transcriptOutdated: true };

const WORKING = { ...FAILED, id: 'w1', state: 'Transcribing', failureReason: null };
const ASKING = { ...FAILED, id: 'a1', state: 'AwaitingAnswers', failureReason: null, artifacts: { output: false } };
const WAITING = { ...FAILED, id: 't1', state: 'AwaitingType', failureReason: null, artifacts: { output: false } };
const TYPES = [{ id: 'T1', name: 'Meeting', instructions: 'A short summary first.' }, { id: 'T2', name: 'Interview', instructions: 'Questions asked.' }];
const DONE = { ...FAILED, id: 'd1', state: 'Done', failureReason: null, artifacts: { raw: true, corrected: true, output: true } };
const QUESTIONS = { questions: [{ text: 'Who owns the task?', kind: 'material', changes: 'owner', why: 'Nobody said who.', lines: [2], context: [{ line: 1, text: 'Ann: hello' }, { line: 2, text: 'Bob: world' }] }, { text: 'What is the budget?', context: [] }] };
const SPEAKING = { ...ASKING, id: 'p1', state: 'AwaitingSpeakers', attendees: ['Ann', 'Bob'] };
const SPEAKERS = { attendees: ['Ann', 'Bob'], asking: null, labels: [{ label: 'Guest-1', proposal: { attendee: 'Ann', reason: 'Greets the team' }, saved: null, hasMore: true, excerpts: [{ label: 'Guest-1', line: 2, context: [{ line: 1, label: 'Bob', text: 'hi' }, { line: 2, label: 'Guest-1', text: 'hello all' }, { line: 3, label: 'Bob', text: 'welcome' }] }] }] };
const CORRECTIONS = { changes: [{ line: 3, before: 'Tatle', after: 'Tatl', claudeAfter: 'Tatl', edit: null }], skipped: [] };

const STEPS = [
  { step: 'correct', label: 'Fix obvious mistakes', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'speakers', label: 'Name the attendees', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'output', label: 'Write the output', enabled: true, model: 'sonnet', canSwitchOff: false },
];
const pages = [
  ['index', '/'],
  ['index-empty', '/'],
  ['recording-failed', '/recording.html?id=f1'],
  ['recording-outdated', '/recording.html?id=f2'],
  ['recording-working', '/recording.html?id=w1'],
  ['recording-questions', '/recording.html?id=a1'],
  ['recording-speakers', '/recording.html?id=p1'],
  ['recording-awaiting-type', '/recording.html?id=t1'],
  ['recording-done', '/recording.html?id=d1'],
  ['recording-confirm-delete', '/recording.html?id=d1'],
  ['add', '/add.html?local=none'],
  ['settings', '/settings.html'],
  ['settings-connections', '/settings.html#connections'],
  ['settings-care', '/settings.html#care'],
  ['settings-types', '/settings.html#types'],
];

for (const scheme of ['light', 'dark']) {
  for (const [name, path] of pages) {
    test(`${name} fits a phone and passes axe in ${scheme} mode`, async () => {
      const context = await browser.newContext({ viewport: { width: 360, height: 740 }, colorScheme: scheme });
      const page = await context.newPage();
      await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
      await page.route('**/api/recordings/f1', (route) => route.fulfill({ json: FAILED }));
      await page.route('**/api/recordings/f2', (route) => route.fulfill({ json: OUTDATED }));
      await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: WORKING }));
      await page.route('**/api/recordings/a1', (route) => route.fulfill({ json: ASKING }));
      await page.route('**/api/recordings/p1', (route) => route.fulfill({ json: SPEAKING }));
      await page.route('**/api/recordings/p1/speakers', (route) => route.fulfill({ json: SPEAKERS }));
      await page.route('**/api/types', (route) => route.fulfill({ json: TYPES }));
      await page.route('**/api/recordings/t1', (route) => route.fulfill({ json: WAITING }));
      await page.route('**/api/recordings/d1', (route) => route.fulfill({ json: DONE }));
      await page.route('**/api/recordings/a1/questions', (route) => route.fulfill({ json: QUESTIONS }));
      await page.route('**/api/recordings/d1/corrections', (route) => route.fulfill({ json: CORRECTIONS }));
      const seeded = [FAILED, ...['AwaitingAnswers', 'Writing', 'Done'].map((state, i) => ({ ...FAILED, id: `s${i}`, state, title: `Recording ${state}` }))];
      if (name.startsWith('index')) await page.route('**/api/recordings', (route) => route.fulfill({ json: name === 'index' ? seeded : [] }));
      if (name.startsWith('settings')) {
        await page.route('**/api/settings/speech', (route) => route.fulfill({ json: { endpoint: 'https://x.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' } }));
        await page.route('**/api/settings/claude', (route) => route.fulfill({ json: { tokenLast4: '9876', model: 'haiku', expiresAbout: new Date(Date.now() + 5 * 864e5).toISOString() } }));
        await page.route('**/api/settings/steps', (route) => route.fulfill({ json: STEPS }));
      }
      await page.goto(base + path);
      const ready = { add: '.add-none', settings: '#sections .set-value:not(:empty)', 'settings-connections': '#speechRow.conn-state.tone-muted', 'settings-care': '#steps .set-step', 'settings-types': '#types .type-row' }[name];
      if (ready) await page.locator(ready).first().waitFor();
      if (name === 'recording-confirm-delete') { await page.getByRole('tab', { name: 'Details' }).click(); await page.getByRole('button', { name: 'Delete recording' }).click(); }
      await page.waitForFunction(() => document.getElementById('current')?.textContent !== 'Loading…' && (!document.getElementById('types') || document.querySelector('#types .card, form')) && (!document.getElementById('recording') || !!document.getElementById('state')?.textContent) && (!document.getElementById('recordings') || document.querySelector('#recordings li, #empty:not([hidden])')));
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${scheme}.png`, fullPage: true });

      if (name === 'recording-questions') {
        await page.locator('.ctx-line.ref').first().waitFor();
        const bar = await page.$eval('.q-lines', (e) => { const c = getComputedStyle(e); return { w: parseFloat(c.borderLeftWidth), color: c.borderLeftColor }; });
        assert.ok(bar.w > 0, 'gold bar width');
        assert.equal(bar.color, scheme === 'dark' ? 'rgb(255, 181, 46)' : 'rgb(245, 147, 0)');
        const sizes = await page.evaluate(() => ['.ctx-line.ref', '.ctx-line:not(.ref)'].map((s) => parseFloat(getComputedStyle(document.querySelector(s) ?? document.body).fontSize)));
        assert.ok(sizes[0] > 16, `the cited line is larger: ${sizes}`);
      }
      if (name === 'recording-awaiting-type') assert.equal(await page.textContent('#tattle'), 'Hey, listen!');
      if (name === 'recording-outdated') assert.equal(await page.textContent('#retry'), 'Transcribe again');
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), scheme === 'dark' ? 'rgb(17, 15, 40)' : 'rgb(242, 234, 218)');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360), 'horizontal scroll');
      const small = await page.$$eval('a, button', (els) => els.filter((e) => e.offsetParent).map((e) => ({ t: e.textContent.trim(), r: e.getBoundingClientRect() }))
        .filter(({ r }) => r.width < 44 || r.height < 44).map(({ t, r }) => `${t} ${r.width}x${r.height}`));
      assert.deepEqual(small, [], 'touch targets under 44px');
      // The add sheet names its file picker and its name field without a label element: one is hidden from all, one has aria-label.
      const named = name === 'add' ? '[aria-hidden="true"], [aria-label]' : ':not(*)';
      const unlabeled = await page.$$eval('input', (els, named) => els.filter((e) => !e.matches(named) && !document.querySelector(`label[for="${e.id}"]`)).map((e) => e.id), named);
      assert.deepEqual(unlabeled, [], 'inputs without label[for]');

      if (name === 'recording-failed') {
        const box = await page.evaluate(() => {
          const pick = (e) => { const c = getComputedStyle(e); return { appearance: c.appearance, height: e.getBoundingClientRect().height, border: c.borderTopColor, radius: c.borderTopLeftRadius }; };
          return { select: pick(document.getElementById('locales')), input: pick(document.getElementById('title')) };
        });
        assert.equal(box.select.appearance, 'none');
        assert.equal(box.select.height, box.input.height, 'select height');
        assert.equal(box.select.border, box.input.border, 'select border');
        assert.equal(box.select.radius, box.input.radius, 'select radius');
      }

      await page.locator('details.profile > summary').click(); // axe runs with the menu open
      // The menu fades in: axe must read the colors at the end, not through a half-transparent menu.
      await page.locator('details.profile .menu').evaluate((menu) => Promise.all(menu.getAnimations({ subtree: true }).map((a) => a.finished)));
      const { violations } = await new AxeBuilder({ page }).analyze();
      const bad = violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      console.log(`axe ${name} ${scheme}: ${violations.length} violations, ${bad.length} serious or critical`);
      assert.deepEqual(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), []);
      await context.close();
    });
  }
}

test('no element animates under reduced motion', async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.goto(`${base}/settings.html`);
  await page.waitForFunction(() => document.querySelector('.brand [data-home]'));
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
  assert.equal(running, 0);
  await context.close();
});

test('install: the manifest loads and every icon answers 200 image/png', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const manifest = await (await page.request.get(`${base}/manifest.webmanifest`)).json();
  const purposes = manifest.icons.map((i) => i.purpose);
  assert.ok(purposes.includes('maskable') && purposes.includes('any'));
  for (const icon of manifest.icons) {
    const response = await page.request.get(base + icon.src);
    assert.equal(response.status(), 200, icon.src);
    assert.equal(response.headers()['content-type'], 'image/png', icon.src);
  }
  await context.close();
});

test('index with the filters open passes axe at 1280 px', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [FAILED, { ...FAILED, id: 's1', state: 'Done', title: 'Recording Done' }] }));
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  await page.locator('#filterButton').click();
  await page.locator('#filtersBody').waitFor({ state: 'visible' });
  await page.evaluate(() => Promise.all(document.getElementById('filters').getAnimations().map((a) => a.finished))); // not in the middle of the fade
  const bad = (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact));
  assert.deepEqual(bad.map((v) => v.id), []);
  await context.close();
});

test('index at 390 px: no horizontal scroll, axe clean with the filters open, no slide under reduced motion', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [FAILED, { ...FAILED, id: 's1', state: 'Done', title: 'Recording Done' }] }));
  await page.goto(`${base}/`);
  await page.locator('#recordings li').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator('#filterButton').click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('filters')).transitionDuration), '0s');
  const bad = (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact));
  assert.deepEqual(bad.map((v) => v.id), []);
  await context.close();
});

for (const [width, drawer] of [[1280, false], [360, true]]) {
  test(`period buttons stay on one line at ${width} px`, async () => {
    const context = await browser.newContext({ viewport: { width, height: 800 }, colorScheme: drawer ? 'dark' : 'light' });
    const page = await context.newPage();
    await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
    await page.route('**/api/recordings', (route) => route.fulfill({ json: [FAILED] }));
    await page.goto(`${base}/`);
    await page.locator('#recordings li').first().waitFor();
    await page.locator('#filterButton').click(); // a sheet on a phone, a panel on a desktop
    const rows = await page.$$eval('#periodSet .seg button', (els) => els.map((e) => ({ t: e.textContent.trim(), clipped: e.scrollWidth > e.clientWidth, h: e.getBoundingClientRect().height })));
    assert.deepEqual(rows.map((r) => r.t), ['Any time', 'Day', 'Week', 'Month']);
    for (const r of rows) assert.ok(!r.clipped && r.h === 44, `${r.t} clipped=${r.clipped} h=${r.h}`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal scroll');
    if (process.env.E2E_SHOTS) {
      await page.locator('#periodSet [data-kind=week]').click();
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/period-${width}.png` });
    }
    await context.close();
  });
}

// For a wait that can fail on a busy machine: the failure tells what the page showed, the last answer and the console errors.
const watch = (page) => {
  const errors = [], open = new Set();
  let answer = 'none';
  const short = (url) => url.replace(base, '');
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => open.add(r));
  page.on('requestfinished', (r) => open.delete(r));
  page.on('requestfailed', (r) => { open.delete(r); errors.push(`${short(r.url())}: ${r.failure()?.errorText}`); });
  page.on('response', (r) => { if (/\/(api|\.auth)\//.test(r.url())) answer = `${r.status()} ${short(r.url())}`; });
  return async (locator, options) => {
    try {
      await locator.waitFor(options);
    } catch (error) {
      const shown = await page.evaluate(() => [document.body.className, document.querySelector('.rec-view')?.className, (document.getElementById('pipeline') ?? document.body).innerText.replace(/\s+/g, ' ').slice(0, 400)]).catch((e) => ['', '', e.message]);
      throw new Error([
        error.message, `#pipeline: ${shown[2]}`, `body "${shown[0]}", view "${shown[1]}"`, `last API answer: ${answer}`,
        `console errors: ${errors.join(' | ') || 'none'}`, `no answer yet: ${[...open].map((r) => short(r.url())).join(' ') || 'none'}`,
      ].join('\n'), { cause: error });
    }
  };
};
const STEP_NOW = '#pipeline.is-busy .steps li.now';
const signIn = async (colorScheme) => {
  const context = await browser.newContext({ viewport: { width: 800, height: 740 }, colorScheme });
  const page = await context.newPage();
  const shows = watch(page);
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  return { context, page, shows };
};

// The label of the current step stays readable: nothing blinks, at any width where it shows.
for (const scheme of ['light', 'dark']) {
  test(`the current step label stays readable and no animation runs without an end in ${scheme} mode`, async () => {
    const { context, page, shows } = await signIn(scheme);
    // E2E_CPU=<rate> slows the processor of the page, to show that the waits hold on a busy machine.
    if (process.env.E2E_CPU) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.E2E_CPU) });
    for (const state of ['Transcribing', 'Correcting', 'Writing']) {
      await page.route('**/api/recordings/w1', (route) => route.fulfill({ json: { ...WORKING, state } }));
      await page.goto(`${base}/recording.html?id=w1`);
      await shows(page.locator(STEP_NOW));
      assert.equal(await page.evaluate(() => document.getAnimations().filter((a) => a.effect.getTiming().iterations === Infinity).length), 0, state);
      const { violations } = await new AxeBuilder({ page }).include('#pipeline').withRules(['color-contrast']).analyze();
      assert.deepEqual(violations.map((v) => v.id), [], state);
    }
    await context.close();
  });
}

test('a late first answer and a state message before it both end with the steps on the page', async () => {
  const { context, page, shows } = await signIn('light');
  const held = [];
  let asked = 0, live;
  const listening = new Promise((resolve) => { live = resolve; });
  await page.routeWebSocket('**/api/live', (socket) => live(socket));
  await page.route('**/api/recordings/w1', (route) => {
    if (asked++ === 0) held.push(route);
    else return route.fulfill({ json: WORKING });
  });
  await page.goto(`${base}/recording.html?id=w1`);
  (await listening).send(JSON.stringify({ type: 'state', id: 'w1' }));
  await until(() => assert.equal(asked, 2, 'the message asks for the state'));
  assert.equal(await page.locator(STEP_NOW).isVisible(), false, 'the view waits for its first answer');
  await held[0].fulfill({ json: WORKING });
  await shows(page.locator(STEP_NOW));
  await context.close();
});

test('a wait that fails tells what the page showed', async () => {
  const { context, page, shows } = await signIn('light');
  await page.route('**/api/recordings/w1', (route) => route.fulfill({ status: 500 }));
  await page.goto(`${base}/recording.html?id=w1`);
  await page.getByText('The recording did not load.').waitFor();
  await assert.rejects(shows(page.locator(STEP_NOW), { timeout: 500 }), (error) => {
    assert.match(error.message, /#pipeline: /);
    assert.match(error.message, /last API answer: \d{3} \/(api|\.auth)\//);
    assert.match(error.message, /console errors: .*500/);
    return true;
  });
  await context.close();
});
