// Run: node web/e2e/label-fit.e2e.mjs. Every page at many widths: no short label breaks or is cut off, and no page scrolls sideways.
// E2E_SHOTS=<dir> saves the work line at step 2, on the page and in the work area.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';
import { open as openSettings, ADMIN } from './settings-open.mjs';

const WIDTHS = [320, 360, 390, 480, 600, 700, 760, 820, 1024, 1280, 1440];
const PANE_WIDTHS = WIDTHS.filter((w) => w >= 1024); // below this there is no work area

const REC = {
  fileName: 'sync.m4a', contentType: 'audio/mp4', sizeBytes: 1024, title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z', uploadedAt: '2026-12-01T10:05:00Z',
  attendees: ['Mara', 'Bram'], tags: ['weekly', 'planning'], locales: 'nl-NL,en-US', typeId: 't1', artifacts: {},
};
const DONE = { state: 'Done', namedTranscript: true, speakersDone: true, outputHtml: 'none', artifacts: { raw: true, corrected: true, output: true } };
const RECORDS = Object.entries({
  step1: { state: 'Uploaded' }, step2: { state: 'Transcribing' }, step3: { state: 'Correcting' }, step5: { state: 'Writing' },
  who: { state: 'AwaitingSpeakers' }, ask: { state: 'AwaitingAnswers', questionCount: 2 }, type: { state: 'AwaitingType' }, details: { state: 'AwaitingDetails' },
  done: DONE, told: { ...DONE, processedAt: '2026-12-02T10:00:00Z' },
  failed: { state: 'Failed', failureReason: 'speech-auth' }, token: { state: 'BlockedAuth', failureReason: 'claude-not-configured' }, paused: { state: 'BlockedQuota', failureReason: 'claude-quota' },
}).map(([id, over]) => ({ ...REC, id, ...over }));
const TYPES = [{ id: 't1', name: 'Meeting', instructions: 'A short summary first.' }, { id: 't2', name: 'Interview', instructions: 'Questions asked.' }];
const QUESTIONS = { questions: [{ text: 'Who owns the task?', kind: 'material', changes: 'owner', why: 'Nobody said who.', lines: [2], options: ['Mara', 'Bram'], context: [{ line: 1, text: 'Mara: hello' }, { line: 2, text: 'Bram: world' }] }, { text: 'What is the budget?', context: [] }] };
const SPEAKERS = { attendees: ['Mara', 'Bram'], asking: null, labels: [{ label: 'Guest-1', proposal: { attendee: 'Mara', reason: 'Greets the team' }, saved: null, hasMore: true, excerpts: [{ label: 'Guest-1', line: 2, context: [{ line: 2, label: 'Guest-1', text: 'hello all' }] }] }] };
const CORRECTIONS = {
  canEdit: true, skipped: [],
  changes: [{ line: 1, before: 'The exsport is ready.', after: 'The export is ready.', claudeAfter: 'The export is ready.', edit: null }],
  doubts: [{ heard: 'Munday', likely: 'Monday', lines: [{ line: 2, before: 'See you Munday.', after: 'See you Munday.', edit: null, state: 'open' }] }],
};
const TEXT = 'Mara: The export is ready.\nBram: See you Munday.\n';

async function signedIn(width, { records = RECORDS, me } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 }));
  if (me) await page.route('**/api/me', (route) => route.fulfill({ json: me }));
  await page.route('**/api/types', (route) => route.fulfill({ json: TYPES }));
  await page.route(/\/api\/recordings(\/.*)?(\?.*)?$/, (route) => {
    const [, , , id, part] = new URL(route.request().url()).pathname.split('/');
    if (!id) return route.fulfill({ json: records });
    if (part === 'questions') return route.fulfill({ json: QUESTIONS });
    if (part === 'speakers') return route.fulfill({ json: SPEAKERS });
    if (part === 'corrections') return route.fulfill({ json: CORRECTIONS });
    if (part === 'output-view') return route.fulfill({ contentType: 'text/html', body: '<h2>Decisions</h2><p>The first region goes live in January.</p>' });
    if (part === 'artifacts') return route.fulfill({ contentType: 'text/plain', body: TEXT });
    if (part) return route.fulfill({ status: 404 });
    return route.fulfill({ json: records.find((r) => r.id === id) });
  });
  return { context, page };
}

