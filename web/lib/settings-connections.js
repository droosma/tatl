// The Azure Speech and Claude rows: her word, what is saved, the state with a shape and words, Test and Replace. A connection that is
// not set opens its form at once. Test asks the worker to try the saved connection; the row polls the GET call for the result. Typed values are never sent by a test.
import { expiresSoon } from './claude-expiry.js';
import { reasonSentence, recentWhen } from './status.js';
import { pollDelay } from './live.js';
import { h, btn, field, json } from './settings-dom.js';

const TEST_LIMIT = 3 * 60_000;
const running = (test) => test?.status === 'pending' || test?.status === 'running';

/** What one state looks like: its tone (the color), its shape and its words. `why` is the longer reason of a failed test. */
function view(spec, r) {
  const { test } = r;
  if (!r.set) return test === null ? { state: 'missing', tone: 'attn', shape: 'key', text: r.text } : { state: 'error', tone: 'bad', shape: 'failed', text: r.text };
  if (!test) return { state: 'untested', tone: 'muted', shape: 'waiting', text: 'Not tested' };
  if (running(test)) return { state: 'testing', tone: 'work', shape: spec.busy, text: 'Testing…' };
  if (test.status === 'passed') return { state: 'ok', tone: 'ok', shape: 'done', text: `Works. Tested ${recentWhen(test.finishedAt)}.` };
  const rejected = test.reason?.endsWith('-auth');
  return { state: rejected ? 'rejected' : 'failed', tone: 'bad', shape: 'failed', text: rejected ? `${spec.secret} rejected` : 'Test failed', why: reasonSentence(test.reason) };
}

/**
 * One connection. `spec`: { id, title, tattle, icon, busy, secret, row, current, form, fields, test, load, fill?, save, remove, confirmDelete }.
 * `test` is the POST path of the connection test. `load()` returns { set, parts?, text?, warning?, test? } and changes nothing on the page,
 * so it can poll while the owner types; `test` is undefined when the call failed. `fill(loaded)` puts stored values in the form.
 * `save()` returns { ok, message, changed? }. A changed connection is tested at once.
 * The row says its state in `data-state` and sends `tatl:seat`, so that the page can seat the fairy at its empty `data-perch`.
 */
function card(spec) {
  const root = h('section', { className: 'card set-card conn', id: spec.id });
  const current = h('p', { className: 'conn-line', id: spec.current, hidden: true });
  const shape = h('span', { className: 'glyph', ariaHidden: 'true' });
  const orb = h('span', { className: 'orb', hidden: true }, shape);
  const result = h('span', { role: 'status', id: `${spec.id}-test-result`, textContent: 'Loading…' });
  const row = h('p', { className: 'conn-state', id: spec.row }, orb, result);
  const why = h('p', { className: 'conn-why', id: `${spec.id}-why` });
  const warningText = h('span', { id: spec.warning ?? `${spec.id}-warning`, role: 'alert' });
  const warning = h('p', { className: 'notice tone-attn conn-warning', hidden: true }, h('span', { className: 'glyph g-waiting', ariaHidden: 'true' }), warningText);
  const status = h('p', { role: 'status', id: spec.status });
  const form = h('form', { id: spec.form, hidden: true });
  const perch = h('span', { className: 'conn-perch', ariaHidden: 'true' });
  perch.setAttribute('data-perch', '');
  let run = 0; // a new number stops the older test
  const testButton = btn('Test', () => press());
  testButton.id = `${spec.id}-test`;
  const toggle = btn('Replace', () => { if (form.hidden) lead(); open(form.hidden); }, 'set-replace quiet');
  toggle.setAttribute('aria-expanded', 'false');
  const actions = h('div', { className: 'set-test', hidden: true }, testButton, toggle);
  const del = btn(`Delete the ${spec.secret.toLowerCase()}`, async () => {
    if (!confirm(spec.confirmDelete)) return;
    const response = await fetch(spec.api, { method: 'DELETE' });
    status.textContent = response.ok ? 'Deleted.' : 'Delete failed.';
    if (response.ok) { spec.cleared?.(); await refresh(); }
  }, 'danger');
  del.id = spec.del;
  form.append(...spec.fields, h('div', { className: 'actions' }, h('button', { className: 'primary', type: 'submit', textContent: 'Save' }), del)); // the Replace toggle is the one Cancel
  root.append(h('div', { className: 'set-head' }, h('span', { className: 'set-icon' }, h('span', { className: `glyph g-${spec.icon}`, ariaHidden: 'true' })),
    h('div', { className: 'conn-name' }, h('h2', { textContent: spec.title }), h('p', { className: 'tattle', textContent: spec.tattle })), perch), current, row, why, warning, actions, form, status);

  /** The form opened or changed last has the filled Save: settings.css reads the mark. */
  function lead() {
    root.parentElement?.querySelectorAll('[data-lead]').forEach((other) => other.removeAttribute('data-lead'));
    root.setAttribute('data-lead', '');
  }
  form.addEventListener('input', lead);
  function open(on, focus = true) {
    form.hidden = !on;
    toggle.textContent = on ? 'Cancel' : 'Replace';
    toggle.setAttribute('aria-expanded', String(on));
    if (on && focus) form.querySelector('input')?.focus();
  }
  function show(v) {
    root.setAttribute('data-state', v.state);
    row.className = `conn-state tone-${v.tone}`;
    orb.hidden = false;
    shape.className = `glyph g-${v.shape}`;
    result.textContent = v.text;
    why.textContent = v.why ?? '';
    testButton.disabled = v.state === 'testing';
    root.dispatchEvent?.(new Event('tatl:seat', { bubbles: true }));
  }
  const testing = () => show(view(spec, { set: true, test: { status: 'pending' } }));
  const trouble = (text) => show({ state: 'error', tone: 'bad', shape: 'failed', text });
  const changed = () => root.dispatchEvent?.(new Event('tatl:settings', { bubbles: true })); // the list marks what needs you
  async function press() {
    const mine = ++run;
    testing();
    const response = await fetch(spec.test, { method: 'POST' }).catch(() => null);
    if (mine !== run) return;
    // 409: nothing is saved any more
    if (response?.status === 409) return refresh().catch(() => trouble('Could not load the connection. Try again later.'));
    if (!response?.ok) return trouble('The test did not start. Try again later.');
    await follow(mine);
  }
  async function follow(mine) {
    const stopAt = Date.now() + TEST_LIMIT;
    while (Date.now() < stopAt) {
      await new Promise((resolve) => setTimeout(resolve, pollDelay(false))); // this page has no live socket
      if (mine !== run || !root.isConnected) return;
      const loaded = await spec.load().catch(() => null);
      if (mine !== run) return;
      const test = loaded?.test;
      if (test === null && !loaded.set) return refresh(loaded); // deleted elsewhere
      if (test !== undefined && !running(test)) { show(view(spec, loaded)); return changed(); }
    }
    trouble('No answer yet. Try again later.');
  }
  async function refresh(loaded) {
    const mine = ++run;
    const r = loaded ?? await spec.load();
    spec.fill?.(r);
    current.replaceChildren(...(r.parts ?? []).map((textContent) => h('span', { textContent })));
    current.hidden = !r.set;
    warningText.textContent = r.warning ?? '';
    warning.hidden = !r.warning;
    actions.hidden = !r.set;
    del.hidden = !r.set;
    open(!r.set, false); // not set: the form is open at once
    show(view(spec, r));
    changed();
    if (running(r.test)) follow(mine);
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const r = await spec.save();
    status.textContent = r.message;
    if (!r.ok) return;
    spec.cleared?.();
    await refresh();
    if (r.changed && !actions.hidden) await press();
  });
  refresh();
  return root;
}

