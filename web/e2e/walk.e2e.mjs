// Run: node web/e2e/walk.e2e.mjs (also in npm run e2e). The whole walk of the owner with a fake pipeline (#459):
// add four files, name the voices, answer the questions, read, mark processed, then select, tag, delete and undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep } from './harness.mjs';

const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
const TITLES = ['Standup Monday', 'Planning', 'Retro Friday', 'Customer call'];
const files = TITLES.map((n) => ({ name: `${n}.m4a`, mimeType: 'audio/mp4', buffer: Buffer.alloc(4096, 1) }));
const at = (i) => `2026-12-0${i + 1}T10:05:00Z`;
const LABELS = [
  { label: 'Guest-1', proposal: { attendee: 'Mara', reason: 'Opens the meeting' }, saved: null, sample: null, excerpts: [{ label: 'Guest-1', line: 1, context: [{ line: 1, label: 'Guest-1', text: 'Welcome all' }] }], hasMore: false },
  { label: 'Guest-2', proposal: { attendee: 'Bram', reason: 'Talks about tests' }, saved: null, sample: null, excerpts: [{ label: 'Guest-2', line: 2, context: [{ line: 2, label: 'Guest-2', text: 'The tests pass' }] }], hasMore: false },
];
const QUESTIONS = { questions: [{ text: 'Who owns the budget?', kind: 'material', changes: 'owner', why: 'Nobody said who.', lines: [1], options: ['Mara', 'Bram'] }] };

// The fake pipeline: a state change happens only when the owner makes the call that moves the recording on.
function fakeServer(page) {
  const calls = [];
  const store = [];
  const find = (id) => store.find((r) => r.id === id);
  const json = (route, body, status = 200) => route.fulfill({ status, json: body });
  page.route('**/api/recordings', (route) => json(route, store.filter((r) => !r.gone)));
  page.route(/\/api\/recordings\/[^/?]+(\/.*)?$/, (route) => {
    const req = route.request();
    const [, id, rest = ''] = new URL(req.url()).pathname.match(/\/api\/recordings\/([^/]+)(\/.*)?$/);
    const r = find(id);
    const method = req.method();
    if (!r && (method === 'PATCH' || rest === '/confirm')) return route.fulfill({ status: method === 'PATCH' ? 200 : 204, json: method === 'PATCH' ? {} : undefined }); // the add sheet sends details and confirms before the recording is in the store
    if (!r) return json(route, {}, 404);
    if (rest === '' && method === 'GET') return json(route, r);
    if (rest === '' && method === 'DELETE') { calls.push(['DELETE', id]); r.gone = true; return route.fulfill({ status: 204, body: '' }); }
    if (rest === '' && method === 'PATCH') {
      const body = req.postDataJSON();
      calls.push(['PATCH', id, body]);
      if ('processed' in body) r.processedAt = body.processed ? at(9) : null;
      Object.assign(r, { ...body, processed: undefined });
      return json(route, r);
    }
    if (rest === '/speakers' && method === 'GET') return json(route, { attendees: r.attendees, asking: null, labels: LABELS });
    if (rest === '/speakers' && method === 'POST') { r.state = 'AwaitingAnswers'; return route.fulfill({ status: 200, body: '' }); }
    if (rest === '/questions') return json(route, QUESTIONS);
    if (rest === '/answers') { r.state = 'Done'; r.artifacts = { raw: true, corrected: true, output: true }; return route.fulfill({ status: 200, body: '' }); }
    if (rest === '/output-view') return route.fulfill({ body: '<h2>Decisions</h2><p>Mara owns the budget.</p>', contentType: 'text/html' });
    if (rest === '/corrections') return json(route, { changes: [], doubts: [], canEdit: true });
    if (rest.startsWith('/clips')) return route.fulfill({ status: 409, body: '' });
    if (rest.startsWith('/artifacts/')) return route.fulfill({ body: 'Mara: Welcome all\nBram: The tests pass\n', contentType: 'text/plain' });
    return route.fulfill({ status: 404, body: '' });
  });
  page.route('**/api/tags', (route) => json(route, { tags: [{ value: 'finance', count: 1 }] }));
  page.route('**/api/attendees', (route) => json(route, { attendees: [{ value: 'Mara', count: 3 }, { value: 'Bram', count: 2 }] }));
  page.route('**/api/types', (route) => json(route, [{ id: 't1', name: 'Minutes' }]));
  page.routeWebSocket('**/api/live', (ws) => ws.close());
  return { store, calls };
}

