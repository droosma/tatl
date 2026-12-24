// Run: node web/e2e/settings.e2e.mjs. The Settings page: the list of sections, connections, steps, people, tags, output types and the trial.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser, until } from './harness.mjs';

const SPEECH = { endpoint: 'https://ears.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' };
const days = (n) => new Date(Date.now() + n * 864e5).toISOString();
const STEPS = [
  { step: 'correct', label: 'Fix obvious mistakes', enabled: true, model: 'sonnet', canSwitchOff: true },
  { step: 'speakers', label: 'Name the attendees', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'output', label: 'Write the output', enabled: true, model: 'my-own-model', canSwitchOff: false },
];
const DONE = [{ id: 'r1', title: 'Roadmap review', state: 'Done', uploadedAt: '2026-12-02T10:00:00Z' }, { id: 'r2', title: 'Budget call', state: 'Done', uploadedAt: '2026-12-01T10:00:00Z' }, { id: 'r3', title: 'Busy', state: 'Writing', uploadedAt: '2026-12-03T10:00:00Z' }];

// Opens Settings with invented data. `o` overrides a part of it. `calls` collects every write.
async function open(o = {}) {
  const context = await browser.newContext({ viewport: o.viewport ?? { width: 1440, height: 1000 }, colorScheme: o.scheme ?? 'light' });
  const page = await context.newPage();
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no real picture in a screenshot
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const calls = [];
  const state = { speech: o.speech === undefined ? SPEECH : o.speech, claude: o.claude === undefined ? { tokenLast4: '9876', expiresAbout: days(60) } : o.claude,
    steps: structuredClone(STEPS), attendees: o.attendees ?? [{ value: 'Mara', count: 8 }, { value: 'Ines', count: 5 }, { value: 'Inez', count: 3 }, { value: 'Bram', count: 2 }],
    tags: o.tags ?? [{ value: 'budget', count: 7 }, { value: 'retro', count: 4 }],
    types: o.types ?? [{ id: 't1', name: 'Meeting', instructions: 'A short summary first.', statusLine: '' }, { id: 't2', name: 'Interview', instructions: 'Questions asked.', statusLine: '' }], trial: o.trial ?? null };
  const body = (r) => { try { return r.postDataJSON(); } catch { return null; } };
  await page.route('**/api/settings/speech', (route) => {
    const m = route.request().method();
    if (m !== 'GET') calls.push([m, 'speech', body(route.request())]);
    if (m === 'PUT') return route.fulfill({ status: o.rejectKey ? 400 : 204 });
    if (m === 'DELETE') return route.fulfill({ status: 204 });
    return state.speech ? route.fulfill({ json: state.speech }) : route.fulfill({ status: 404 });
  });
  await page.route('**/api/settings/claude', (route) => {
    const m = route.request().method();
    if (m !== 'GET') calls.push([m, 'claude', body(route.request())]);
    if (m === 'PUT') return route.fulfill({ json: { requeued: 2 } });
    return state.claude ? route.fulfill({ json: state.claude }) : route.fulfill({ status: 404 });
  });
  await page.route('**/api/settings/steps', (route) => route.fulfill({ json: state.steps }));
  await page.route('**/api/settings/steps/*', (route) => { calls.push(['PUT', route.request().url().split('/').pop(), body(route.request())]); route.fulfill({ status: 204 }); });
  for (const kind of ['attendees', 'tags']) {
    await page.route(`**/api/${kind}`, (route) => route.fulfill({ json: { [kind]: state[kind] } }));
    await page.route(`**/api/${kind}/*`, (route) => {
      const b = body(route.request());
      calls.push([kind, route.request().url().split('/').pop(), b]);
      if (b.to) state[kind] = state[kind].filter((x) => x.value !== b.from);
      else state[kind] = state[kind].filter((x) => x.value !== b.value);
      route.fulfill({ json: { changed: 3 } });
    });
  }
  await page.route('**/api/recordings', (route) => route.fulfill({ json: o.recordings ?? DONE }));
  await page.route('**/api/types', (route) => {
    const r = route.request();
    if (r.method() === 'POST') { calls.push(['POST', 'types', body(r)]); const t = { id: 't9', ...body(r) }; state.types.push(t); return route.fulfill({ status: 201, json: t }); }
    return route.fulfill({ json: state.types });
  });
  await page.route('**/api/types/*', (route) => {
    const r = route.request();
    const last = r.url().split('/').pop();
    if (last === 'try') return;
    calls.push([r.method(), 'types/' + last, body(r)]);
    if (r.method() === 'DELETE') return route.fulfill(o.inUse ? { status: 409, json: { error: 'in-use', recordings: 2 } } : { status: 204 });
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/types/t1/copy', (route) => { calls.push(['POST', 'copy']); route.fulfill({ status: 201, json: { id: 't3', name: 'Meeting (copy)', instructions: 'A short summary first.', statusLine: '' } }); });
  await page.route('**/api/types/try', (route) => {
    const r = route.request();
    if (r.method() === 'POST') { calls.push(['POST', 'try', body(r)]); state.started = true; return route.fulfill({ status: 202, json: { recordingId: 'r1', title: 'Roadmap review', trial: true } }); }
    return o.tryAnswer ? o.tryAnswer(state, route) : route.fulfill(state.trial ? { json: state.trial } : { status: 404 });
  });
  if (o.me) await page.route('**/api/me', (route) => route.fulfill({ json: o.me }));
  await page.route('**/api/users', (route) => route.fulfill({ json: USERS }));
  await page.route('**/api/access-requests', (route) => route.fulfill({ json: o.requests ?? [] }));
  await page.goto(`${base}/settings.html${o.hash ?? ''}`);
  const phone = (o.viewport?.width ?? 1440) < 700;
  await page.locator(o.ready ?? READY[o.hash ?? (phone ? 'list' : '')]).first().waitFor();
  return { context, page, calls, state };
}
const READY = { '': '#speech', list: '#sections a', '#connections': '#speech', '#care': '#steps .set-step', '#types': '#types .type-row', '#types/t1': '#types .set-type', '#types/t2': '#types .set-type', '#people': '#people .set-chip', '#tags': '#tags .set-chip', '#users': '#user-list .user' };
const USERS = [{ provider: 'github', id: '1', login: 'mara', name: 'Mara', role: 'Admin', status: 'active', isMe: true }, { provider: 'github', id: '2', login: 'bram', name: 'Bram', role: 'User', status: 'active', isMe: false }];
const ADMIN = { userId: '1', provider: 'github', role: 'Admin', displayName: 'Mara' };
const PHONE = { width: 390, height: 844 };
const link = (page, name) => page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: new RegExp(`^${name}`) }); // on a phone the value follows
const hash = (page) => new URL(page.url()).hash;
const shot = (page, name, fullPage = true) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage }); // a bar that sticks needs the window only

