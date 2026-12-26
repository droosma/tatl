import { ACCESS_CHANGED, REQUESTS, answerRequest, tellAccess } from './access.js';

// What the list keeps for the next page (see index-page.js) is per user: sign-out and a 401 remove it.
export const forgetKept = () => { sessionStorage.removeItem('tatl.peek'); sessionStorage.removeItem('tatl.list'); };
export const userKey = (me) => `${me?.provider}:${me?.userId}`;
export const displayName = (me) => me?.displayName || `github:${me?.userId}`;

export const isAdmin = (me) => me?.role === 'Admin';
export const badgeText = (count) => (count > 9 ? '9+' : count > 0 ? String(count) : '');
export const buttonName = (count) => (count > 0 ? `Profile, ${count} ${count === 1 ? 'person asks' : 'people ask'} for access` : 'Profile');
export const pictureUrl = (provider, id) => (provider === 'github' && id ? `/api/avatars/github/${encodeURIComponent(id)}` : null);
// The reasons of a 409 of the host when another action for the same person runs.
export const PERSON_REFUSALS = {
  clearing: 'The data of this person is being cleared. Try again in a moment.',
  busy: 'Another change for this person is running. Try again in a moment.',
};

export const answerLine = (name, add) => (add ? `${name} can use Tatl now.` : `${name} is not added.`);

const READ_EVERY = 60_000;

// Puts the picture in the round box, or the profile icon when there is none or it does not load.
function drawPicture(box, url, lazy = false) {
  const doc = box.ownerDocument;
  const glyph = doc.createElement('span');
  glyph.className = 'glyph g-profile';
  glyph.ariaHidden = 'true';
  if (!url) return box.replaceChildren(glyph);
  const img = doc.createElement('img');
  img.alt = '';
  if (lazy) img.loading = 'lazy'; // the menu is closed: load when it shows
  img.addEventListener('error', () => box.replaceChildren(glyph));
  img.src = url;
  box.replaceChildren(img);
}