// Runs in the page. A label has at most 4 words, or is a step name of the work line.
function faultsOfPage() {
  const LABELS = 'button, .btn, .gate-button, summary, [role=tab], [role=menuitem], .tab, .fchip, .chip, .chip-btn, .seg > *, .menu a, .set-nav a, .backlink, label, legend, .steps .label, .step-now, .state, .conn-state, .status-label, a';
  const STEP = '.steps .label, .step-now';
  const USER = '.row-title, .row-meta, .meta-text, #paneTitle, .top-title, .fchip .name, .carried, .answer-in, .set-link[href="#types"] .set-value'; // text of the owner: an ellipsis is fine
  const RUNNING = '.row-title, .type-first, .q-head, .q-lines';
  const SWIPE = '.swipe .track'; // its actions wait at the side until the pointer or a swipe brings them
  const faults = [];
  const short = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 60);
  const shown = (el) => {
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
    for (let e = el; e && e !== document.body; e = e.parentElement) {
      if (e.classList.contains('vh') || getComputedStyle(e).clipPath === 'inset(50%)') return false;
    }
    return true;
  };
  const textNodes = (el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.data.trim() && shown(walker.currentNode.parentElement)) nodes.push(walker.currentNode);
    return nodes;
  };
  const rectsOf = (node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0);
  };
  // Rects that overlap in height stand on one line, also with two sizes of text.
  const lines = (rects) => {
    let count = 0, bottom = -Infinity;
    for (const r of [...rects].sort((a, b) => a.top - b.top)) {
      if (r.top + r.height / 2 > bottom) count++;
      bottom = Math.max(bottom, r.bottom);
    }
    return count;
  };
  const hides = (style) => ['hidden', 'clip'].includes(style.overflowX);

  const labels = [...document.querySelectorAll(LABELS)].filter((el) => !el.matches('a.row, a:not([class])') || el.closest('.menu, nav, .files'));
  const seen = new Set();
  for (const label of labels) {
    if (label.closest(RUNNING) || !shown(label)) continue;
    // Words that stick out of the row of their control lie over the neighbour or off the screen.
    const row = label.parentElement, style = getComputedStyle(label);
    if (['static', 'relative'].includes(style.position) && style.display !== 'inline' && getComputedStyle(row).display !== 'contents' && !['auto', 'scroll'].includes(getComputedStyle(row).overflowX)) {
      const room = row.getBoundingClientRect();
      if (textNodes(label).flatMap(rectsOf).some((r) => r.left < room.left - 1 || r.right > room.right + 1)) faults.push(`"${short(label.textContent)}" runs out of its row`);
    }
    // The text of each box in the label: a name and the value under it are two texts, not one broken label.
    const boxes = new Map();
    for (const node of textNodes(label)) {
      if (seen.has(node) || node.parentElement.closest(RUNNING)) continue;
      seen.add(node);
      let box = node.parentElement;
      while (box !== label && ['inline', 'contents'].includes(getComputedStyle(box).display)) box = box.parentElement;
      boxes.set(box, [...(boxes.get(box) ?? []), node]);
    }
    for (const [box, nodes] of boxes) {
      const text = short(nodes.map((n) => n.data).join(''));
      const rects = nodes.flatMap(rectsOf);
      const step = box.closest(STEP);
      if ((step || text.split(' ').length <= 4) && lines(rects) > 1) faults.push(`"${text}" stands on ${lines(rects)} lines`);
      const own = label.getBoundingClientRect();
      if (getComputedStyle(label).display !== 'inline' && rects.some((r) => r.left < own.left - 1 || r.right > own.right + 1)) faults.push(`"${text}" runs out of its box`);
      // Only an ancestor that holds the box clips it: a fixed or absolute box escapes the ones in between.
      const holder = (e) => ({ fixed: e.offsetParent, absolute: e.offsetParent }[getComputedStyle(e).position] ?? (getComputedStyle(e).position === 'fixed' ? null : e.parentElement));
      for (let e = box; e && e !== document.body; e = holder(e)) {
        const style = getComputedStyle(e);
        if (['auto', 'scroll'].includes(style.overflowX)) break; // the reader can scroll to it
        if (!hides(style) || (e.matches(USER) && style.textOverflow === 'ellipsis' && !box.closest('.state'))) continue;
        const clip = e.getBoundingClientRect();
        if (rects.some((r) => r.left < clip.left - 1 || r.right > clip.right + 1)) faults.push(`"${text}" is cut off`);
      }
    }
  }
  for (const el of document.body.querySelectorAll('*')) {
    const style = getComputedStyle(el);
    if (!hides(style) || el.scrollWidth <= el.clientWidth + 1 || !shown(el) || !textNodes(el).length) continue;
    if (el.matches(SWIPE) || (el.matches(USER) && style.textOverflow === 'ellipsis')) continue;
    faults.push(`"${short(el.textContent)}" is cut off (${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} px in ${el.clientWidth} px)`);
  }
  const wide = document.documentElement.scrollWidth;
  if (wide > document.documentElement.clientWidth) faults.push(`the page scrolls sideways (${wide} px)`);
  return [...new Set(faults)];
}