test('replace a key: the same PUT as today, and the field is empty after it', async () => {
  const { context, page, calls } = await open();
  await until(async () => assert.equal(await page.textContent('#current'), 'ears.cognitiveservices.azure.com•••• 1234'));
  assert.equal(await page.locator('#form').isHidden(), true);
  assert.equal(await page.locator('#speech [data-perch]').count(), 1, 'the row has a seat for the fairy');
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  assert.equal(await page.locator('#speech').getByRole('button', { name: 'Cancel' }).count(), 1, 'one Cancel while the form is open');
  await page.fill('#key', 'abcdefghijklmnop1234');
  await page.locator('#form').getByRole('button', { name: 'Save' }).click();
  await page.locator('#status').getByText('Saved.').waitFor();
  assert.deepEqual(calls[0], ['PUT', 'speech', { endpoint: SPEECH.endpoint, key: 'abcdefghijklmnop1234' }]);
  await page.locator('#form').waitFor({ state: 'hidden' }); // "Saved." shows first, the form closes after the reload
  assert.equal(await page.inputValue('#key'), '');
  await context.close();
});

test('a rejected key keeps the form open with the message', async () => {
  const { context, page } = await open({ rejectKey: true });
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#key', 'abcdefghijklmnop1234');
  await page.locator('#form').getByRole('button', { name: 'Save' }).click();
  await page.locator('#status').getByText(/^Rejected/).waitFor();
  assert.equal(await page.locator('#form').isVisible(), true);
  await context.close();
});

