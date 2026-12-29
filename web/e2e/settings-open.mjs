// Opens Settings with invented data. Shared by the settings*.e2e.mjs files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

export const SPEECH = { endpoint: 'https://ears.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' };
export const days = (n) => new Date(Date.now() + n * 864e5).toISOString();
const STEPS = [
  { step: 'correct', label: 'Fix obvious mistakes', enabled: true, model: 'sonnet', canSwitchOff: true },
  { step: 'speakers', label: 'Name the attendees', enabled: true, model: 'haiku', canSwitchOff: true },
  { step: 'output', label: 'Write the output', enabled: true, model: 'my-own-model', canSwitchOff: false },
];
const DONE = [{ id: 'r1', title: 'Roadmap review', state: 'Done', uploadedAt: '2026-12-02T10:00:00Z' }, { id: 'r2', title: 'Budget call', state: 'Done', uploadedAt: '2026-12-01T10:00:00Z' }, { id: 'r3', title: 'Busy', state: 'Writing', uploadedAt: '2026-12-03T10:00:00Z' }];

export const RELEASE = { current: '0.5.0', latest: '0.5.0', available: false, notesUrl: 'https://github.com/droosma/tatl/releases/tag/v0.5.0', supported: true, state: 'idle', step: null, from: null, to: null, message: null };

// Opens Settings with invented data. `o` overrides a part of it. `calls` collects every write.
export async function open(o = {}) {
  const context = await browser.newContext({ viewport: o.viewport ?? { width: 1440, height: 1000 }, colorScheme: o.scheme ?? 'light' });
  const page = await context.newPage();
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 })); // no real picture in a screenshot
  const origin = o.origin ?? base;
  await page.goto(`${origin}/.auth/login/github?post_login_redirect_uri=/`);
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
  // A saved key is tested at once. The real host has nothing saved: its answer loads the card again and closes an open form.
  await page.route('**/api/settings/*/test', (route) => route.fulfill({ status: 202 }));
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
  if (o.update !== null) await page.route('**/api/update', o.update ?? ((route) => route.fulfill({ json: RELEASE })));
  if (o.clock) await page.clock.install({ time: o.clock });
  if (o.me) await page.route('**/api/me', (route) => route.fulfill({ json: o.me }));
  await page.route('**/api/users', (route) => route.fulfill({ json: USERS }));
  await page.route('**/api/access-requests', (route) => route.fulfill({ json: o.requests ?? [] }));
  await page.goto(`${origin}/settings.html${o.hash ?? ''}`);
  const phone = (o.viewport?.width ?? 1440) < 700;
  await page.locator(o.ready ?? READY[o.hash ?? (phone ? 'list' : '')]).first().waitFor();
  return { context, page, calls, state };
}
const READY = { '': '#speech', list: '#sections a', '#connections': '#speech', '#care': '#steps .set-step', '#types': '#types .type-row', '#types/t1': '#types .set-type', '#types/t2': '#types .set-type', '#people': '#people .set-chip', '#tags': '#tags .set-chip', '#data': '#export', '#users': '#user-list .user', '#version': '#version-state' };
export const USERS = [{ provider: 'github', id: '1', login: 'mara', name: 'Mara', role: 'Admin', status: 'active', isMe: true }, { provider: 'github', id: '2', login: 'bram', name: 'Bram', role: 'User', status: 'active', isMe: false }];
export const ADMIN = { userId: '1', provider: 'github', role: 'Admin', displayName: 'Mara' };
export const PHONE = { width: 390, height: 844 };
export const link = (page, name) => page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: new RegExp(`^${name}`) }); // on a phone the value follows
export const hash = (page) => new URL(page.url()).hash;
export const shot = (page, name, fullPage = true) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage }); // a bar that sticks needs the window only
export const visible = (page) => page.$$eval('#cards > div:not([hidden])', (els) => els.map((e) => e.dataset.section));

// A fake worker: a test stays pending for one poll. The key or token "wrong…" fails, all others pass.
export async function withTests(page, state) {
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

// One width and color scheme of the connection tests. They wait for polls, so each width has its own file.
export function testConnections(width, scheme) {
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
