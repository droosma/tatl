// The Users page of an admin: add a person, change the role, remove, let in again and clear data.
// usersModel is pure. startUsersPage draws it. Names go in with textContent only.
import { h, btn, json } from './settings-dom.js';
import { pictureUrl, PERSON_REFUSALS } from './profile-menu.js';

export const clearQuestion = (name) => `This deletes all recordings, settings and saved keys of ${name}. You cannot undo it.`;

const LAST_ADMIN = 'The last admin must stay. Make another person an admin first.';
const REASONS = {
  'last-admin': LAST_ADMIN,
  'not-blocked': 'This person has access again. Nothing was deleted.',
  ...PERSON_REFUSALS,
};
const ADD_REASONS = { 'not-found': 'GitHub has no account of a person with this name.', 'github-unavailable': 'GitHub does not answer. Try again later.', ...PERSON_REFUSALS };
const LABELS = { 'make-admin': 'Make admin', 'make-user': 'Make user', remove: 'Remove', 'let-in': 'Let in again', clear: 'Clear data' };
const CHANGES = { 'make-admin': { role: 'admin' }, 'make-user': { role: 'user' }, remove: { status: 'blocked' }, 'let-in': { status: 'active' } };

/** The rows in page order: people with access by name, then removed people by name, each with its labels and allowed actions. */
export function usersModel(list) {
  const admins = list.filter((u) => u.status === 'active' && u.role === 'Admin').length;
  return list.map((u) => {
    const removed = u.status === 'blocked';
    const lastAdmin = !removed && u.role === 'Admin' && admins === 1;
    return {
      key: `${u.provider}:${u.id}`,
      provider: u.provider,
      id: u.id,
      name: u.name || u.login || `${u.provider}:${u.id}`,
      login: u.login ?? '',
      role: u.role === 'Admin' ? 'Admin' : 'User',
      isMe: u.isMe,
      removed,
      lastAdmin,
      actions: removed ? ['let-in', 'clear'] : lastAdmin ? [] : [u.role === 'Admin' ? 'make-user' : 'make-admin', 'remove'],
    };
  }).sort((a, b) => a.removed - b.removed || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.key.localeCompare(b.key));
}

/** The add form and the list, inside an element with the id "users". startUsersPage fills them. */
export function usersCards() {
  const input = h('input', { id: 'login', required: true, maxLength: 40, autocomplete: 'off', spellcheck: false });
  input.setAttribute('autocapitalize', 'none');
  const people = h('section', { className: 'card set-card set-wide' }, h('p', { role: 'alert', id: 'list-error' }), h('ul', { id: 'user-list' }));
  people.setAttribute('aria-label', 'People');
  return h('div', { className: 'set-grid' },
    h('section', { className: 'card set-card set-wide' },
      h('form', { id: 'add-form' }, h('label', { htmlFor: 'login', textContent: 'GitHub user name' }),
        h('div', { className: 'add-line' }, input, h('button', { type: 'submit', className: 'primary', id: 'add', textContent: 'Add' }))),
      h('p', { role: 'alert', id: 'add-error' }), h('p', { role: 'status', id: 'users-status' })),
    people);
}

