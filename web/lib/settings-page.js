import { expiresSoon } from './claude-expiry.js';
import { formatWhen } from './status.js';
import { stepRows, stepPayload, stepErrors } from './settings-steps.js';
const $ = (id) => document.getElementById(id);
// ok: the connection is set. Not ok: not set, load error, or the Claude token expires soon.
function mark(row, ok) {
  row.className = 'current ' + (ok ? 'tone-ok' : 'tone-attn');
  row.querySelector('.orb').hidden = false;
  row.querySelector('.glyph').className = 'glyph ' + (ok ? 'g-done' : 'g-blocked');
}
async function load() {
  const response = await fetch('/api/settings/speech');
  if (response.status === 401) { $('current').textContent = 'Sign in on the home page first.'; mark($('speechRow'), false); return; }
  if (response.status === 403) { $('current').textContent = 'This user is not allowed.'; mark($('speechRow'), false); return; }
  if (response.status === 404) { $('current').textContent = 'Not set. I cannot hear without it.'; mark($('speechRow'), false); return; }
  const c = await response.json();
  $('current').textContent = `${c.endpoint} ••••${c.keyLast4}`;
  $('endpoint').value = c.endpoint;
  mark($('speechRow'), true);
}
$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/settings/speech', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint: $('endpoint').value, key: $('key').value }),
  });
  $('status').textContent = response.ok ? 'Saved.' : 'Rejected: use an https Azure Speech endpoint and a key of 16 to 128 characters without spaces.';
  if (response.ok) { $('key').value = ''; await load(); }
});
$('delete').addEventListener('click', async () => {
  if (!confirm('Delete the Speech connection and key?')) return;
  const response = await fetch('/api/settings/speech', { method: 'DELETE' });
  $('status').textContent = response.ok ? 'Deleted.' : 'Delete failed.';
  if (response.ok) { $('endpoint').value = ''; await load(); }
});
load();

async function loadClaude() {
  const response = await fetch('/api/settings/claude');
  $('claude-warning').textContent = '';
  if (response.status === 404) { $('claude-current').textContent = 'Not set. I cannot tattle without it.'; mark($('claudeRow'), false); return; }
  if (!response.ok) { $('claude-current').textContent = 'Could not load the Claude settings.'; mark($('claudeRow'), false); return; }
  const c = await response.json();
  $('claude-current').textContent = `••••${c.tokenLast4}. Expires about ${formatWhen(c.expiresAbout, false)}.`;
  const soon = expiresSoon(c.expiresAbout);
  if (soon) $('claude-warning').textContent = 'The token expires soon. Run claude setup-token and save the new token.';
  mark($('claudeRow'), !soon);
}
$('claude-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const response = await fetch('/api/settings/claude', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: $('claude-token').value || null }),
  });
  if (!response.ok) { $('claude-status').textContent = 'Rejected: save a token first.'; return; }
  const { requeued } = await response.json();
  $('claude-token').value = '';
  await loadClaude();
  $('claude-status').textContent = `Saved. ${requeued} recordings queued again.`;
});
$('claude-delete').addEventListener('click', async () => {
  if (!confirm('Delete the Claude token?')) return;
  const response = await fetch('/api/settings/claude', { method: 'DELETE' });
  $('claude-status').textContent = response.ok ? 'Deleted.' : 'Delete failed.';
  if (response.ok) await loadClaude();
});
loadClaude();

function stepRow(row) {
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const id = `step-${row.step}`;
  const form = el('form', { className: 'step' });
  form.append(el('h3', { textContent: row.label }));
  if (row.canSwitchOff) form.append(el('label', { className: 'switch', htmlFor: `${id}-on` }, el('input', { id: `${id}-on`, type: 'checkbox', checked: row.enabled }), ' On'));
  const err = el('p', { id: `${id}-err`, role: 'alert' });
  const model = el('input', { id: `${id}-model`, type: 'text', value: row.model, maxLength: 64, required: true });
  model.setAttribute('list', 'model-suggestions');
  model.setAttribute('aria-describedby', err.id);
  form.append(el('label', { htmlFor: model.id, textContent: 'Model' }), model, err,
    el('div', { className: 'actions' }, el('button', { type: 'submit', className: 'primary', textContent: 'Save' })));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const on = form.querySelector('input[type=checkbox]');
    const response = await fetch(`/api/settings/steps/${row.step}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stepPayload({ enabled: on ? on.checked : true, model: model.value })),
    });
    const errors = response.status === 400 ? stepErrors((await response.json()).errors) : {};
    err.textContent = errors.model ?? errors.enabled ?? (response.ok ? '' : 'Could not save.');
    model.setAttribute('aria-invalid', String(Boolean(err.textContent)));
    $('steps-status').textContent = response.ok ? `Saved ${row.label}.` : '';
  });
  return form;
}
async function loadSteps() {
  const response = await fetch('/api/settings/steps');
  if (!response.ok) { $('steps-status').textContent = 'Could not load the steps.'; return; }
  $('steps').replaceChildren(...stepRows(await response.json()).map(stepRow));
}
loadSteps();
