// The Users section of an admin (users.html and Settings): who asks for access, add a person, who can come in, who is removed.
// usersModel and askModel are pure. startUsersPage draws them. Names go in with textContent only.
import { h, btn, json } from './settings-dom.js';
import { pictureUrl, answerLine, PERSON_REFUSALS } from './profile-menu.js';
import { ACCESS_CHANGED, REQUESTS, answerRequest, tellAccess } from './access.js';
import { recentWhen } from './status.js';

export const clearQuestion = (name) => `Delete all recordings, settings and keys of ${name}? You cannot undo it.`;

const LAST_ADMIN = 'The last admin must stay. Make another person an admin first.';
const REASONS = {
  'last-admin': LAST_ADMIN,
  'not-blocked': 'This person has access again. Nothing was deleted.',
  ...PERSON_REFUSALS,
};
const ADD_REASONS = { 'not-found': 'GitHub has no account of a person with this name.', 'github-unavailable': 'GitHub does not answer. Try again later.', ...PERSON_REFUSALS };
const LABELS = { 'make-admin': 'Make admin', 'make-user': 'Make user', remove: 'Remove', 'let-in': 'Let in again', clear: 'Clear data' };
const CHANGES = { 'make-admin': { role: 'admin' }, 'make-user': { role: 'user' }, remove: { status: 'blocked' }, 'let-in': { status: 'active' } };
const DONE = {
  'make-admin': (name) => `${name} is an admin now.`,
  'make-user': (name) => `${name} is a user now.`,
  remove: (name) => `${name} is removed.`,
  'let-in': (name) => `${name} can use Tatl again.`,
  clear: (name) => `The data of ${name} is gone.`,
};
const IN_MENU = ['make-admin', 'make-user', 'remove'];
const SAY_FOR = 4000;

const nameOf = (u) => u.name || u.login || `${u.provider}:${u.id}`;
// The login stands next to the name only when it says something else.
const loginOf = (u) => (u.login && u.login.toLowerCase() !== nameOf(u).toLowerCase() ? u.login : '');
const line = (...parts) => parts.filter(Boolean).join(', ');

/** The rows in page order: people with access by name, then removed people by name, each with its line and allowed actions. */
export function usersModel(list) {
  const admins = list.filter((u) => u.status === 'active' && u.role === 'Admin').length;
  return list.map((u) => {
    const removed = u.status === 'blocked';
    const role = u.role === 'Admin' ? 'Admin' : 'User';
    const lastAdmin = !removed && role === 'Admin' && admins === 1;
    return {
      key: `${u.provider}:${u.id}`,
      provider: u.provider,
      id: u.id,
      name: nameOf(u),
      meta: removed ? line(loginOf(u), 'Their recordings are kept') : line(loginOf(u), role, u.isMe && 'you'),
      removed,
      lastAdmin,
      actions: removed ? ['let-in', 'clear'] : lastAdmin ? [] : [role === 'Admin' ? 'make-user' : 'make-admin', 'remove'],
    };
  }).sort((a, b) => a.removed - b.removed || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.key.localeCompare(b.key));
}

/** The open access requests, in the order of the server. `key` is the one of the row that an Add makes. */
export function askModel(list) {
  return list.map((u) => ({
    key: `${u.provider}:${u.id}`,
    provider: u.provider,
    id: u.id,
    name: nameOf(u),
    meta: line(loginOf(u), u.date && `Asked ${recentWhen(u.date)}`),
  }));
}

// A title with its count at the right edge.
const heading = (title, count) => h('h2', {}, `${title} `, count);

/** The parts of the section, inside an element with the id "users". startUsersPage fills them. */
export function usersCards() {
  const input = h('input', { id: 'login', required: true, maxLength: 40, autocomplete: 'off', spellcheck: false, placeholder: 'GitHub user name' });
  input.setAttribute('autocapitalize', 'none');
  const status = h('p', { className: 'toast', id: 'users-status' });
  status.setAttribute('role', 'status');
  return h('div', { className: 'users' },
    h('section', { className: 'user-part', id: 'asks', hidden: true }, heading('Asks for access', h('span', { className: 'muted', id: 'ask-count' })), h('ul', { id: 'ask-list' })),
    h('section', { className: 'user-part' },
      h('form', { id: 'add-form' }, h('label', { htmlFor: 'login', textContent: 'Add a person' }),
        h('div', { className: 'add-box' }, input, h('button', { type: 'submit', id: 'add', textContent: 'Add' }))),
      h('p', { role: 'alert', id: 'add-error' })),
    h('p', { role: 'alert', id: 'list-error' }),
    h('div', { id: 'user-list' }),
    status);
}