async function faultsAt(page, name, width, shows) {
  await page.setViewportSize({ width, height: 900 });
  // A state that the new width closed would pass with nothing to check.
  await page.locator(shows).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 5000 })
    .catch(() => assert.fail(`${name} at ${width} px does not show ${shows}`));
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  return (await page.evaluate(faultsOfPage)).map((fault) => `${name} at ${width} px: ${fault}`);
}

const rows = '#recordings li';
const home = async (width, options) => {
  const view = await signedIn(width, options);
  await view.page.goto(`${base}/?open=none`);
  await view.page.locator(rows).first().waitFor({ state: 'attached' });
  return view;
};
const pill = (name) => async () => {
  const view = await home(390);
  await view.page.locator(`[data-pill=${name}]`).click();
  return view;
};
const recording = (id, tab, edit) => async (width, pane) => {
  const view = await signedIn(width);
  await view.page.goto(pane ? `${base}/?open=${id}` : `${base}/recording.html?id=${id}`);
  if (tab) await view.page.getByRole('tab', { name: tab }).click();
  if (edit) await view.page.getByRole('button', { name: 'Edit', exact: true }).click();
  return view;
};
const files = [1, 2].map((n) => ({ name: `Meeting ${n}.m4a`, mimeType: 'audio/mp4', buffer: Buffer.alloc(2048 * n, 1) }));
const adding = (width) => async () => {
  const view = await home(width);
  await view.page.setInputFiles('#pick', files);
  await view.page.locator('.sheet-row').nth(1).waitFor();
  return view;
};
const settings = (hash, ready, width = 1440) => async () => openSettings({ viewport: { width, height: 900 }, hash, me: ADMIN, ready, requests: [{ provider: 'github', id: '7', login: 'nia', name: 'Nia New', date: '2026-12-01T10:00:00Z' }] });
const signIn = async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/`);
  return { context, page };
};
const noAccess = async () => {
  const view = await signedIn(390);
  await view.page.route('**/api/recordings', (route) => route.fulfill({ status: 403 }));
  await view.page.goto(`${base}/`);
  return view;
};

// name, how to open it, what must show at each width, the widths.
const RECORDING = [
  ['step 1', recording('step1'), '#steps li.now'],
  ['step 2', recording('step2'), '#steps li.now'],
  ['step 3', recording('step3'), '#steps li.now'],
  ['step 4, who is who', recording('who'), '.who-page'],
  ['step 5', recording('step5'), '#steps li.now'],
  ['questions', recording('ask'), '.q-card'],
  ['the choice of a type', recording('type'), '.type-row'],
  ['the details first', recording('details'), '.rec-details'],
  ['reading', recording('done'), '#outputText h2'],
  ['editing', recording('done', 'What was said', true), '.edit-box'],
  ['word for word', recording('done', 'Word for word'), '.wl'],
  ['details', recording('done', 'Details'), '.rec-details'],
  ['a failure', recording('failed'), '#haltTitle'],
  ['no token', recording('token'), '#haltTitle'],
  ['paused', recording('paused'), '#haltTitle'],
];
const STATES = [
  ['home, open', pill('open'), rows],
  ['home, needs you', pill('needs'), rows],
  ['home, processed', pill('processed'), rows],
  ['home, all', pill('all'), rows],
  ['home, more filters', async () => { const view = await home(390); await view.page.locator('#filterButton').click(); return view; }, '#filtersBody'],
  ['home, a selection', async () => { const view = await home(390); await view.page.getByRole('button', { name: 'Select Weekly sync' }).first().click(); return view; }, '#bulkBar'],
  ['the profile menu', async () => { const view = await home(390, { me: ADMIN }); await view.page.locator('details.profile > summary').click(); return view; }, 'details.profile .menu'],
  ['adding files', adding(800), '.sheet-row'],
  ['adding files in the work area', adding(1440), '#pane .sheet-row', PANE_WIDTHS],
  ...RECORDING.map(([name, open, shows]) => [name, (width) => open(width, false), shows]),
  ...RECORDING.map(([name, open, shows]) => [`${name} in the work area`, (width) => open(width, true), `#pane ${shows}`, PANE_WIDTHS]),
  ['the list of Settings', settings('', '#sections a', 390), '#sections a', WIDTHS.filter((w) => w < 700)],
  ['Settings, connections', settings('#connections', '#speech'), '#speech'],
  ['Settings, care', settings('#care', '#steps .set-step'), '#steps .set-step'],
  ['Settings, types', settings('#types', '#types .type-row'), '#types .type-row'],
  ['Settings, one type', settings('#types/t1', '#types .set-type'), '#types .set-type'],
  ['Settings, people', settings('#people', '#people .set-chip'), '#people .set-chip'],
  ['Settings, tags', settings('#tags', '#tags .set-chip'), '#tags .set-chip'],
  ['Settings, users', settings('#users', '#user-list .user'), '#user-list .user'],
  ['Users', async () => { const view = await settings('#users', '#user-list .user')(); await view.page.goto(`${base}/users.html`); return view; }, '.user'],
  ['sign-in', signIn, '#signin'],
  ['no access', noAccess, '#noAccess'],
];