export function startUsersPage(doc = document, loc = location) {
  const $ = (id) => doc.getElementById(id);
  const [main, form, input, add, addError, status, listError, people] = ['users', 'add-form', 'login', 'add', 'add-error', 'users-status', 'list-error', 'user-list'].map($);
  let rows = [];
  let reads = 0; // only the newest read of the list is drawn
  let asking = null; // the key of the row with the open question
  let adding = false;
  const busy = new Set();
  const errors = new Map();

  // null: no answer. 401 and 403 leave the page: sign in again, or this person is no admin (any more).
  async function call(request) {
    const response = await request.catch(() => null);
    if (response?.status === 401) loc.reload();
    else if (response?.status === 403) loc.replace('/');
    else return response;
    return new Promise(() => {}); // the page is going away
  }
  const reasonOf = async (response) => (await response?.json().catch(() => null))?.reason;

  async function read() {
    const mine = ++reads;
    const response = await call(fetch('/api/users'));
    const list = response?.ok ? await response.json().catch(() => null) : null;
    if (mine !== reads) return;
    listError.textContent = list ? '' : 'Could not load the people. Load the page again.';
    if (list) {
      rows = usersModel(list);
      for (const key of errors.keys()) if (!rows.some((r) => r.key === key)) errors.delete(key);
    }
    main.hidden = false;
    draw();
  }
  const changed = () => main.dispatchEvent?.(new Event('tatl:settings', { bubbles: true })); // Settings marks access requests

  function picture(row) {
    const box = h('span', { className: 'avatar user-picture' });
    const glyph = () => h('span', { className: 'glyph g-profile', ariaHidden: 'true' });
    const url = pictureUrl(row.provider, row.id);
    if (!url) { box.append(glyph()); return box; }
    const img = h('img', { alt: '', width: 40, height: 40, src: url });
    img.addEventListener('error', () => img.replaceWith(glyph()));
    box.append(img);
    return box;
  }

  function button(row, action, onclick, text = LABELS[action], className = '') {
    const b = btn(text, onclick, className);
    b.dataset.action = action;
    b.setAttribute('aria-label', `${text}: ${row.name}`);
    if (busy.has(row.key)) b.setAttribute('aria-disabled', 'true'); // not disabled: the keyboard keeps its place
    return b;
  }

  function item(row) {
    const tags = h('span', { className: 'user-tags' }, h('span', { className: 'chip tone-muted', textContent: row.role }));
    if (row.isMe) tags.append(h('span', { className: 'chip tone-work', textContent: 'You' }));
    if (row.removed) tags.append(h('span', { className: 'chip tone-muted', textContent: 'Removed' }));
    const who = h('div', { className: 'user-who' }, h('strong', { textContent: row.name }), h('span', { className: 'muted', textContent: row.login }), tags);
    const actions = h('div', { className: 'user-actions' });
    if (row.lastAdmin) actions.append(h('span', { className: 'muted', textContent: 'Last admin' }));
    if (asking !== row.key) actions.append(...row.actions.map((a) => button(row, a, () => press(row, a), LABELS[a], a === 'remove' || a === 'clear' ? 'danger' : '')));
    const li = h('li', { className: row.removed ? 'user removed' : 'user' }, picture(row), who, actions);
    li.dataset.key = row.key;
    li.setAttribute('aria-busy', String(busy.has(row.key)));
    if (asking === row.key) {
      const question = h('div', { className: 'user-question' }, h('p', { textContent: clearQuestion(row.name) }),
        button(row, 'clear-yes', () => send(row, 'clear'), LABELS.clear, 'danger'), button(row, 'cancel', () => cancel(row), 'Cancel'));
      question.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(row); });
      li.append(question);
    }
    if (busy.has(row.key)) li.append(h('p', { className: 'user-note muted', textContent: 'Working…' }));
    if (errors.has(row.key)) li.append(h('p', { className: 'user-note', role: 'alert', textContent: errors.get(row.key) }));
    return li;
  }

  const find = (key, action) => {
    const li = [...people.children].find((e) => e.dataset.key === key);
    return (action && li?.querySelector(`[data-action="${action}"]`)) || li?.querySelector('button');
  };
  // A draw makes new buttons: keep the keyboard place, or go to the name field when the row has no button.
  function draw() {
    const held = people.contains(doc.activeElement) ? { key: doc.activeElement.closest('li').dataset.key, action: doc.activeElement.dataset.action } : null;
    people.replaceChildren(...rows.map(item));
    if (held) (find(held.key, held.action) ?? input).focus();
  }

  function press(row, action) {
    if (busy.has(row.key)) return;
    if (action !== 'clear') return send(row, action);
    asking = row.key;
    errors.delete(row.key);
    draw();
    find(row.key, 'cancel')?.focus(); // a second Enter must not delete
  }
  function cancel(row) {
    if (busy.has(row.key)) return; // the DELETE runs: closing the question would look like a cancel
    asking = null;
    draw();
    find(row.key, 'clear')?.focus();
  }

  async function send(row, action) {
    if (busy.has(row.key)) return;
    busy.add(row.key);
    errors.delete(row.key);
    status.textContent = '';
    draw();
    const url = `/api/users/${encodeURIComponent(row.provider)}/${encodeURIComponent(row.id)}`;
    const response = await call(action === 'clear' ? fetch(`${url}/data`, { method: 'DELETE' }) : json('PATCH', url, CHANGES[action]));
    if (!response?.ok) {
      const reason = await reasonOf(response);
      // The next list has no row for this person, so the page says it.
      if (reason === 'not-found') status.textContent = `${row.name} is not in the list any more.`;
      else errors.set(row.key, REASONS[reason] ?? 'That did not work. Try again.');
    } else if (action === 'clear') status.textContent = `Cleared the data of ${row.name}.`;
    if (asking === row.key) asking = null;
    await read();
    changed();
    busy.delete(row.key);
    draw();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const login = input.value.trim().replace(/^@/, '');
    if (adding || !login) return;
    adding = true;
    add.setAttribute('aria-disabled', 'true');
    addError.textContent = '';
    status.textContent = 'Adding…';
    const response = await call(json('POST', '/api/users', { login }));
    if (response?.ok) {
      input.value = '';
      await read();
      status.textContent = `Added ${login}.`;
      changed();
    } else {
      status.textContent = '';
      addError.textContent = ADD_REASONS[await reasonOf(response)] ?? 'Could not add the person. Try again.';
    }
    adding = false;
    add.removeAttribute('aria-disabled');
  });

  read();
}
