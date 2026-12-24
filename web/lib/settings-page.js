// The Settings page: the list of sections and one section. Under 700 px the list is the page and a section opens with Back.
// The section is in the address (#people). A section is built when it opens the first time and is then kept.
// users.html is this frame with Users selected: its links lead to the other sections on settings.html.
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
const current = () => (own ? 'users' : sectionOf(location.hash, { admin, phone: phone.matches }));
const boxes = new Map(); // id -> the built section
let shown = null; // the id of the section on screen, null: the list
let at = history.state?.i ?? 0; // the place in the history of this page, to undo a Back that the owner refuses
let undoing = false;

// Text that a save would send and that is not saved: every card keeps the stored text in defaultValue.
const unsaved = () => [...(boxes.get(shown)?.querySelectorAll('input:not([type=search]):not([type=checkbox]), textarea') ?? [])]
  .filter((el) => !el.closest('[hidden]') && el.value !== el.defaultValue);

/** True when the section on screen may be left. A yes puts the stored text back. */
function mayLeave() {
  const fields = unsaved();
  if (!fields.length) return true;
  if (!confirm(UNSAVED)) return false;
  for (const el of fields) { el.value = el.defaultValue; el.dispatchEvent(new Event('input')); }
  return true;
}

const links = new Map(sectionsFor(admin).map((s) => {
  const value = h('span', { className: 'set-value' });
  const mark = h('span', { className: 'set-dot', hidden: true });
  const link = h('a', { className: 'set-link', href: own ? `/settings.html#${s.id}` : `#${s.id}` }, h('span', { className: `glyph g-${s.icon}`, ariaHidden: 'true' }),
    h('span', { className: 'set-label' }, h('span', { textContent: s.title }), value), mark, h('span', { className: 'glyph g-chevron-right', ariaHidden: 'true' }));
  if (!own) link.addEventListener('click', (event) => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; // a new tab
    event.preventDefault();
    go(s.id);
  });
  return [s.id, { link, value, mark }];
}));
nav.append(...[...links.values()].map((l) => l.link));

// The fairy sits at a connection that needs you or is tested. Every other section leaves her at home.
const seatHer = seatKeeper(
  () => (shown === 'connections' ? [...boxes.get(shown)?.querySelectorAll('.conn[data-state]') ?? []] : []).map((el) => ({ id: el.id, state: el.dataset.state, perch: el.querySelector('[data-perch]') })),
  (row, mood) => light.then((l) => l.seat(row?.perch ?? null, mood)),
);
document.addEventListener('tatl:seat', seatHer);

// What the rows and the marks say now. Only the newest read is drawn.
const PATHS = { speech: '/api/settings/speech', claude: '/api/settings/claude', steps: '/api/settings/steps', types: '/api/types', attendees: '/api/attendees', tags: '/api/tags', users: '/api/users', requests: '/api/access-requests' };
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
    if (alert) link.setAttribute('aria-description', 'needs you');
    else link.removeAttribute('aria-description');
  }
}

function render() {
  const id = current();
  const section = SECTIONS.find((s) => s.id === id);
  shown = id;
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
  }
  for (const [key, { link }] of links) {
    if (key === id) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  // On a phone the Back of a section goes to the list, not to the recordings.
  const inner = phone.matches && !!section;
  back.href = inner ? '/settings.html' : '/';
  back.querySelector('.back-text').textContent = inner ? 'Settings' : 'Recordings';
  // A new section is a new screen: the ground looks again, after the values of the list when they are read.
  if (!phone.matches || !section) readValues().then(groundLoaded);
  else groundLoaded();
  seatHer();
}

// A new section starts at its top. On a phone the pressed row is gone, so the keyboard moves with the view.
function arrive(from) {
  render();
  scrollTo(0, 0);
  if (!phone.matches) return;
  if (shown) title.focus({ preventScroll: true });
  else links.get(from)?.link.focus();
}

function go(id) {
  if (id === shown) { // on screen as the fallback: the address still gets its name
    if (location.hash !== `#${id}`) history.replaceState(history.state, '', `#${id}`);
    return;
  }
  if (!mayLeave()) return;
  const from = shown;
  history.pushState({ i: ++at, list: from === null }, '', `#${id}`);
  arrive(from);
}

back.addEventListener('click', (event) => {
  if (own || !phone.matches || !shown) return;
  event.preventDefault();
  if (history.state?.list) return history.back(); // popstate asks and draws
  if (!mayLeave()) return; // opened by its address: there is no list to go back to
  const from = shown;
  history.replaceState({ i: at }, '', location.pathname);
  arrive(from);
});

// Back, Forward and a hash typed in the address bar.
addEventListener('popstate', (event) => {
  if (undoing) { undoing = false; return; }
  const to = event.state?.i ?? at + 1; // no state: a new entry
  const next = current();
  if (next !== shown && !mayLeave()) {
    undoing = true;
    history.go(at - to);
    return;
  }
  if (!event.state) history.replaceState({ i: to }, '');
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