// The access requests of an admin: the badge on the button and the block in the menu.
// The role and the list are read when the page opens, when the menu opens and when the window gets the focus,
// at most once a minute. A read that fails shows no badge and no error.
function startRequests(details, doc, win) {
  const section = details.querySelector('.requests');
  const [heading, list, status] = ['h2', 'ul', '[role="status"]'].map((s) => section.querySelector(s));
  const badge = details.querySelector('summary .badge');
  const name = details.querySelector('summary .vh');
  const rows = new Map(); // key → { li, done }
  let readAt = -Infinity;
  let answers = 0; // a list that was asked before an answer is old

  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(doc.createElement(tag), props);
    node.append(...children);
    return node;
  };

  function count() {
    const open = [...rows.values()].filter((r) => !r.done).length;
    badge.textContent = badgeText(open);
    badge.hidden = open === 0;
    name.textContent = buttonName(open);
    heading.hidden = open === 0;
    section.hidden = rows.size === 0;
  }

  function drop(key) {
    const { li } = rows.get(key);
    if (li.contains(doc.activeElement)) details.querySelector('summary').focus();
    li.remove();
    rows.delete(key);
  }

  async function answer(key, person, add) {
    const row = rows.get(key);
    if (!row || row.busy || row.done) return;
    row.busy = true;
    const buttons = [...row.li.querySelectorAll('button')];
    for (const b of buttons) b.setAttribute('aria-disabled', 'true'); // not disabled: the keyboard keeps its place
    row.li.querySelector('p')?.remove();
    status.textContent = '';
    const response = await answerRequest(person, add).catch(() => null);
    answers++;
    row.busy = false;
    if (response?.ok) {
      row.done = true;
      const line = el('p', { tabIndex: -1, textContent: answerLine(person.name || person.login || key, add) });
      const held = row.li.contains(doc.activeElement);
      const sign = el('span', { className: 'sign', ariaHidden: 'true', textContent: add ? '✓' : '✕' });
      row.li.dataset.mood = add ? 'done' : 'rest';
      row.li.replaceChildren(sign, line);
      if (held) line.focus(); // not the next button: a second Enter must not answer another person
      status.textContent = line.textContent;
    } else if (response?.status === 404) drop(key); // another admin answered
    else {
      for (const b of buttons) b.removeAttribute('aria-disabled');
      const reason = (await response?.json().catch(() => null))?.reason;
      const text = PERSON_REFUSALS[reason] ?? 'That did not work. Try again.';
      row.li.append(el('p', { textContent: text }));
      status.textContent = text;
    }
    count();
    if (response?.ok || response?.status === 404) {
      doc.dispatchEvent?.(new Event('tatl:settings')); // Settings reads the requests again
      tellAccess(doc, 'menu');
    }
  }

  function row(key, person) {
    const who = person.name || person.login || key;
    const picture = el('span', { className: 'avatar' });
    drawPicture(picture, pictureUrl(person.provider, person.id), true);
    const add = el('button', { type: 'button', className: 'btn mood', textContent: 'Add' });
    add.setAttribute('aria-label', `Add ${who}`);
    const deny = el('button', { type: 'button', className: 'icon-btn deny', title: 'Do not add' }, el('span', { ariaHidden: 'true', textContent: '✕' }));
    deny.setAttribute('aria-label', `Do not add ${who}`);
    add.addEventListener('click', () => answer(key, person, true));
    deny.addEventListener('click', () => answer(key, person, false));
    const text = el('span', { className: 'request-who' }, el('strong', { textContent: who }));
    // The login only when it says more than the name.
    if (person.login && person.login.toLowerCase() !== who.toLowerCase()) text.append(el('span', { textContent: person.login }));
    const li = el('li', { className: 'request' }, picture, text, el('span', { className: 'request-acts' }, add, deny));
    li.dataset.mood = 'ask';
    return li;
  }

  function show(people) {
    const open = new Map(people.map((p) => [`${p.provider}:${p.id}`, p]));
    for (const [key, r] of rows) {
      if (r.done ? open.has(key) : !open.has(key)) drop(key);
    }
    for (const [key, person] of open) {
      if (rows.has(key)) continue; // the row stays, with the keyboard on it
      const li = row(key, person);
      rows.set(key, { li });
      list.append(li);
    }
    count();
  }

  const get = async (url) => {
    const response = await fetch(url).catch(() => null);
    return response?.ok ? response.json().catch(() => null) : null;
  };

  async function read() {
    if (Date.now() - readAt < READ_EVERY) return;
    readAt = Date.now();
    const before = answers;
    const me = await get('/api/me');
    if (me) {
      const role = details.querySelector('.who .role');
      role.textContent = me.role ?? '';
      role.hidden = !me.role;
      details.querySelector('.users-link').hidden = !isAdmin(me);
    }
    const people = isAdmin(me) ? await get(REQUESTS) : null;
    if (before === answers) show(Array.isArray(people) ? people : []);
  }

  details.addEventListener('toggle', () => {
    if (details.open) return read();
    for (const [key, r] of rows) if (r.done) drop(key); // the lines were read
    status.textContent = '';
    count();
  });
  win.addEventListener('focus', read);
  // The Users page answered or added: the badge follows at once, and a read that runs is old.
  doc.addEventListener(ACCESS_CHANGED, (e) => {
    if (e.detail === 'menu') return;
    answers++;
    readAt = -Infinity;
    read();
  });
  read();
}

// Fills the picture and the name, starts the access requests and closes the menu on Escape
// (focus returns to the toggle) and on a click outside it.
export function initProfileMenu({ details, doc = document, win = window, me }) {
  details.querySelector('.who strong').textContent = displayName(me);
  for (const box of details.querySelectorAll('summary .avatar, .who .avatar')) drawPicture(box, pictureUrl(me?.provider, me?.userId));
  details.querySelector('form')?.addEventListener('submit', forgetKept);
  startRequests(details, doc, win);
  // On Settings this line only changes the section: no new page closes the menu.
  details.querySelector('a[href="/settings.html#data"]')?.addEventListener('click', () => {
    details.open = false;
    details.querySelector('summary').focus();
  });
  const close = () => { details.open = false; };
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !details.open) return;
    close();
    details.querySelector('summary').focus();
  });
  // The path of the event, not contains(target): a press can remove its own element from the menu.
  doc.addEventListener('click', (e) => { if (!e.composedPath().includes(details)) close(); });
  return { close };
}
