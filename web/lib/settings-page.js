// The Settings page: the list of sections and one section. Under 700 px the list is the page and a section opens with Back.
// The section is in the address (#people). A section is built when it opens the first time and is then kept.
// users.html is this frame with Users selected: its links lead to the other sections on settings.html.
// A type of "What I write" has its own address (#types/<id>): `shown` is this whole route, so that Back closes the editor.
import { SECTIONS, sectionsFor, sectionOf } from './settings-sections.js';
import { isAdmin } from './profile-menu.js';
import { h } from './settings-dom.js';
import { seatKeeper } from './settings-seat.js';
import { light } from '/lib/light-boot.js';
import { groundLoaded } from './backdrop.js';

const UNSAVED = 'You have text that is not saved. Leave this section?';
const $ = (id) => document.getElementById(id);
const [frame, nav, title, cards] = ['settings', 'sections', 'title', 'cards'].map($);
const back = document.querySelector('a.backlink');
const phone = matchMedia('(max-width: 699px)');

const own = location.pathname === '/users.html';
const me = await fetch('/api/me').then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (own && me && !isAdmin(me)) {
  location.replace('/');
  await new Promise(() => {}); // the page is going away
}
const admin = own || isAdmin(me); // users.html without an answer of /api/me: the API still refuses who is no admin
const sectionIn = (route) => route?.split('/')[0] ?? null;
function current() {
  if (own) return 'users';
  const id = sectionOf(location.hash, { admin, phone: phone.matches });
  const part = id === 'types' && location.hash.split('/')[1];
  return part ? `${id}/${part}` : id;
}
const boxes = new Map(); // id -> the built section
let shown = null; // the route of the section on screen, null: the list
let at = history.state?.i ?? 0; // the place in the history of this page, to undo a Back that the owner refuses
let undone = null; // what to do when an undo of Back has arrived

// Text that a save would send and that is not saved: every card keeps the stored text in defaultValue.
const unsaved = () => [...(boxes.get(sectionIn(shown))?.querySelectorAll('input:not([type=search]):not([type=checkbox]), textarea') ?? [])]
  .filter((el) => !el.closest('[hidden]') && el.value !== el.defaultValue);

// The question of a changed type. The other sections ask with the dialog of the browser. Each question has its own dialog:
// its close event comes later, and must not answer the next question.
function ask() {
  if (document.querySelector('.leave-dialog[open]')) return Promise.resolve(false);
  const stay = h('button', { type: 'button', textContent: 'Stay', autofocus: true });
  const leave = h('button', { type: 'button', textContent: 'Leave', className: 'danger' });
  const box = h('dialog', { className: 'dialog leave-dialog' }, h('h2', { textContent: 'Leave without saving?' }), h('div', { className: 'actions' }, stay, leave));
  box.setAttribute('aria-label', 'Leave without saving?');
  stay.onclick = () => box.close();
  leave.onclick = () => box.close('leave');
  document.body.append(box);
  box.showModal();
  return new Promise((done) => box.addEventListener('close', () => { box.remove(); done(box.returnValue === 'leave'); }, { once: true }));
}

/** Runs `move` when the section on screen may be left. A yes puts the stored text back. `done` hears the answer. */
function leaveThen(move, done = () => {}) {
  const fields = unsaved();
  const answer = (yes) => {
    if (yes) {
      for (const el of fields) { el.value = el.defaultValue; el.dispatchEvent(new Event('input', { bubbles: true })); }
      move();
    }
    done(yes);
  };
  if (!fields.length) answer(true);
  else if (sectionIn(shown) === 'types') ask().then(answer);
  else answer(confirm(UNSAVED));
}

// Under 700 px she sits at the row Users while somebody asks for access.
const askSpot = h('span', { className: 'set-perch', ariaHidden: 'true', hidden: true });
askSpot.dataset.perch = '';