for (const [scheme, viewport] of [['light', { width: 1440, height: 900 }], ['dark', { width: 390, height: 844 }]]) {
  test(`the whole walk, ${scheme} at ${viewport.width} px`, async () => {
    const context = await browser.newContext({ viewport, colorScheme: scheme });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
    const { store, calls } = fakeServer(page);
    const sent = [];
    context.on('request', (r) => { if (r.method() === 'PATCH' && /^\/api\/recordings\/[^/]+$/.test(new URL(r.url()).pathname)) sent.push(r.postDataJSON()); });

    // 1. Add four files. Start all 4 sends one PATCH per file.
    await page.goto(`${base}/`);
    await page.locator('#add').waitFor();
    await shot(page, `walk-home-empty-${viewport.width}-${scheme}`);
    await page.setInputFiles('#pick', files);
    await page.locator('.sheet-row').nth(3).waitFor();
    await page.getByRole('button', { name: 'Start all 4' }).click();
    for (const deadline = Date.now() + 60000; sent.length < 4 && Date.now() < deadline; await sleep(250));
    await shot(page, `walk-added-${viewport.width}-${scheme}`);
    assert.ok(sent.length >= 4, `four PATCH calls, got ${sent.length} at ${page.url()}`);
    TITLES.forEach((t, i) => store.push({ id: `r${i + 1}`, title: t, state: i === 0 ? 'AwaitingSpeakers' : 'Done', recordedAt: at(i), uploadedAt: at(i), processedAt: null, attendees: ['Mara', 'Bram'], tags: [], locales: 'en-US', fileName: 'a.m4a', contentType: 'audio/mp4', sizeBytes: 10, typeId: 't1', namedTranscript: true, speakersDone: true, outputHtml: 'none', artifacts: { raw: true, corrected: true, output: i > 0 } }));

    // 2. Name the voices, 3. answer the question.
    await page.goto(`${base}/recording.html?id=r1`);
    await page.locator('.who-card').first().waitFor();
    await shot(page, `walk-who-${viewport.width}-${scheme}`);
    if (viewport.width < 700) await page.getByRole('button', { name: 'Next voice' }).click(); // a phone: Save is at the last voice
    await page.getByRole('button', { name: 'Use both guesses' }).click();
    await page.locator('.q-item').first().waitFor();
    await shot(page, `walk-questions-${viewport.width}-${scheme}`);
    await page.getByRole('button', { name: 'Mara', exact: true }).click();
    await page.getByRole('button', { name: 'Write the final version' }).click();

    // 4. Read it. The downloads and the page are there.
    await page.locator('#outputText h2').waitFor();
    assert.equal(await page.locator('#downloadOutput').isVisible(), true);
    const left = (id) => page.locator(id).evaluate((e) => Math.round(e.getBoundingClientRect().left));
    assert.equal(await left('#makeHtml'), await left('#downloadOutput'), 'the make-page button lines up with the links');
    await shot(page, `walk-read-${viewport.width}-${scheme}`);

    // 5. The list: select two, tag them, delete one with Undo, then let one delete go through.
    await page.goto(`${base}/`);
    await page.locator('#recordings li').nth(3).waitFor();
    await shot(page, `walk-list-${viewport.width}-${scheme}`);
    await page.getByRole('button', { name: 'Select Planning' }).click();
    await page.getByRole('button', { name: 'Select Retro Friday' }).click();
    await page.locator('#bulkTag').click();
    const field = page.getByRole('textbox', { name: 'New tag' });
    await field.fill('finance');
    await field.press('Enter');
    await page.getByRole('button', { name: 'Tag 2 recordings with finance' }).click();
    await page.locator('#status').getByText('Tagged 2 recordings.').waitFor();
    await page.getByRole('button', { name: 'Select Planning' }).click();
    await page.locator('#bulkDelete').click();
    await page.getByRole('button', { name: 'Delete it' }).click();
    await page.locator('#status').getByRole('button', { name: 'Undo' }).click();
    await page.locator('li[data-id=r2]').waitFor();
    await page.locator('#bulkDelete').click();
    await page.getByRole('button', { name: 'Delete it' }).click();
    await page.mouse.move(0, 0);
    await shot(page, `walk-deleting-${viewport.width}-${scheme}`);
    for (const deadline = Date.now() + 15000; !calls.some((c) => c[0] === 'DELETE') && Date.now() < deadline; await sleep(250));
    assert.deepEqual(calls.filter((c) => c[0] === 'DELETE').map((c) => c[1]), ['r2'], 'only the kept-delete went out, the undone one did not');
    assert.deepEqual(calls.filter((c) => c[0] === 'PATCH' && c[2].tags).map((c) => [c[1], c[2].tags]).sort(), [['r2', ['finance']], ['r3', ['finance']]]);
    assert.deepEqual(errors, []);
    await context.close();
  });
}