test('a connection that is not set opens its form at once; a token that expires soon warns', async () => {
  const { context, page } = await open({ speech: null, claude: { tokenLast4: '9876', expiresAbout: days(3) } });
  await until(async () => assert.equal(await page.locator('#form').isVisible(), true));
  await until(async () => assert.equal(await page.textContent('#speech-test-result'), 'Not set. I cannot hear without it.'));
  assert.equal(await page.locator('#speech').getByRole('button', { name: 'Replace' }).isHidden(), true);
  await until(async () => assert.match(await page.textContent('#claude-warning'), /expires soon/));
  await until(async () => assert.match(await page.textContent('#claude-current'), /^•••• 9876Expires about /));
  assert.doesNotMatch(await page.locator('#cards').innerText(), /works\.|checked/i, 'no card says it works before a test');
  await link(page, 'Connections').getByText('!').waitFor();
  await context.close();
});

test('Claude: Replace sends the token and says how many recordings go again; Delete asks first', async () => {
  const { context, page, calls } = await open();
  await page.locator('#claude').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#claude-token', 'x'.repeat(24));
  await page.locator('#claude-form').getByRole('button', { name: 'Save' }).click();
  await page.locator('#claude-status').getByText('Saved. 2 recordings queued again.').waitFor();
  assert.deepEqual(calls[0], ['PUT', 'claude', { token: 'x'.repeat(24) }]);
  await page.locator('#claude').getByRole('button', { name: 'Replace' }).click();
  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.dismiss(); });
  await page.locator('#claude-delete').click();
  assert.match(asked, /Delete the Claude token/);
  assert.equal(calls.length, 1);
  await context.close();
});