const links = new Map(sectionsFor(admin).map((s) => {
  const value = h('span', { className: 'set-value' });
  const mark = h('span', { className: 'set-dot', hidden: true });
  const link = h('a', { className: 'set-link', href: own ? `/settings.html#${s.id}` : `#${s.id}` }, h('span', { className: 'set-icon' }, h('span', { className: `glyph g-${s.icon}`, ariaHidden: 'true' })),
    h('span', { className: 'set-label' }, h('span', { textContent: s.title }), value), mark, ...(s.id === 'users' ? [askSpot] : []), h('span', { className: 'glyph g-chevron-right', ariaHidden: 'true' }));
  if (!own) link.addEventListener('click', (event) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; // a new tab
    event.preventDefault();
    go(s.id);
  });
  return [s.id, { link, value, mark }];
}));
nav.append(...[...links.values()].map((l) => l.link));

// The fairy sits at a connection that needs you or is tested, and at a trial while it is written. Else she is at home.
const seatHer = seatKeeper(
  () => [...boxes.get(sectionIn(shown))?.querySelectorAll('.conn[data-state], .set-trial[data-state]:not([hidden])') ?? []]
    .map((el) => ({ id: el.id || 'trial', state: el.dataset.state, perch: el.querySelector('[data-perch]') })),
  (row, mood) => light.then((l) => {
    const asks = !row && !shown && phone.matches && !askSpot.hidden;
    l.seat(row?.perch ?? (asks ? askSpot : null), asks ? 'ask' : mood);
  }),
);
document.addEventListener('tatl:seat', seatHer);

// What the rows and the marks say now. Only the newest read is drawn.
const PATHS = { speech: '/api/settings/speech', claude: '/api/settings/claude', onedrive: '/api/settings/onedrive', steps: '/api/settings/steps', types: '/api/types', attendees: '/api/attendees', tags: '/api/tags', users: '/api/users', requests: '/api/access-requests', update: '/api/update' };
let reads = 0;
async function readValues() {
  const mine = ++reads;
  const list = sectionsFor(admin).filter((s) => phone.matches || s.alert); // the wide list shows no values, only marks
  const data = Object.fromEntries(await Promise.all(list.flatMap((s) => s.reads).map(async (key) => {
    const response = await fetch(PATHS[key]).catch(() => null);
    if (response?.status === 404) return [key, false];
    const body = response?.ok ? await response.json().catch(() => null) : null;
    return [key, key === 'attendees' || key === 'tags' ? body?.[key] ?? null : body];
  })));
  if (mine !== reads) return;
  for (const s of list) {
    const { link, value, mark } = links.get(s.id);
    value.textContent = s.value(data);
    const alert = s.alert?.(data) ?? '';
    mark.textContent = alert;
    mark.hidden = !alert;
    if (s.id === 'users') askSpot.hidden = !alert;
    if (alert) link.setAttribute('aria-description', 'needs you');
    else link.removeAttribute('aria-description');
  }
  if (!shown) seatHer(); // the list: a section seats her by itself
}