export function speechCard() {
  const endpoint = h('input', { id: 'endpoint', type: 'url', required: true, placeholder: 'https://name.cognitiveservices.azure.com/' });
  const key = h('input', { id: 'key', type: 'password', required: true, minLength: 16, maxLength: 128, pattern: '\\S+', autocomplete: 'off' });
  const text = (t) => ({ text: t, set: false });
  return card({
    id: 'speech', icon: 'listening', busy: 'listening', secret: 'Key', title: 'Azure Speech', tattle: 'My ears.', row: 'speechRow', current: 'current', form: 'form', status: 'status', del: 'delete',
    api: '/api/settings/speech', test: '/api/settings/speech/test', confirmDelete: 'Delete the Speech connection and key?', fields: [field('endpoint', 'Endpoint', endpoint), field('key', 'Key', key, '16 to 128 characters, from the Azure portal.')],
    cleared: () => { key.value = ''; },
    async load() {
      const response = await fetch('/api/settings/speech');
      if (response.status === 401) return text('Sign in on the home page first.');
      if (response.status === 403) return text('This user is not allowed.');
      if (response.status === 404) return { ...text('Not set. I cannot hear without it.'), endpoint: '', test: null };
      if (!response.ok) return text('Could not load the Speech settings.');
      const c = await response.json();
      return { parts: [new URL(c.endpoint).host, `•••• ${c.keyLast4}`], set: true, endpoint: c.endpoint, test: c.test ?? null };
    },
    fill: (r) => { if (r.endpoint !== undefined) endpoint.value = endpoint.defaultValue = r.endpoint; },
    async save() {
      const response = await json('PUT', '/api/settings/speech', { endpoint: endpoint.value, key: key.value });
      return response.ok ? { ok: true, message: 'Saved.', changed: true } : { ok: false, message: 'Rejected: use an https Azure Speech endpoint and a key of 16 to 128 characters without spaces.' };
    },
  });
}

export function claudeCard() {
  const token = h('input', { id: 'claude-token', type: 'password', minLength: 20, maxLength: 512, pattern: '\\S+', autocomplete: 'off' });
  return card({
    id: 'claude', icon: 'correcting', busy: 'correcting', secret: 'Token', title: 'Claude', tattle: 'My voice.', row: 'claudeRow', current: 'claude-current', form: 'claude-form', status: 'claude-status', del: 'claude-delete', warning: 'claude-warning',
    api: '/api/settings/claude', test: '/api/settings/claude/test', confirmDelete: 'Delete the Claude token?', fields: [field('claude-token', 'Token', token, 'Run claude setup-token and paste what it gives you.')],
    cleared: () => { token.value = ''; },
    async load() {
      const response = await fetch('/api/settings/claude');
      if (response.status === 404) return { text: 'Not set. I cannot tattle without it.', set: false, test: null };
      if (!response.ok) return { text: 'Could not load the Claude settings.', set: false };
      const c = await response.json();
      const soon = expiresSoon(c.expiresAbout);
      return { parts: [`•••• ${c.tokenLast4}`, `Expires about ${recentWhen(c.expiresAbout, { time: false })}`], set: true, warning: soon ? 'The token expires soon. Run claude setup-token and save the new token.' : '', test: c.test ?? null };
    },
    async save() {
      const changed = token.value !== ''; // an empty field keeps the stored token
      const response = await json('PUT', '/api/settings/claude', { token: token.value || null });
      if (!response.ok) return { ok: false, message: 'Rejected: save a token first.' };
      return { ok: true, message: `Saved. ${(await response.json()).requeued} recordings queued again.`, changed };
    },
  });
}
