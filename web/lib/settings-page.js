import { expiresSoon } from './claude-expiry.js';
import { formatWhen } from './status.js';
import { matchChips } from './chips.js';
import { renameMode } from './labels.js';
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

// Attendees and tags: rename, merge and delete a value across all recordings. Values go in as textContent only.
const LABELS = [{ name: 'attendees', kind: 'attendee', title: 'Attendees' }, { name: 'tags', kind: 'tag', title: 'Tags' }];
const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const recordings = (n) => `${n} ${n === 1 ? 'recording' : 'recordings'}`;
function labelList({ name, kind, title }) {
  let items = [];
  const filter = h('input', { type: 'search', id: `${name}-filter`, placeholder: `Filter ${title.toLowerCase()}`, autocomplete: 'off' });
  const list = h('ul', { className: 'labels' });
  const status = h('p', { role: 'status', id: `${name}-status` });
  const post = (action, body) => fetch(`/api/${name}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  async function reload(message) {
    const response = await fetch(`/api/${name}`);
    items = response.ok ? ((await response.json())[name] ?? []) : [];
    status.textContent = response.ok ? (message ?? '') : `Could not load ${title.toLowerCase()}.`;
    draw();
  }
  function draw() {
    const shown = filter.value.trim() ? new Set(matchChips(filter.value, items, [], Infinity)) : null;
    list.replaceChildren(...items.filter((x) => !shown || shown.has(x.value)).map(row));
  }
  function row(item) {
    const li = h('li');
    const view = () => {
      const edit = h('button', { type: 'button', className: 'icon', onclick: () => li.replaceChildren(...renaming()) });
      edit.append(h('span', { className: 'glyph g-edit' }));
      edit.setAttribute('aria-label', `Rename ${item.value}`);
      const del = h('button', { type: 'button', className: 'icon danger', onclick: () => li.replaceChildren(...removing()) });
      del.append(h('span', { className: 'glyph g-delete' }));
      del.setAttribute('aria-label', `Remove ${item.value}`);
      return [h('span', { className: 'value', textContent: item.value }), h('span', { className: 'count', textContent: `in ${recordings(item.count)}` }), edit, del];
    };
    const renaming = () => {
      const input = h('input', { type: 'text', value: item.value, maxLength: 64 });
      input.setAttribute('aria-label', `New name for ${item.value}`);
      const save = h('button', { type: 'submit', className: 'primary' });
      const note = h('span', { className: 'note' });
      const sync = () => {
        const mode = renameMode(items, item.value, input.value, kind);
        save.textContent = mode === 'merge' ? 'Merge' : 'Save';
        save.disabled = mode === 'same' || mode === 'invalid';
        note.textContent = mode === 'merge' ? 'This name exists. The two become one.' : '';
      };
      input.addEventListener('input', sync);
      sync();
      const form = h('form', { className: 'edit' }, input, save, h('button', { type: 'button', textContent: 'Cancel', onclick: () => li.replaceChildren(...view()) }), note);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const response = await post('rename', { from: item.value, to: input.value });
        if (!response.ok) { status.textContent = 'Rename failed.'; return; }
        await reload(`Renamed in ${recordings((await response.json()).changed)}.`);
      });
      queueMicrotask(() => input.focus());
      return [form];
    };
    const removing = () => [h('div', { className: 'confirm' },
      h('span', { className: 'value', textContent: `Remove ${item.value} from ${recordings(item.count)}?` }),
      h('button', {
        type: 'button', className: 'danger', textContent: 'Remove',
        onclick: async () => {
          const response = await post('delete', { value: item.value });
          if (!response.ok) { status.textContent = 'Remove failed.'; return; }
          await reload(`Removed from ${recordings((await response.json()).changed)}.`);
        },
      }),
      h('button', { type: 'button', textContent: 'Cancel', onclick: () => li.replaceChildren(...view()) }),
    )];
    li.append(...view());
    return li;
  }
  filter.addEventListener('input', draw);
  reload();
  return h('details', { open: true }, h('summary', { textContent: title }), h('label', { htmlFor: filter.id, className: 'vh', textContent: `Filter ${title.toLowerCase()}` }), filter, list, status);
}
$('labels').replaceChildren(...LABELS.map(labelList));