function render() {
  const route = current();
  const id = sectionIn(route);
  const section = SECTIONS.find((s) => s.id === id);
  const reopened = sectionIn(shown) !== id;
  shown = route;
  frame.dataset.view = section ? 'section' : 'list';
  title.textContent = section?.title ?? 'Settings';
  for (const [key, box] of boxes) box.hidden = key !== id;
  if (section && !boxes.has(id)) {
    const box = h('div', { className: 'set-section' });
    box.dataset.section = id;
    box.append(...section.build());
    boxes.set(id, box);
    cards.append(box);
    section.start?.();
  } else if (section && reopened) {
    for (const card of boxes.get(id).children) card.reopen?.();
  }
  const part = route?.split('/')[1] ?? '';
  const heading = section && boxes.get(id).firstElementChild.route?.(part);
  if (shown !== route) return; // the address named a type that is gone: route() has drawn the list
  if (heading) title.textContent = heading;
  for (const [key, { link }] of links) {
    if (key === id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  // On a phone the Back of a section goes to the list, and the Back of an editor to its types, not to the recordings.
  const inner = phone.matches && !!section;
  back.href = !inner ? '/' : part ? '/settings.html#types' : '/settings.html';
  back.querySelector('.back-text').textContent = !inner ? 'Recordings' : part ? 'All types' : 'Settings';
  // A new section is a new screen: the ground looks again, after the values of the list when they are read.
  if (!phone.matches || !section) readValues().then(groundLoaded);
  else groundLoaded();
  seatHer();
}

// A new view starts at its top. On a phone the pressed row is gone, so the keyboard moves with the view.
function arrive(from) {
  render();
  scrollTo(0, 0);
  if (!phone.matches && !shown?.includes('/') && !from?.includes('/')) return;
  if (shown) title.focus({ preventScroll: true });
  else links.get(sectionIn(from))?.link.focus();
}

function go(route) {
  if (route === shown) { // on screen as the fallback: the address still gets its name
    if (location.hash !== `#${route}`) history.replaceState(history.state, '', `#${route}`);
    return;
  }
  leaveThen(() => {
    const from = shown;
    history.pushState({ i: ++at, from: from ?? '' }, '', `#${route}`);
    arrive(from);
  });
}

// One step up: an editor to its types, a section to the list. Back does it when the entry before this one is that place.
function up() {
  const to = shown.includes('/') ? sectionIn(shown) : '';
  if (history.state?.from === to) return history.back(); // popstate asks and draws
  leaveThen(() => { // opened by its address: there is no entry to go back to
    const from = shown;
    history.replaceState({ i: at }, '', to ? `#${to}` : location.pathname);
    arrive(from);
  });
}

back.addEventListener('click', (event) => {
  if (own || !shown) return;
  if (phone.matches) {
    event.preventDefault();
    up();
  } else if (sectionIn(shown) === 'types' && unsaved().length) {
    event.preventDefault();
    leaveThen(() => location.assign(back.href));
  }
});

// What the types ask for: another route, the heading of the editor, and whether changed text may go.
document.addEventListener('tatl:go', ({ detail }) => {
  if (detail.up) return up();
  if (!detail.replace) return go(detail.route);
  const from = shown;
  history.replaceState(history.state, '', `#${detail.route}`);
  if (current() !== from) render();
});
document.addEventListener('tatl:title', ({ detail }) => { if (sectionIn(shown) === 'types') title.textContent = detail; });
document.addEventListener('tatl:leave', ({ detail: done }) => leaveThen(() => {}, done));

// Back, Forward and a hash typed in the address bar.
addEventListener('popstate', (event) => {
  if (undone) { const then = undone; undone = null; then(); return; }
  const to = event.state?.i ?? at + 1; // no state: a new entry
  const next = current();
  if (next !== shown && unsaved().length) { // first back to the text, then ask; a yes goes there again
    const step = to - at;
    undone = () => leaveThen(() => history.go(step));
    history.go(-step);
    return;
  }
  if (!event.state) history.replaceState({ i: to, from: shown ?? '' }, '');
  at = to;
  if (next === shown) return;
  arrive(shown);
});

addEventListener('beforeunload', (event) => { if (unsaved().length) event.preventDefault(); });
phone.addEventListener('change', () => {
  // No hash: the list, or on a wide screen the first section as its fallback. A narrow window goes back to the list,
  // but not from text that is not saved.
  if (shown && !location.hash && unsaved().length) history.replaceState(history.state, '', `#${shown}`);
  render();
});
// A connection, a user or an access request changed: the marks and the list follow.
document.addEventListener('tatl:settings', () => { if (!phone.matches || !shown) readValues(); });

history.replaceState({ ...history.state, i: at }, '');
frame.hidden = false;
render();
