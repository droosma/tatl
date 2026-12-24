// The Azure Speech and Claude cards. Each shows the state in one line and "Replace". A connection that is not set opens its form at once.
// Test asks the worker to try the saved connection; the card polls the GET call for the result. Typed values are never sent by a test.
import { expiresSoon } from './claude-expiry.js';
import { formatWhen, reasonView } from './status.js';
import { pollDelay } from './live.js';
import { h, btn, field, json, mark } from './settings-dom.js';

const TEST_LIMIT = 3 * 60_000;
const running = (test) => test?.status === 'pending' || test?.status === 'running';

/**
 * One connection card. `spec`: { id, title, tattle, row, current, form, fields, test, load, fill?, save, remove, confirmDelete }.
 * `test` is the POST path of the connection test. `load()` returns { text, ok, set, warning?, test? } and changes nothing on the page,
 * so it can poll while the owner types; `test` is undefined when the call failed. `fill(loaded)` puts stored values in the form.
 * `save()` returns { ok, message, changed? }. A changed connection is tested at once.
 */
function card(spec) {
  const root = h('section', { className: 'card set-card', id: spec.id });
  const current = h('span', { id: spec.current, textContent: 'Loading…' });
  const row = h('p', { className: 'current', id: spec.row }, h('span', { className: 'orb', hidden: true }, h('span', { className: 'glyph', ariaHidden: 'true' })), current);
  const warning = spec.warning ? h('p', { id: spec.warning, role: 'alert' }) : h('p', { hidden: true });
  const status = h('p', { role: 'status', id: spec.status });
  const form = h('form', { id: spec.form, hidden: true });
  let run = 0; // a new number stops the older test
  const testButton = btn('Test', () => press());
  testButton.id = `${spec.id}-test`;
  const result = h('p', { role: 'status', id: `${spec.id}-test-result` });
  const testRow = h('div', { className: 'set-test', hidden: true }, testButton, result);
  const toggle = btn('Replace', () => open(form.hidden), 'set-replace');
  toggle.setAttribute('aria-expanded', 'false');
  const del = btn('Delete', async () => {
    if (!confirm(spec.confirmDelete)) return;
    const response = await fetch(spec.api, { method: 'DELETE' });
    status.textContent = response.ok ? 'Deleted.' : 'Delete failed.';
    if (response.ok) { spec.cleared?.(); await refresh(); }
  }, 'danger');
  del.id = spec.del;
  form.append(...spec.fields, h('div', { className: 'actions' }, h('button', { className: 'primary', type: 'submit', textContent: 'Save' }), del)); // the head toggle is the one Cancel
  root.append(h('div', { className: 'set-head' }, h('img', { src: spec.img, alt: '', width: 56, height: 56 }), h('div', {}, h('h2', { textContent: spec.title }), h('p', { className: 'tattle', textContent: spec.tattle })), toggle), row, warning, testRow, form, status);

  function open(on, focus = true) {
    form.hidden = !on;
    toggle.textContent = on ? 'Cancel' : 'Replace';
    toggle.setAttribute('aria-expanded', String(on));
    if (on && focus) form.querySelector('input')?.focus();
  }
  function show(text, busy = false) {
    result.textContent = text;
    testButton.disabled = busy;
  }
  function showTest(test) {
    if (!test) show('');
    else if (running(test)) show('Testing…', true);
    else show(test.status === 'passed' ? `Works. Tested ${formatWhen(test.finishedAt)}.` : reasonView(test.reason).text);
  }
  const changed = () => root.dispatchEvent?.(new Event('tatl:settings', { bubbles: true })); // the list marks what needs you
  async function press() {
    const mine = ++run;
    show('Testing…', true);
    const response = await fetch(spec.test, { method: 'POST' }).catch(() => null);
    if (mine !== run) return;
    // 409: nothing is saved any more
    if (response?.status === 409) return refresh().catch(() => show('Could not load the connection. Try again later.'));
    if (!response?.ok) return show('The test did not start. Try again later.');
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
      if (test !== undefined && !running(test)) { showTest(test); return changed(); }
    }
    show('No answer yet. Try again later.');
  }
  async function refresh(loaded) {
    const mine = ++run;
    const r = loaded ?? await spec.load();
    spec.fill?.(r);
    current.textContent = r.text;
    warning.textContent = r.warning ?? '';
    mark(row, r.ok);
    toggle.hidden = !r.set;
    del.hidden = !r.set;
    open(!r.set, false); // not set: the form is open at once
    testRow.hidden = !r.set;
    showTest(r.test);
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
    if (r.changed && !testRow.hidden) await press();
  });
  refresh();
  return root;
}

export function speechCard() {
  const endpoint = h('input', { id: 'endpoint', type: 'url', required: true, placeholder: 'https://name.cognitiveservices.azure.com/' });
  const key = h('input', { id: 'key', type: 'password', required: true, minLength: 16, maxLength: 128, pattern: '\\S+', autocomplete: 'off' });
  const text = (t) => ({ text: t, ok: false, set: false });
  return card({
    id: 'speech', img: '/icons/fairy-listen.svg', title: 'Azure Speech', tattle: 'My ears.', row: 'speechRow', current: 'current', form: 'form', status: 'status', del: 'delete',
    api: '/api/settings/speech', test: '/api/settings/speech/test', confirmDelete: 'Delete the Speech connection and key?', fields: [field('endpoint', 'Endpoint', endpoint), field('key', 'Key', key)],
    cleared: () => { key.value = ''; },
    async load() {
      const response = await fetch('/api/settings/speech');
      if (response.status === 401) return text('Sign in on the home page first.');
      if (response.status === 403) return text('This user is not allowed.');
      if (response.status === 404) return { ...text('Not set. I cannot hear without it.'), endpoint: '', test: null };
      if (!response.ok) return text('Could not load the Speech settings.');
      const c = await response.json();
      return { text: `${c.endpoint} ••••${c.keyLast4}`, ok: true, set: true, endpoint: c.endpoint, test: c.test ?? null };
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
    id: 'claude', img: '/icons/fairy-scribble.svg', title: 'Claude', tattle: 'My voice.', row: 'claudeRow', current: 'claude-current', form: 'claude-form', status: 'claude-status', del: 'claude-delete', warning: 'claude-warning',
    api: '/api/settings/claude', test: '/api/settings/claude/test', confirmDelete: 'Delete the Claude token?', fields: [field('claude-token', 'Token', token)],
    cleared: () => { token.value = ''; },
    async load() {
      const response = await fetch('/api/settings/claude');
      if (response.status === 404) return { text: 'Not set. I cannot tattle without it.', ok: false, set: false, test: null };
      if (!response.ok) return { text: 'Could not load the Claude settings.', ok: false, set: false };
      const c = await response.json();
      const soon = expiresSoon(c.expiresAbout);
      return { text: `••••${c.tokenLast4}. Expires about ${formatWhen(c.expiresAbout, false)}.`, ok: !soon, set: true, warning: soon ? 'The token expires soon. Run claude setup-token and save the new token.' : '', test: c.test ?? null };
    },
    async save() {
      const changed = token.value !== ''; // an empty field keeps the stored token
      const response = await json('PUT', '/api/settings/claude', { token: token.value || null });
      if (!response.ok) return { ok: false, message: 'Rejected: save a token first.' };
      return { ok: true, message: `Saved. ${(await response.json()).requeued} recordings queued again.`, changed };
    },
  });
}
