import { viewModel, save, copy, remove } from '/lib/types-page.js';
const $ = (id) => document.getElementById(id);
const api = (method, path, body) => fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
let types = [];

async function load() {
  const response = await api('GET', '/api/types');
  if (!response.ok) { $('status').textContent = 'Could not load the types.'; return; }
  types = await response.json();
  render();
}

function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
const button = (text, cls, onclick) => el('button', { type: 'button', className: cls, textContent: text, onclick });

function render() {
  const list = $('types');
  list.replaceChildren(...viewModel(types).map((t) => {
    const card = el('section', { className: 'card' }, el('h2', { textContent: t.name }), el('p', { className: 'tattle', textContent: t.preview }), el('p', { role: 'alert' }));
    card.append(el('div', { className: 'actions' },
      button('Edit', '', () => form(card, types.find((x) => x.id === t.id))),
      button('Copy', '', async () => { await copy(t.id, { api }); await load(); }),
      button('Delete', 'danger', async () => {
        if (!confirm(`Delete ${t.name}?`)) return;
        const r = await remove(t.id, { api });
        if (r.inUse !== undefined) card.querySelector('[role=alert]').textContent = `Used by ${r.inUse} waiting recordings`;
        else await load();
      })));
    return card;
  }));
}

function form(host, type) {
  const f = el('form', { className: 'card' },
    el('label', { htmlFor: 'f-name', textContent: 'Name' }), el('input', { id: 'f-name', required: true, maxLength: 60, value: type?.name ?? '' }),
    el('p', { id: 'f-name-err', role: 'alert' }),
    el('label', { htmlFor: 'f-instr', textContent: 'Instructions' }), el('textarea', { id: 'f-instr', rows: 16, maxLength: 20000, value: type?.instructions ?? '' }),
    el('p', { id: 'f-instr-err', role: 'alert' }),
    el('label', { htmlFor: 'f-status', textContent: 'Status line (shown while writing)' }), el('input', { id: 'f-status', maxLength: 80, placeholder: 'Writing <name>', value: type?.statusLine ?? '' }),
    el('p', { id: 'f-status-err', role: 'alert' }),
    el('div', { className: 'actions' }, el('button', { type: 'submit', className: 'primary', textContent: 'Save' }), button('Cancel', '', () => { f.remove(); render(); })));
  f.querySelector('textarea').style.fontFamily = 'var(--font-mono)';
  f.onsubmit = async (event) => {
    event.preventDefault();
    const r = await save({ id: type?.id, name: $('f-name').value, instructions: $('f-instr').value, statusLine: $('f-status').value }, { api });
    if (r.ok) { await load(); return; }
    $('f-name-err').textContent = r.name ?? ''; $('f-instr-err').textContent = r.instructions ?? ''; $('f-status-err').textContent = r.statusLine ?? '';
  };
  if (host) host.replaceWith(f); else $('types').before(f);
  $('f-name').focus();
}
$('add').addEventListener('click', () => form(null, null));
load();