test('every short label stands on one line and whole, and no page scrolls sideways, at every width', async () => {
  const faults = [];
  for (const [name, open, shows, widths = WIDTHS] of STATES) {
    const { context, page } = await open(widths[0]);
    for (const width of widths) faults.push(...await faultsAt(page, name, width, shows));
    await context.close();
  }
  assert.deepEqual(faults, [], faults.join('\n'));
});

// The proof that the test sees a fault: five step names side by side do not fit on a phone.
test('five step names forced side by side at 390 px are a fault', async () => {
  const { context, page } = await recording('step2')(390, false);
  await page.locator('#steps li.now').waitFor();
  // Through the DOM: the content security policy refuses a style sheet of the test.
  await page.locator('.status .steps .label').evaluateAll((labels) => labels.forEach((l) => Object.assign(l.style, { position: 'static', width: 'auto', height: 'auto', overflow: 'visible', clipPath: 'none', whiteSpace: 'normal' })));
  const faults = await faultsAt(page, 'step 2', 390, '#steps li.now');
  assert.ok(faults.some((f) => /^step 2 at 390 px: "Write it down" stands on [2-9] lines$/.test(f)), faults.join('\n'));
  await context.close();
});

test('the work line at step 2, for the proof', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const colorScheme of ['light', 'dark']) {
    for (const [name, width, height, pane] of [['page-390', 390, 844, false], ['work-area-1024', 1024, 768, true]]) {
      const { context, page } = await recording('step2')(width, pane);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      await page.locator('#steps li.now').waitFor();
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/step2-${name}-${colorScheme}.png` });
      await context.close();
    }
  }
});