export function startUsersPage(doc = document, loc = location) {
  const $ = (id) => doc.getElementById(id);
  const [main, form, input, add, addError, status, listError, asksPart, askList, people] =
    ['users', 'add-form', 'login', 'add', 'add-error', 'users-status', 'list-error', 'asks', 'ask-list', 'user-list'].map($);
  let rows = [];
  let asks = [];
  let reads = 0; // only the newest read of the lists is drawn
  let asking = null; // the key of the row with the open question
  let menu = null; // the key of the row with the open menu
  let adding = false;
  let sayTimer;
  const busy = new Set();
  const errors = new Map();
  const spot = h('span', { className: 'ask-seat' }); // her seat, at the first request
  spot.dataset.perch = '';

  // A final message goes after a while. A progress text (`running`) stays until the next one.
  function say(text, running = false) {
    status.textContent = text;
    clearTimeout(sayTimer);
    if (!running) sayTimer = setTimeout(() => { status.textContent = ''; }, SAY_FOR);
  }
  // She sits at an open request while the section is on screen.
  const seatHer = () => import('/lib/light-boot.js').then((m) => m.light).then(({ seat }) => (spot.isConnected && main.getClientRects().length ? seat(spot, 'ask') : seat(null)));

  // null: no answer. 401 and 403 leave the page: sign in again, or this person is no admin (any more).
  async function call(request) {
    const response = await request.catch(() => null);
    if (response?.status === 401) loc.reload();
    else if (response?.status === 403) loc.replace('/');
    else return response;
    return new Promise(() => {}); // the page is going away
  }
  const reasonOf = async (response) => (await response?.json().catch(() => null))?.reason;
  const get = async (url) => {
    const response = await call(fetch(url));
    return response?.ok ? response.json().catch(() => null) : null;
  };

  async function read() {
    const mine = ++reads;
    const [list, requests] = await Promise.all([get('/api/users'), get(REQUESTS)]);
    if (mine !== reads) return;
    listError.textContent = !list ? 'Could not load the people. Load the page again.' : requests ? '' : 'Could not load who asks for access. Load the page again.';
    if (list) rows = usersModel(list);
    if (requests) asks = askModel(requests);
    if (list && requests) for (const key of errors.keys()) if (![...rows, ...asks].some((r) => r.key === key)) errors.delete(key);
    main.hidden = false;
    draw();
  }
  // Settings marks access requests, and the badge of the profile menu follows.
  const changed = () => {
    main.dispatchEvent?.(new Event('tatl:settings', { bubbles: true }));
    tellAccess(doc, 'page');
  };

  function picture(row) {
    const box = h('span', { className: 'avatar' });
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

  // The "..." of a person with access: Make admin or Make user, and Remove.
  function more(row) {
    const toggle = btn('', () => openMenu(menu === row.key ? null : row.key), 'icon-btn');
    toggle.append(h('span', { ariaHidden: 'true', textContent: '⋯' }));
    toggle.dataset.action = 'more';
    toggle.setAttribute('aria-label', `Change ${row.name}`);
    toggle.setAttribute('aria-expanded', String(menu === row.key));
    const items = h('div', { className: 'menu', hidden: menu !== row.key },
      ...row.actions.map((a) => button(row, a, () => press(row, a), LABELS[a], a === 'remove' ? 'menu-danger' : '')));
    const box = h('div', { className: 'user-more' }, toggle, items);
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || menu !== row.key) return;
      openMenu(null);
      find(row.key, 'more')?.focus();
    });
    return box;
  }
  function openMenu(key) {
    menu = key;
    draw();
  }

  function entry(row, className, ...kids) {
    const li = h('li', { className }, picture(row), h('div', { className: 'user-who' }, h('strong', { textContent: row.name }), h('span', { className: 'muted', textContent: row.meta })), ...kids);
    li.dataset.key = row.key;
    li.setAttribute('aria-busy', String(busy.has(row.key)));
    return li;
  }
  function notes(li, row) {
    if (busy.has(row.key)) li.append(h('p', { className: 'user-note muted', textContent: 'Working…' }));
    if (errors.has(row.key)) li.append(h('p', { className: 'user-note', role: 'alert', textContent: errors.get(row.key) }));
    return li;
  }

  function request(row, first) {
    const yes = btn('Add', () => answer(row, true), 'primary');
    yes.dataset.action = 'add';
    yes.setAttribute('aria-label', `Add ${row.name}`);
    const no = btn('', () => answer(row, false), 'icon-btn');
    no.append(h('span', { ariaHidden: 'true', textContent: '✕' }));
    no.dataset.action = 'deny';
    no.title = 'Do not add';
    no.setAttribute('aria-label', `Do not add ${row.name}`);
    if (busy.has(row.key)) for (const b of [yes, no]) b.setAttribute('aria-disabled', 'true');
    return notes(entry(row, 'ask', ...(first ? [spot] : []), yes, no), row);
  }

  function item(row) {
    const kids = [];
    if (row.lastAdmin) kids.push(h('span', { className: 'muted user-last', textContent: 'The last admin stays.' }));
    else if (!row.removed) kids.push(more(row));
    else if (asking !== row.key) {
      kids.push(h('div', { className: 'user-actions' },
        ...row.actions.map((a) => button(row, a, () => press(row, a), LABELS[a], a === 'clear' ? 'quiet quiet-danger' : 'quiet'))));
    }
    const li = entry(row, row.removed ? 'user removed' : 'user', ...kids);
    if (asking === row.key) {
      const question = h('div', { className: 'user-question' }, h('p', { textContent: clearQuestion(row.name) }),
        button(row, 'cancel', () => cancel(row), 'Keep'), button(row, 'clear-yes', () => send(row, 'clear'), 'Delete it all', 'danger'));
      question.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(row); });
      li.append(question);
    }
    return notes(li, row);
  }

  function part(title, list) {
    return h('section', { className: 'user-part' }, heading(title, h('span', { className: 'muted', textContent: list.length })), h('ul', {}, ...list.map(item)));
  }

  const rowAt = (key) => [...main.querySelectorAll('li')].find((e) => e.dataset.key === key);
  const find = (key, action) => {
    const li = rowAt(key);
    const wanted = IN_MENU.includes(action) ? 'more' : action; // a menu item is out of sight after its press
    return (wanted && li?.querySelector(`[data-action="${wanted}"]`)) || li?.querySelector('button');
  };
  // The focused row and control, or null when the keyboard is not in a row.
  const heldPlace = () => {
    const li = doc.activeElement?.closest?.('li');
    return li && main.contains(li) ? { key: li.dataset.key, action: doc.activeElement.dataset.action } : null;
  };
  // A draw makes new buttons: keep the keyboard place, or go to the name field when the row has no button.
  function draw() {
    const held = heldPlace();
    const inMenu = held && menu === held.key && IN_MENU.includes(held.action);
    asksPart.hidden = asks.length === 0;
    $('ask-count').textContent = asks.length;
    askList.replaceChildren(...asks.map((a, i) => request(a, i === 0)));
    const removed = rows.filter((r) => r.removed);
    const active = rows.filter((r) => !r.removed);
    people.replaceChildren(...(active.length ? [part('Can come in', active)] : []), ...(removed.length ? [part('Removed', removed)] : []));
    if (held) ((inMenu ? rowAt(held.key)?.querySelector(`[data-action="${held.action}"]`) : find(held.key, held.action)) ?? input).focus();
    seatHer();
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
    say('');
    if (menu === row.key) {
      find(row.key, 'more')?.focus();
      menu = null;
    }
    draw();
    const url = `/api/users/${encodeURIComponent(row.provider)}/${encodeURIComponent(row.id)}`;
    const response = await call(action === 'clear' ? fetch(`${url}/data`, { method: 'DELETE' }) : json('PATCH', url, CHANGES[action]));
    let said = '';
    if (!response?.ok) {
      const reason = await reasonOf(response);
      // The next list has no row for this person, so the page says it.
      if (reason === 'not-found') said = `${row.name} is not in the list any more.`;
      else errors.set(row.key, REASONS[reason] ?? 'That did not work. Try again.');
    } else said = DONE[action](row.name);
    if (asking === row.key) asking = null;
    await read();
    changed();
    busy.delete(row.key);
    draw();
    // In the same step as the draw: a screen reader must not hear "done" while the row refuses a press.
    if (said) say(said);
  }

  async function answer(row, yes) {
    if (busy.has(row.key)) return;
    busy.add(row.key);
    errors.delete(row.key);
    say('');
    draw();
    const response = await call(answerRequest(row, yes));
    let said = '';
    if (response?.ok) said = answerLine(row.name, yes);
    else if (response?.status === 404) said = `${row.name} is not in the list any more.`; // another admin answered
    else errors.set(row.key, PERSON_REFUSALS[await reasonOf(response)] ?? 'That did not work. Try again.');
    const held = heldPlace()?.key === row.key;
    await read();
    changed();
    busy.delete(row.key);
    draw();
    if (said) say(said);
    // Never to the next request: a second Enter must not answer another person.
    if (held && !asks.some((a) => a.key === row.key)) (find(row.key, 'more') ?? input).focus();
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const login = input.value.trim().replace(/^@/, '');
    if (adding || !login) return;
    adding = true;
    add.setAttribute('aria-disabled', 'true');
    addError.textContent = '';
    say('Adding…', true);
    const response = await call(json('POST', '/api/users', { login }));
    if (response?.ok) {
      const added = await response.json().catch(() => null);
      input.value = '';
      await read();
      say(answerLine(added?.name || login, true));
      changed();
    } else {
      say('');
      addError.textContent = ADD_REASONS[await reasonOf(response)] ?? 'Could not add the person. Try again.';
    }
    adding = false;
    add.removeAttribute('aria-disabled');
  });

  // A press outside closes the menu. The path of the event: the press can draw its own element away.
  doc.addEventListener('click', (e) => { if (menu && !e.composedPath().some((el) => el.classList?.contains('user-more'))) openMenu(null); });
  doc.addEventListener(ACCESS_CHANGED, (e) => { if (e.detail === 'menu') read(); });
  new ResizeObserver(seatHer).observe(main); // Settings hides the section: she goes home
  read();
}
