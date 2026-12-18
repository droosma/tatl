// The Azure Speech and Claude cards. Each shows the state in one line and "Replace". A connection that is not set opens its form at once.
// Tatl does not test a connection, so no text here says that one works.
import { expiresSoon } from './claude-expiry.js';
import { formatWhen } from './status.js';
import { h, btn, field, json, mark } from './settings-dom.js';

/**
 * One connection card. `spec`: { id, title, tattle, row, current, form, fields, load, save, remove, confirmDelete }.
 * `load()` returns { text, ok, set, warning? }. `save()` returns { ok, message }.
 */
function card(spec) {
  const root = h('section', { className: 'card set-card', id: spec.id });
  const current = h('span', { id: spec.current, textContent: 'Loading…' });
  const row = h('p', { className: 'current', id: spec.row }, h('span', { className: 'orb', hidden: true }, h('span', { className: 'glyph', ariaHidden: 'true' })), current);
  const warning = spec.warning ? h('p', { id: spec.warning, role: 'alert' }) : h('p', { hidden: true });
  const status = h('p', { role: 'status', id: spec.status });
  const form = h('form', { id: spec.form, hidden: true });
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
  root.append(h('div', { className: 'set-head' }, h('img', { src: spec.img, alt: '', width: 56, height: 56 }), h('div', {}, h('h2', { textContent: spec.title }), h('p', { className: 'tattle', textContent: spec.tattle })), toggle), row, warning, form, status);

  function open(on, focus = true) {
    form.hidden = !on;
    toggle.textContent = on ? 'Cancel' : 'Replace';
    toggle.setAttribute('aria-expanded', String(on));
    if (on && focus) form.querySelector('input')?.focus();
  }
  async function refresh() {
    const r = await spec.load();
    current.textContent = r.text;
    warning.textContent = r.warning ?? '';
    mark(row, r.ok);
    toggle.hidden = !r.set;
    del.hidden = !r.set;
    open(!r.set, false); // not set: the form is open at once
  }
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const r = await spec.save();
    status.textContent = r.message;
    if (r.ok) { spec.cleared?.(); await refresh(); }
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
    api: '/api/settings/speech', confirmDelete: 'Delete the Speech connection and key?', fields: [field('endpoint', 'Endpoint', endpoint), field('key', 'Key', key)],
    cleared: () => { key.value = ''; },
    async load() {
      const response = await fetch('/api/settings/speech');
      if (response.status === 401) return text('Sign in on the home page first.');
      if (response.status === 403) return text('This user is not allowed.');
      if (response.status === 404) { endpoint.value = ''; return text('Not set. I cannot hear without it.'); }
      const c = await response.json();
      endpoint.value = c.endpoint;
      return { text: `${c.endpoint} ••••${c.keyLast4}`, ok: true, set: true };
    },
    async save() {
      const response = await json('PUT', '/api/settings/speech', { endpoint: endpoint.value, key: key.value });
      return response.ok ? { ok: true, message: 'Saved.' } : { ok: false, message: 'Rejected: use an https Azure Speech endpoint and a key of 16 to 128 characters without spaces.' };
    },
  });
}

export function claudeCard() {
  const token = h('input', { id: 'claude-token', type: 'password', minLength: 20, maxLength: 512, pattern: '\\S+', autocomplete: 'off' });
  return card({
    id: 'claude', img: '/icons/fairy-scribble.svg', title: 'Claude', tattle: 'My voice.', row: 'claudeRow', current: 'claude-current', form: 'claude-form', status: 'claude-status', del: 'claude-delete', warning: 'claude-warning',
    api: '/api/settings/claude', confirmDelete: 'Delete the Claude token?', fields: [field('claude-token', 'Token', token)],
    cleared: () => { token.value = ''; },
    async load() {
      const response = await fetch('/api/settings/claude');
      if (response.status === 404) return { text: 'Not set. I cannot tattle without it.', ok: false, set: false };
      if (!response.ok) return { text: 'Could not load the Claude settings.', ok: false, set: false };
      const c = await response.json();
      const soon = expiresSoon(c.expiresAbout);
      return { text: `••••${c.tokenLast4}. Expires about ${formatWhen(c.expiresAbout, false)}.`, ok: !soon, set: true, warning: soon ? 'The token expires soon. Run claude setup-token and save the new token.' : '' };
    },
    async save() {
      const response = await json('PUT', '/api/settings/claude', { token: token.value || null });
      if (!response.ok) return { ok: false, message: 'Rejected: save a token first.' };
      return { ok: true, message: `Saved. ${(await response.json()).requeued} recordings queued again.` };
    },
  });
}