test('choose Thorough: one PUT with opus; a custom model shows as Other and stays', async () => {
  const { context, page, calls } = await open({ hash: '#care' });
  const group = (n) => page.getByRole('group', { name: n });
  await group('Correct').getByRole('button', { name: 'Thorough' }).click();
  await page.locator('#steps-status').getByText(/^Saved\./).waitFor();
  assert.deepEqual(calls, [['PUT', 'correct', { enabled: true, model: 'opus' }]]);
  assert.equal(await group('Correct').getByRole('button', { name: 'Thorough' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await group('Write it up').getByRole('button', { name: 'Other' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#step-output-model').inputValue(), 'my-own-model');
  assert.equal(calls.length, 1, 'nothing is sent until a press');
  await group('Who is who').getByRole('button', { name: 'Other' }).click();
  await page.fill('#step-speakers-model', 'claude-custom');
  await page.locator('.set-step', { has: page.locator('#step-speakers-model') }).getByRole('button', { name: 'Save' }).click();
  await page.locator('#steps-status').getByText('Saved. Who is who now uses claude-custom.').waitFor();
  assert.equal(await group('Who is who').getByRole('button', { name: 'Other' }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(calls[1], ['PUT', 'speakers', { enabled: true, model: 'claude-custom' }]);
  await context.close();
});

test('switch a step off and on', async () => {
  const { context, page, calls } = await open({ hash: '#care' });
  const on = page.locator('#step-correct-on');
  await on.uncheck();
  await page.locator('#steps-status').getByText('Saved. Correct is off.').waitFor();
  assert.equal(await page.getByRole('group', { name: 'Correct' }).getByRole('button', { name: 'Quick' }).isDisabled(), true);
  await on.check();
  await page.locator('#steps-status').getByText('Saved. Correct is on.').waitFor();
  assert.deepEqual(calls.map((c) => c[2].enabled), [false, true]);
  assert.equal(await page.locator('#step-output-on').count(), 0, 'Write it up has no switch');
  await context.close();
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

const row = (page, name) => page.locator('#types').getByRole('link', { name, exact: true });
const atHash = (page, want) => page.waitForFunction((h) => location.hash === h, want);
const button = (page, name) => page.locator('#types').getByRole('button', { name, exact: true });
const leaveDialog = (page) => page.getByRole('dialog', { name: 'Leave without saving?' });

test('output types: the list, add, change, save, copy and delete; each editor has its address', async () => {
  const { context, page, calls } = await open({ hash: '#types' });
  assert.deepEqual(await page.locator('#types .type-row').allInnerTexts().then((t) => t.map((x) => x.replace(/\n+/g, ' | '))), ['Meeting | A short summary first.', 'Interview | Questions asked.', 'Add a type']);
  await shot(page, 'types-list-1440-light');
  await row(page, 'Add a type').click();
  await atHash(page, '#types/new');
  assert.equal(await button(page, 'Save').count(), 0, 'no Save before a change');
  assert.equal(await button(page, 'Delete').count(), 0);
  await page.fill('#type-new-name', 'Interview notes');
  await page.fill('#type-new-instr', 'Questions asked');
  await page.getByText('Not saved yet', { exact: true }).waitFor();
  assert.equal(await page.getAttribute('#type-new-status', 'placeholder'), 'Writing Interview notes');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Interview notes.').waitFor();
  assert.deepEqual(calls[0], ['POST', 'types', { name: 'Interview notes', instructions: 'Questions asked', statusLine: '' }]);
  await atHash(page, '#types/t9');
  assert.equal(await page.textContent('#title'), 'Interview notes');
  await button(page, 'Save').waitFor({ state: 'hidden' });
  await page.goBack();
  await row(page, 'Interview notes').waitFor();
  await row(page, 'Meeting').click();
  await atHash(page, '#types/t1');
  assert.equal(await page.getAttribute('#type-t1-instr', 'rows'), '12');
  await button(page, 'Make a copy').click();
  await atHash(page, '#types/t3');
  assert.equal(await page.textContent('#title'), 'Meeting (copy)');
  await page.goBack(); // Back closes the editor of the copy
  await row(page, 'Meeting (copy)').waitFor();
  await row(page, 'Meeting').click();
  await page.fill('#type-t1-instr', 'Decisions first.');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Meeting.').waitFor();
  assert.deepEqual(calls.at(-1), ['PUT', 'types/t1', { name: 'Meeting', instructions: 'Decisions first.', statusLine: '' }]);
  await button(page, 'Delete').click();
  await page.getByText('Delete Meeting?').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep');
  const before = calls.length;
  await button(page, 'Keep').click();
  assert.equal(calls.length, before, 'Keep sends nothing');
  await button(page, 'Delete').click();
  await button(page, 'Delete').click(); // the one of the question
  await page.locator('#types-status').getByText('Meeting is deleted.').waitFor();
  await atHash(page, '#types');
  assert.deepEqual(calls.at(-1), ['DELETE', 'types/t1', null]);
  assert.equal(await row(page, 'Meeting').count(), 0);
  await context.close();
});

test('a type that is in use stays, with the reason', async () => {
  const { context, page } = await open({ inUse: true, hash: '#types/t1' });
  await button(page, 'Delete').click();
  await button(page, 'Delete').click();
  await page.getByText('2 recordings still wait for this type. It cannot go yet.').waitFor();
  assert.equal(hash(page), '#types/t1');
  await context.close();
});

test('an address of a type that is gone shows the list', async () => {
  const { context, page } = await open({ hash: '#types/gone', ready: '#types .type-row' });
  await atHash(page, '#types');
  await context.close();
});

test('the save message is in sight above the bar; Cancel of a new type with text asks first', async () => {
  const { context, page } = await open({ viewport: { width: 1440, height: 900 }, hash: '#types/t1' });
  await page.fill('#type-t1-instr', 'Decisions first.');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Meeting.').waitFor();
  assert.ok(await page.locator('#types-status').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + 5, box.y + box.height / 2));
  }), 'nothing covers the message');
  await page.locator('#types').getByRole('link', { name: 'All types' }).click();
  await row(page, 'Add a type').click();
  assert.equal(await page.textContent('#types-status'), '', 'the message was of the editor before');
  await page.fill('#type-new-instr', 'Not saved yet.');
  await button(page, 'Cancel').click();
  await leaveDialog(page).getByRole('button', { name: 'Stay' }).click();
  await atHash(page, '#types/new');
  assert.equal(await page.inputValue('#type-new-instr'), 'Not saved yet.');
  await button(page, 'Cancel').click();
  await leaveDialog(page).getByRole('button', { name: 'Leave' }).click();
  await atHash(page, '#types');
  await context.close();
});

test('a trial of a new type is under the new editor after a reload', async () => {
  const { context, page } = await open({
    hash: '#types/new', ready: '#types .set-type',
    tryAnswer: (s, route) => !s.started ? route.fulfill({ status: 404 }) : route.fulfill({ json: { state: 'ready', title: 'Roadmap review', html: '<h2>Summary</h2>', trial: true } }),
  });
  await page.fill('#type-new-instr', 'Only the decisions.');
  await button(page, 'Try it').click();
  await page.locator('#types .set-trial-body h2').waitFor({ timeout: 15000 });
  page.once('dialog', (d) => d.accept()); // the text is not saved
  await page.reload();
  await page.locator('#types .set-trial-body h2').waitFor();
  assert.equal(hash(page), '#types/new');
  await context.close();
});

test('a copy or a delete that does not reach the server says so', async () => {
  const { context, page } = await open({ hash: '#types/t1' });
  await page.route('**/api/types/t1/copy', (route) => route.abort());
  await page.route('**/api/types/t1', (route) => route.abort());
  await button(page, 'Make a copy').click();
  await page.locator('#types').getByText('Copy failed.').waitFor();
  await button(page, 'Delete').click();
  await button(page, 'Delete').click();
  await page.locator('#types').getByText('Delete failed.').waitFor();
  await context.close();
});

test('390 px: on the list after a type that is gone, Back goes to Settings', async () => {
  const { context, page } = await open({ viewport: PHONE, hash: '#types', ready: '#types .type-row' });
  await page.evaluate(() => { location.hash = '#types/gone'; });
  await atHash(page, '#types');
  await row(page, 'Meeting').waitFor();
  assert.equal(await page.textContent('a.backlink .back-text'), 'Settings');
  await context.close();
});

test('390 px: an editor opens from the list and Back closes it; a changed type asks first', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ viewport: PHONE, scheme, hash: '#types' });
    await shot(page, `types-list-390-${scheme}`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await shot(page, `types-list-1440-${scheme}`);
    await page.setViewportSize(PHONE);
    await row(page, 'Meeting').click();
    await atHash(page, '#types/t1');
    await shot(page, `types-editor-390-${scheme}`, false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
    assert.deepEqual((await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id), []);
    await page.locator('a.backlink').click();
    await row(page, 'Meeting').waitFor();
    assert.equal(hash(page), '#types');
    await row(page, 'Meeting').click();
    await page.fill('#type-t1-instr', 'Changed.');
    await page.locator('a.backlink').click();
    await leaveDialog(page).getByRole('button', { name: 'Stay' }).click();
    assert.deepEqual([hash(page), await page.inputValue('#type-t1-instr')], ['#types/t1', 'Changed.']);
    await page.goBack();
    await leaveDialog(page).getByRole('button', { name: 'Leave' }).click();
    await atHash(page, '#types');
    await row(page, 'Meeting').click();
    assert.equal(await page.inputValue('#type-t1-instr'), 'A short summary first.');
    await context.close();
  }
});

test('1440 px: one editor, in light and dark', async () => {
  for (const scheme of ['light', 'dark']) {
    const { context, page } = await open({ viewport: { width: 1440, height: 900 }, scheme, hash: '#types/t1' });
    await page.fill('#type-t1-instr', 'A short summary first. Then the decisions.'); // the bar with Save
    await shot(page, `types-editor-1440-${scheme}`, false);
    await page.fill('#type-t1-instr', 'A short summary first.');
    assert.deepEqual((await new AxeBuilder({ page }).include('#settings').analyze()).violations.map((v) => v.id), []);
    await page.locator('#types').getByRole('link', { name: 'All types' }).click();
    await atHash(page, '#types');
    await context.close();
  }
});

test('the name field stops at 60 characters, as the API does', async () => {
  const { context, page } = await open({ hash: '#types/t1' });
  await page.locator('#type-t1-name').fill('');
  await page.locator('#type-t1-name').pressSequentially('n'.repeat(70));
  assert.equal((await page.inputValue('#type-t1-name')).length, 60);
  await context.close();
});

test('try a text that is not saved: wait, then the result under the field; the saved type has not changed', async () => {
  let polls = 0;
  const { context, page, calls } = await open({
    hash: '#types/t1',
    tryAnswer: (s, route) => !s.started ? route.fulfill({ status: 404 }) : route.fulfill({ json: ++polls < 2 ? { state: 'working', title: 'Roadmap review', trial: true } : { state: 'ready', title: 'Roadmap review', html: '<h2>Summary</h2><p>Three decisions.</p>', trial: true } }),
  });
  const types = page.locator('#types');
  await page.locator('#type-t1-instr').fill('Only the decisions, as a list.');
  await button(page, 'Try it').click();
  await types.getByText('Writing a trial with Roadmap review…').waitFor();
  await page.waitForFunction(async () => { const s = (await import('/lib/light.js')).state(); return s.mood === 'think' && !!s.seat?.closest('.set-trial'); });
  await types.getByText('A trial with Roadmap review. The recording did not change.').waitFor({ timeout: 15000 });
  await types.locator('.set-trial-body h2').waitFor();
  await page.waitForFunction(async () => !(await import('/lib/light.js')).state().seat?.closest('.set-trial'));
  assert.deepEqual(calls, [['POST', 'try', { recordingId: null, instructions: 'Only the decisions, as a list.' }]], 'no PUT of the type');
  assert.equal(await page.locator('#types .set-trial').count(), 1);
  await shot(page, 'trial-1440-light');
  // The result is there when the owner comes back. The text is not saved: the browser asks before it leaves.
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await page.locator('#types .set-trial-body h2').waitFor();
  // Leaving the editor does not lose the result.
  await page.locator('#types').getByRole('link', { name: 'All types' }).click();
  await row(page, 'Interview').click();
  assert.equal(await page.locator('#types .set-trial').count(), 0, 'the trial is of the other type');
  await page.goBack();
  await row(page, 'Meeting').click();
  await page.locator('#types .set-trial-body h2').waitFor();
  await context.close();
});

test('try on another finished recording; a failure shows the reason', async () => {
  const { context, page, calls } = await open({ hash: '#types/t2', tryAnswer: (s, route) => route.fulfill({ json: { state: 'failed', title: 'Budget call', reason: 'blocked-auth', trial: true } }) });
  const pick = page.getByRole('combobox', { name: 'Recording' });
  assert.deepEqual((await pick.locator('option').allInnerTexts()).map((t) => t.replace(/ \(.*/, '')), ['The last finished recording', 'Roadmap review', 'Budget call']);
  await pick.selectOption('r2');
  await button(page, 'Try it').click();
  await page.locator('#types').getByText(/^The trial failed: /).waitFor({ timeout: 15000 });
  assert.equal(calls[0][2].recordingId, 'r2');
  await context.close();
});

test('without a finished recording there is nothing to try', async () => {
  const { context, page } = await open({ hash: '#types/t1', recordings: [] });
  await page.getByText('You need one finished recording for this.').waitFor();
  assert.equal(await button(page, 'Try it').count(), 0);
  await context.close();
});

test('types.html goes to the output types on Settings', async () => {
  const { context, page } = await open();
  await page.goto(`${base}/types.html`);
  await page.waitForURL(/\/settings\.html#types$/);
  await page.locator('#types .type-row').first().waitFor();
  assert.equal(await page.textContent('#title'), 'What I write');
  await context.close();
});

const SECTION = [['connections', 'Connections', '#speech'], ['care', 'How carefully I work', '#steps .set-step'], ['types', 'What I write', '#types .type-row'],
  ['people', 'People', '#people .set-chip'], ['tags', 'Tags', '#tags .set-chip'], ['users', 'Users', '#user-list .user']];
const visible = (page) => page.$$eval('#cards > div:not([hidden])', (els) => els.map((e) => e.dataset.section));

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

test('a changed type: each way out asks first; Stay keeps the text, Leave puts the stored text back', async () => {
  const { context, page, calls } = await open({ hash: '#types' });
  await row(page, 'Meeting').click();
  const text = page.locator('#type-t1-instr');
  const stays = async () => {
    await leaveDialog(page).getByRole('button', { name: 'Stay' }).click();
    await atHash(page, '#types/t1');
    assert.deepEqual([await visible(page), await text.inputValue()], [['types'], 'Not saved yet.']);
  };
  await text.fill('Not saved yet.');
  await link(page, 'Tags').click();
  await stays();
  await page.locator('#types').getByRole('link', { name: 'All types' }).click();
  await stays();
  await page.locator('a.backlink').click();
  await stays();
  await button(page, 'Make a copy').click();
  await stays();
  await page.evaluate(() => history.back());
  await stays();
  await link(page, 'Tags').click();
  await page.keyboard.press('Escape');
  await leaveDialog(page).waitFor({ state: 'hidden' });
  assert.equal(await text.inputValue(), 'Not saved yet.');
  await link(page, 'Tags').click();
  // The next question in the same task as Stay, before the dialog has said that it is closed: that must not answer it.
  await page.evaluate(() => {
    document.querySelector('.leave-dialog[open] button').click();
    document.querySelector('#sections a[href="#tags"]').click();
  });
  await leaveDialog(page).getByRole('button', { name: 'Leave' }).click();
  await page.locator('#tags .set-chip').first().waitFor();
  await link(page, 'What I write').click();
  await row(page, 'Meeting').click();
  assert.equal(await text.inputValue(), 'A short summary first.');
  // A saved text asks nothing.
  await text.fill('Saved now.');
  await button(page, 'Save').click();
  await page.locator('#types-status').getByText('Saved Meeting.').waitFor();
  await link(page, 'Connections').click();
  await page.locator('#speech').waitFor();
  assert.equal(await leaveDialog(page).count(), 0);
  assert.equal(calls.length, 1);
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
      ['People', '4 names'], ['Tags', '2 tags'], ['Users', '2 people, 1 asks for access']]);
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

// A fake worker: a test stays pending for one poll. The key or token "wrong…" fails, all others pass.
async function withTests(page, state) {
  const posts = [];
  for (const [kind, reason] of [['speech', 'speech-auth'], ['claude', 'claude-auth']]) {
    let secret = '', test = null, polls = 0;
    await page.route(`**/api/settings/${kind}`, (route) => {
      const r = route.request();
      if (r.method() === 'PUT') { const b = r.postDataJSON(); secret = b.key ?? b.token ?? secret; test = null; return route.fulfill(kind === 'claude' ? { json: { requeued: 0 } } : { status: 204 }); }
      if (test?.status === 'pending' && ++polls > 1) test = { status: secret.startsWith('wrong') ? 'failed' : 'passed', reason: secret.startsWith('wrong') ? reason : null, finishedAt: new Date().toISOString() };
      return route.fulfill({ json: { ...state[kind], test } });
    });
    await page.route(`**/api/settings/${kind}/test`, (route) => { posts.push(kind); polls = 0; test = { status: 'pending', reason: null, finishedAt: null }; route.fulfill({ status: 202 }); });
  }
  await page.goto(`${base}/settings.html#connections`); // on a phone the page without a hash is the list
  await page.reload();
  await page.locator('#speech-test').waitFor();
  await page.locator('#claude-test').waitFor();
  return posts;
}

for (const [width, scheme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [390, 'dark']]) {
  test(`${width} px, ${scheme}: a save starts a test; works, a wrong key shows the reason, Test again; axe passes`, async () => {
    const { context, page, state } = await open({ viewport: { width, height: 900 }, scheme });
    const posts = await withTests(page, state);
    const line = page.locator('#speech-test-result');
    const save = async (key) => {
      await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
      await page.fill('#key', key);
      assert.equal(posts.length, key.startsWith('wrong') ? 1 : 0, 'typing sends nothing');
      await page.locator('#form').getByRole('button', { name: 'Save' }).click();
    };
    const axe = async () => assert.deepEqual((await new AxeBuilder({ page }).include('#speech').include('#claude').analyze()).violations.map((v) => v.id), []);
    const cardShot = (name) => process.env.E2E_SHOTS && page.locator('#speech').screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${width}-${scheme}.png` });
    assert.equal(posts.length, 0, 'opening the page starts no test');
    await save('abcdefghijklmnop1234');
    await line.getByText('Testing…').waitFor();
    assert.equal(await page.locator('#speech-test').isDisabled(), true);
    await cardShot('testing');
    await line.getByText(/^Works\. Tested /).waitFor({ timeout: 20000 });
    await cardShot('works');
    await axe();
    await save('wrongkeyabcdefgh1234');
    await line.getByText('Key rejected').waitFor({ timeout: 20000 });
    assert.equal(await page.textContent('#speech-why'), 'The Speech key was rejected. Check the key and the endpoint, then try again.');
    await cardShot('wrong-key');
    await axe();
    assert.deepEqual(posts, ['speech', 'speech']);
    await page.locator('#speech-test').click();
    await line.getByText('Testing…').waitFor();
    await line.getByText('Key rejected').waitFor({ timeout: 20000 });
    await page.locator('#claude-test').click();
    await page.locator('#claude-test-result').getByText(/^Works\. Tested /).waitFor({ timeout: 20000 });
    await page.reload();
    await line.getByText('Key rejected').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal scroll');
    await context.close();
  });
}

/** Her mood and the connection she sits at; "home" when she is at none. */
const seated = (page, want) => page.waitForFunction(async (w) => {
  const s = (await import('/lib/light.js')).state();
  return `${s.seat?.closest('.conn')?.id ?? 'home'} ${s.mood}` === w;
}, want, { timeout: 20000 });

test('the fairy sits at a missing or rejected connection, listens during a test, and is done after it', async () => {
  const { context, page, state } = await open({ claude: null });
  await seated(page, 'claude ask');
  await withTests(page, { speech: state.speech, claude: { tokenLast4: '9876', expiresAbout: days(400) } });
  await seated(page, 'home rest');
  const next = String(new Date(days(400)).getFullYear());
  assert.ok((await page.textContent('#claude-current')).includes(next), 'the token date has the year, also a later one');
  await page.locator('#speech-test').click();
  await seated(page, 'speech listen');
  await seated(page, 'speech done');
  await page.locator('#speech').getByRole('button', { name: 'Replace' }).click();
  await page.fill('#key', 'wrongkeyabcdefgh1234');
  await page.locator('#form').getByRole('button', { name: 'Save' }).click();
  await seated(page, 'speech trouble');
  await link(page, 'Tags').click();
  await page.waitForFunction(async () => !(await import('/lib/light.js')).state().seat?.closest('.conn'));
  await context.close();
});

test('each state of a connection has words and a shape', async () => {
  const { context, page } = await open({ speech: { ...SPEECH, test: { status: 'failed', reason: 'speech-auth', finishedAt: days(-1) } }, claude: { tokenLast4: '9876', expiresAbout: days(60), test: { status: 'passed', reason: null, finishedAt: new Date().toISOString() } } });
  const row = async (id) => [await page.textContent(`#${id}-test-result`), await page.locator(`#${id} .conn-state .glyph`).getAttribute('class')];
  await until(async () => assert.deepEqual(await row('speech'), ['Key rejected', 'glyph g-failed']));
  await until(async () => {
    const [words, shape] = await row('claude');
    assert.match(words, /^Works\. Tested today, /);
    assert.equal(shape, 'glyph g-done');
  });
  const colors = await page.$$eval('#speech .conn-state [role=status], #speech .conn-state .orb, #claude .conn-state [role=status]', (els) => els.map((e) => getComputedStyle(e).color));
  assert.equal(colors[1], colors[0], 'the words have the color of the shape');
  assert.notEqual(colors[2], colors[0], 'each state has its own color');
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
