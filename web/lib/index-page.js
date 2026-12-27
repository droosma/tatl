import { formatWhen, stageOf } from '/lib/status.js';
import { createRounds } from '/lib/light-rounds.js';
import { groundLoaded } from '/lib/backdrop.js';
import { dateGroups, listDate, rowWhen, msToNextDay } from '/lib/date-groups.js';
import { addToOutbox, removeForRecording } from '/lib/outbox.js';
import { connectLive } from '/lib/live.js';
import { initProfileMenu, forgetKept, userKey, displayName } from '/lib/profile-menu.js';
import { checkSession } from '/lib/session.js';
import { showView, viewForSession, viewForList, startAccessRequest } from '/lib/gate.js';
import { mountFilters } from '/lib/index-filters.js';
import { mountSelection } from '/lib/index-select.js';
import { mountSheet, listenForDrops, refusedText } from '/lib/add-sheet.js';
import { acceptFiles } from '/lib/add-page.js';
import { mountRecording } from '/lib/recording-view.js';
import { createWorkPane, isPlainClick, LONG_TITLE, WIDE } from '/lib/work-pane.js';
import { marker, rowLine, stripText, isProcessed } from '/lib/row-text.js';
import { markerSvg } from '/lib/marker-svg.js';
import { light } from '/lib/light-boot.js';
import { firstToOpen, startTarget, nextNeeding, nextFinished, thanks, ALL_TOLD, LOSE_TEXT } from '/lib/walk.js';
import { applyQuery, needsOrder, calmLine, parseQuery, toSearch } from '/lib/list-filter.js';

const when = (r) => formatWhen(listDate(r));
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const $ = (id) => document.getElementById(id);

const glyph = (name) => {
  const e = el('span', `glyph g-${name}`);
  e.setAttribute('aria-hidden', 'true');
  return e;
};
const button = (className, label, ...kids) => {
  const b = el('button', className);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.append(...kids);
  return b;
};

// The marker is the select button: under the pointer or with focus it shows as a checkbox (CSS).
function rowFor(r, dateText = when(r)) {
  const on = selection.has(r.id);
  const look = marker(r);
  const li = el('li', 'swipe' + (on ? ' picked' : '') + (isProcessed(r) ? ' past' : ''));
  li.dataset.id = r.id;
  li.dataset.mood = look.mood;
  const track = el('div', 'track');
  const line = el('div', 'rowx');
  const box = el('span', 'box');
  box.append(glyph('check'));
  const pickButton = button('pick', `Select ${r.title}`, markerSvg(look), box);
  pickButton.setAttribute('aria-pressed', String(on));
  pickButton.addEventListener('click', (e) => selection.pick(r.id, e.shiftKey));
  const a = el('a', 'row');
  a.href = '/recording.html?id=' + encodeURIComponent(r.id);
  if (pane.id === r.id) a.setAttribute('aria-current', 'true');
  a.addEventListener('click', (e) => {
    if (!isPlainClick(e)) return;
    // On a wide screen every row opens in the work area. Below it the row follows its link.
    if (matchMedia(WIDE).matches) { e.preventDefault(); openInPane(r, true); return; }
    keepForNext(r);
  });
  const { state, heard, people, tags } = rowLine(r);
  const parts = r.parts > 0 ? `${r.parts} part${r.parts === 1 ? '' : 's'}` : '';
  const text = el('span', 'meta-text', [dateText, parts].filter(Boolean).join(' · '));
  // A finished row is quiet: only a state that says more than "finished" takes the color of its mood.
  if (heard) text.append(el('span', 'state vh', `, ${heard}`));
  else text.append(' · ', el('span', r.state === 'Done' ? 'state' : 'state tells', state));
  if (people) text.append(' · ', people);
  const meta = el('span', 'row-meta');
  meta.append(text);
  const tagBox = el('span', 'tags');
  tagBox.append(...tags.map((t) => el('span', 'tag', t)));
  meta.append(tagBox);
  const main = el('span', 'row-main');
  const title = el('span', 'row-title', r.title);
  // A row of work keeps a free place for her beside its title. So does the row she is at when it finishes.
  if (stageOf(r) || (r.state === 'Done' && rounds.at === r.id)) {
    const head = el('span', 'row-head');
    const perch = el('span', 'row-perch');
    perch.setAttribute('data-perch', '');
    perch.setAttribute('aria-hidden', 'true');
    head.append(title, perch);
    main.append(head, meta);
  } else main.append(title, meta);
  a.append(main);
  line.append(pickButton, a);
  const del = button('del', `Delete ${r.title}`, glyph('delete'));
  del.title = 'Delete';
  del.addEventListener('click', () => askDelete(li, r));
  const actions = el('div', 'actions');
  if (r.state === 'Done') actions.append(tickButton(r));
  actions.append(del);
  track.append(line, actions);
  li.append(track);
  return li;
}

function tickButton(r) {
  const done = isProcessed(r);
  const tick = button('tick', `Mark ${r.title} as ${done ? 'not ' : ''}processed`, glyph('check'));
  tick.title = done ? 'Mark not processed' : 'Mark processed';
  tick.setAttribute('aria-pressed', String(done));
  tick.addEventListener('click', () => setProcessed(r, !done));
  return tick;
}

// The PATCH calls of one recording go one after the other, so a quick Undo cannot pass the first call.
const patchQueue = new Map();
function patchInOrder(id, body) {
  const run = (patchQueue.get(id) ?? Promise.resolve()).then(() => fetch('/api/recordings/' + encodeURIComponent(id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => null));
  patchQueue.set(id, run);
  return run;
}

const recordingsApi = {
  get: async (id) => {
    const res = await fetch('/api/recordings/' + encodeURIComponent(id));
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  },
  patch: async (id, body, keepalive = false) => {
    const res = await fetch('/api/recordings/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive });
    if (!res.ok) throw new Error(String(res.status));
  },
};

// The row changes at once. A failed request puts the old mark back. Undo sends the opposite PATCH.
async function setProcessed(record, processed) {
  const before = record.processedAt;
  const following = [...$('recordings').querySelectorAll('li[data-id]')].map((li) => li.dataset.id);
  const at = following.indexOf(record.id);
  record.processedAt = processed ? new Date().toISOString() : null;
  render();
  // A row that left the list takes the focus with it: give it to the next row.
  const next = [record.id, ...following.slice(at + 1), ...following.slice(0, at).reverse()].find((id) => $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"]`));
  const row = next && $('recordings').querySelector(`li[data-id="${CSS.escape(next)}"]`);
  (row?.querySelector('.tick') ?? row?.querySelector('.pick'))?.focus();
  toast(processed ? `${record.title} is processed.` : 'Back in your list.', () => setProcessed(record, !processed));
  const res = await patchInOrder(record.id, { processed });
  if (res?.ok) {
    if (pane.id === record.id) view?.refresh(); // its button says Processed or Back to open
    return;
  }
  record.processedAt = before;
  render();
  toast('Update failed.');
}

// The confirm row replaces the row. Keep or Escape puts the row back and focuses its trash button.
function askDelete(li, record) {
  const track = li.firstChild;
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', record.title), el('span', 'row-meta', 'Delete for good?'));
  const keep = el('button', 'btn quiet', 'Keep');
  keep.type = 'button';
  const yes = el('button', 'btn yes');
  yes.type = 'button';
  yes.append(glyph('delete'), 'Delete');
  const asking = el('div', 'row asking');
  asking.append(main, keep, yes);
  // The arrows and Tab do not reach the controls of a detached track: rove() sets them when it is back.
  const restore = () => { asking.replaceWith(track); rove(record.id); track.querySelector('.del').focus(); };
  const shownAt = Date.now();
  keep.addEventListener('click', restore);
  asking.addEventListener('keydown', (e) => { if (e.key === 'Escape') restore(); });
  yes.addEventListener('click', async () => {
    if (Date.now() - shownAt < 400) return; // a fast double tap on the phone hits this button too
    yes.disabled = true;
    if (!(await deleteRecording(record))) { yes.disabled = false; restore(); }
  });
  track.replaceWith(asking);
  keep.focus();
}

let toastTimer;
let toastOwner = null; // the waiting change that this toast belongs to
// Focus or the pointer on the toast stops its clock, so a keyboard user can reach Undo.
for (const type of ['pointerenter', 'focusin']) $('status').addEventListener(type, () => toastOwner?.pause());
$('status').addEventListener('pointerleave', () => { if (!$('status').contains(document.activeElement)) toastOwner?.resume(); });
$('status').addEventListener('focusout', (e) => { if (!$('status').contains(e.relatedTarget) && !$('status').matches(':hover')) toastOwner?.resume(); });
// The clock of a toast without a waiting change.
function toastClock(ms) {
  const run = () => { clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('status').textContent = ''; }, ms); };
  run();
  return { pause: () => clearTimeout(toastTimer), resume: run };
}
function endToast(owner) {
  if (toastOwner !== owner) return;
  toastOwner = null;
  $('status').textContent = '';
}
// owner: a waiting change. link: an element after the text.
function toast(text, undo, owner = null, link = null) {
  const box = $('status');
  if (toastOwner !== owner) toastOwner?.resume(); // one toast at a time: a change that loses its toast is still sent
  box.textContent = text;
  if (link) box.append(' ', link);
  if (undo) {
    const b = el('button', 'btn quiet', 'Undo');
    b.type = 'button';
    b.addEventListener('click', (e) => { box.textContent = ''; undo(e.detail === 0); });
    box.append(b);
  }
  clearTimeout(toastTimer);
  toastOwner = owner ?? toastClock(undo || link ? 8000 : 4000); // a waiting change ends the toast itself
  if (box.matches(':hover')) toastOwner.pause(); // the pointer was on the toast before this one: no new pointerenter comes
}

// true when the recording is gone and the list is drawn again.
async function deleteRecording(record) {
  const res = await fetch('/api/recordings/' + encodeURIComponent(record.id), { method: 'DELETE' }).catch(() => null);
  if (!res || (!res.ok && res.status !== 404)) { toast('Delete failed.'); return false; }
  await removeForRecording(record.id);
  records = records.filter((r) => r.id !== record.id);
  if (pane.id === record.id) closeWork();
  render();
  toast(`Deleted "${record.title}".`);
  return true;
}

const pane = createWorkPane(
  { root: $('pane'), title: $('paneTitle'), date: $('paneDate'), open: $('paneOpen'), body: $('paneBody') },
  { onChange: (id) => { syncUrl(); markCurrent(id); seatStrip(); } },
);
// The work area shows the recording view for every state: the read view when it is finished.
let view = null;
let sheet = null;
const unmountView = () => {
  view?.unmount();
  view = null;
  sheet?.unmount();
  sheet = null;
  $('pane').classList.remove('sheet-open');
};
let hostLive;
const subscribers = new Set();
const liveHost = { isOpen: () => hostLive?.isOpen() ?? false, subscribe: (fn) => { subscribers.add(fn); return () => subscribers.delete(fn); } };
let told = false;
// false when the owner keeps typed text that is not saved. The owner decides.
const mayLeave = () => !view?.dirty() || confirm(LOSE_TEXT);
function openInPane(record, focus, { force = false } = {}) {
  if (!force && pane.id === record.id) return;
  if (pane.id !== record.id && !mayLeave()) return;
  told = false;
  closed = false;
  untouched = false;
  unmountView();
  pane.show(record, when(record));
  $('paneTitle').classList.toggle('long', (record.title?.length ?? 0) > LONG_TITLE);
  view = mountRecording($('paneBody'), {
    id: record.id,
    live: liveHost,
    actionsHost: $('paneActions'),
    head: { title: $('paneTitle'), meta: $('paneDate') },
    onRecord: (r) => {
      const known = records.find((x) => x.id === r.id);
      const next = { title: r.title, recordedAt: r.recordedAt, attendees: r.attendees, tags: r.tags };
      if (!known || Object.keys(next).every((k) => JSON.stringify(known[k]) === JSON.stringify(next[k]))) return;
      Object.assign(known, next);
      render();
    },
    onTitle: (title, at) => { $('paneTitle').textContent = title; $('paneTitle').classList.toggle('long', title.length > LONG_TITLE); $('paneDate').textContent = at; },
    onDeleted: () => { closeWork(); reload(); },
    onSaved: () => walkOn(record),
    onLater: () => { if (mayLeave()) closeWork(); },
    onProcessed: (processed) => (processed ? processedNext(record) : reopen(record.id)),
  });
  if (focus) $('paneTitle').focus();
}
function closeWork() {
  unmountView();
  pane.clear();
}
// After a save the next recording that needs the owner opens. Nobody else needs the owner: the saved one stays and shows its progress.
function walkOn(saved) {
  const next = nextNeeding(records, saved.id);
  toast(thanks(next));
  if (next) openInPane(next, true, { force: true });
}
// Takes the processed mark away, also when the list is not read yet.
async function reopen(id) {
  const record = records.find((r) => r.id === id);
  if (record) return setProcessed(record, false);
  const res = await patchInOrder(id, { processed: false });
  toast(res?.ok ? 'Back in your list.' : 'Update failed.');
  reload();
}
async function processedNext(opened) {
  const record = records.find((r) => r.id === opened.id);
  if (!record) return;
  const next = nextFinished(applyQuery(records, filters.query()), record.id);
  const saving = setProcessed(record, true);
  if (next) { openInPane(next, true); return; }
  closeWork();
  told = true;
  $('paneEmpty').textContent = ALL_TOLD;
  await saving;
}
function markCurrent(id) {
  $('skip').hidden = !id;
  if (id) rove(id);
  for (const a of $('recordings').querySelectorAll('a.row')) {
    if (a.closest('li').dataset.id === id) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
  }
}

// The list is one Tab stop: Tab goes through the controls of one row, the arrow keys go to another row.
const STOPS = '.pick, a.row, .actions button';
let stopId = null;
const listItems = () => [...$('recordings').querySelectorAll('li[data-id]')];
function rove(id) {
  if (id) stopId = id;
  const items = listItems();
  const at = items.find((li) => li.dataset.id === stopId) ?? items[0];
  for (const li of items) for (const b of li.querySelectorAll(STOPS)) b.tabIndex = li === at ? 0 : -1;
}
$('recordings').addEventListener('focusin', (e) => {
  const id = e.target.closest('li[data-id]')?.dataset.id;
  if (id && id !== stopId) rove(id);
});
$('recordings').addEventListener('keydown', (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  const li = e.target.closest('li[data-id]');
  if (!step || !li || e.altKey || e.ctrlKey || e.metaKey) return;
  e.preventDefault();
  const items = listItems();
  const next = items[items.indexOf(li) + step];
  if (!next) return;
  const same = ['pick', 'tick', 'del'].find((c) => e.target.classList.contains(c));
  // A row that asks to delete has no link: there the focus goes to Keep.
  ((same && next.querySelector('.' + same)) || next.querySelector('a.row, .asking button')).focus();
});
$('skip').addEventListener('click', (e) => { e.preventDefault(); $('paneTitle').focus(); });
// The choice sits in the URL next to the filter values. open=none: emptied with Escape, so a reload keeps it empty.
const openParam = new URLSearchParams(location.search).get('open');
let closed = openParam === 'none';
let untouched = false; // the recording that opened by itself, until the owner does something in it
for (const type of ['pointerdown', 'keydown', 'focusin']) $('pane').addEventListener(type, () => { untouched = false; });
function syncUrl() {
  const search = toSearch(filters.query());
  const id = pane.id ?? (closed ? 'none' : null);
  const open = id ? `${search ? '&' : '?'}open=${encodeURIComponent(id)}` : '';
  history.replaceState(null, '', location.pathname + search + open);
}
// The keyboard zoomed out from this recording: it goes on at the button that zooms in.
const zoomedOut = sessionStorage.getItem('tatl.zoom');
sessionStorage.removeItem('tatl.zoom');
// Only once, after the first load: a live update never replaces what the owner reads. It takes no focus.
function openFirst() {
  if (sheet || pane.id || !matchMedia(WIDE).matches) return;
  const id = firstToOpen(records, { asked: openParam, closed });
  const record = records.find((r) => r.id === id);
  if (!record) return;
  openInPane(record, false);
  untouched = true;
  if (id === zoomedOut) $('paneOpen').focus();
}
// Escape empties the pane and gives the focus back to its row.
$('paneOpen').addEventListener('click', (e) => {
  if (!isPlainClick(e)) return;
  const record = records.find((r) => r.id === pane.id);
  if (view?.dirty()) {
    if (!mayLeave()) { e.preventDefault(); return; }
    closeWork(); // unmounted: the page does not ask a second time
  }
  if (!record) return;
  keepForNext(record); // the way back finds the list at the same place
  if (e.detail === 0) sessionStorage.setItem('tatl.zoom', record.id);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !pane.id || selection.size() || e.target.closest?.('input, textarea, select, .asking')) return;
  if (document.querySelector('#filters.open, details.profile[open]')) return; // that Escape closes the drawer or the menu
  if (!mayLeave()) return;
  const id = pane.id;
  closed = true;
  closeWork();
  $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"] a.row`)?.focus();
});

let groupSeq = 0;
function groupFor(group) {
  const section = el('section', `group${group.key === 'today' ? ' today' : ''}`);
  const head = el('h2', 'day-head');
  head.id = `group-${groupSeq++}`;
  const text = el('span', '', group.label);
  if (group.span) text.append(el('span', 'span', group.span));
  head.append(text, el('span', 'count', String(group.rows.length)));
  section.setAttribute('aria-labelledby', head.id);
  const ul = el('ul', 'rows');
  ul.append(...group.rows.map(({ record, when: text }) => rowFor(record, text)));
  section.append(head, ul);
  return section;
}
// Sort 'title' and a period have no date groups: one flat list with full dates.
const flat = (q) => q.sort === 'title' || q.period !== null;
function listNodes(shown, q, now) {
  if (flat(q)) {
    const ul = el('ul', 'rows');
    ul.append(...shown.map((r) => rowFor(r)));
    return [ul];
  }
  const groups = dateGroups(shown, { now, by: q.sort === 'uploaded' ? 'uploaded' : 'recorded', order: q.sort === 'recorded-asc' ? 'asc' : 'desc' });
  groupSeq = 0;
  return groups.map(groupFor);
}

const deleted = sessionStorage.getItem('tatl.deleted');
if (deleted !== null) {
  sessionStorage.removeItem('tatl.deleted');
  toast(`Deleted "${deleted}".`);
}
const saved = sessionStorage.getItem('tatl.saved'); // Save on the recording page before this one
if (saved) {
  sessionStorage.removeItem('tatl.saved');
  toast(saved);
}

const processedBefore = sessionStorage.getItem('tatl.processed'); // Processed on the recording page before this one
if (processedBefore) {
  sessionStorage.removeItem('tatl.processed');
  const { id, title } = JSON.parse(processedBefore);
  toast(`${title} is processed.`, () => reopen(id));
}

// The sheet for the files of an upload: in the work area on a wide screen, on add.html below it.
function openSheet(ids, files = [], refused = []) {
  if (sheet && !sheet.started) { sheet.addFiles(files, refused); return true; }
  if (!matchMedia(WIDE).matches) {
    if (files.length) Promise.all(files.map((f) => addToOutbox(f))).then((made) => { location.href = `/add.html?local=${made.join(',')}`; });
    else if (ids.length) location.href = `/add.html?local=${ids.join(',')}`;
    return false;
  }
  if (!mayLeave()) return false;
  closeWork();
  $('paneTitle').textContent = 'Add recordings';
  $('pane').dataset.open = 'true';
  $('pane').classList.add('sheet-open');
  sheet = mountSheet($('paneBody'), { ids });
  seatStrip();
  if (files.length) sheet.addFiles(files, refused);
  return files.length > 0;
}
const addFiles = (files, refused) => {
  if (homeView === 'signin' || homeView === 'denied') return; // no session or no access: a dropped file is not taken
  const named = homeView === 'app' && (files.length || (sheet && !sheet.started)) && openSheet([], files, refused);
  if (refused.length && !named) toast(refusedText(refused));
  if (homeView !== 'app') keepUntilKnown(files);
};
// The session or the access is not known yet: the files wait in the outbox, and the sheet opens with the app.
let kept = [];
async function keepUntilKnown(files) {
  if (!files.length) return;
  const ids = await Promise.all(files.map((f) => addToOutbox(f)));
  const channel = new BroadcastChannel('tatl-upload'); // the upload bar reads the outbox again
  for (const localId of ids) channel.postMessage({ localId });
  channel.close();
  kept.push(...ids);
  if (homeView === 'app') openKept(); // the answer came while the files were stored
  else toast('Kept on this device.');
}
function openKept() {
  if (!kept.length) return;
  const ids = kept;
  kept = [];
  openSheet(ids);
}
$('pick').addEventListener('change', (event) => {
  const { accepted, refused } = acceptFiles(event.target.files);
  event.target.value = '';
  addFiles(accepted, refused);
});
listenForDrops(addFiles, () => homeView !== 'signin' && homeView !== 'denied');
// A press on the upload bar opens the sheet again.
addEventListener('tatl-open-sheet', (event) => {
  if (homeView !== 'app' || !matchMedia(WIDE).matches) return; // without the work area the link goes to the add page
  event.preventDefault();
  openSheet(event.detail.ids);
});

let records = [];
let mayLoad = false; // true once the session allows requests for recordings
let homeView = 'wait'; // the view that shows: 'wait', 'slow', 'app', 'signin' or 'denied'
let drawn = new Date();
let reloading = false;
// The strip above the list: how many need the owner, and Start. With none, her line, which names a failed recording.
function renderNeeds() {
  const total = needsOrder(records).length;
  const text = stripText(total);
  $('needsStrip').hidden = records.length === 0 || !text;
  $('calmLine').hidden = records.length === 0 || !!text;
  if (text) $('startText').textContent = text;
  const calm = calmLine(records);
  const link = $('stuckLink');
  link.hidden = !calm.text;
  link.textContent = calm.text;
  link.href = calm.stuck ? '/recording.html?id=' + encodeURIComponent(calm.stuck) : '/?status=failed';
  seatStrip();
}
// She sits by a list that did not load, above the words of an empty list, or at the left of Start while somebody
// needs the owner and the work area is empty. Else she works at the rows that are worked on (lib/light-rounds.js), or is at home.
let asked = null; // the seat this page asked for last: only a change sends her home, a seat in the work area stays hers
let mine = null; // the element of that seat
const SEATS = { errorSeat: ['trouble'], emptySeat: ['rest', { size: 88 }], startSeat: ['ask'] };
const rounds = createRounds();
const still = matchMedia('(prefers-reduced-motion: reduce)');
let heardAt = null; // the last news of the server about the states, in performance.now()
let roundTimer;

/** Is all of her place in this row in sight, and not under the day head, a bar or a panel? */
function inSight(perch) {
  const r = perch.getBoundingClientRect();
  if (!r.width || r.top < 0 || r.bottom > innerHeight) return false;
  const row = perch.closest('li');
  return [r.left + 1, r.right - 1].every((x) => [r.top + 1, r.bottom - 1].every((y) => row.contains(document.elementFromPoint(x, y))));
}
/** All rows from top to bottom, also those without work: the rounds go on from the place of a row that stopped. */
function workRows() {
  const byId = new Map(records.map((r) => [r.id, r]));
  return listItems().flatMap((li) => {
    const record = byId.get(li.dataset.id), perch = li.querySelector('.row-perch');
    return record ? [{ id: record.id, mood: stageOf(record)?.mood ?? null, done: record.state === 'Done', seen: !!perch && inSight(perch), perch }] : [];
  });
}

// drawn anew: the page asks again for its seat. A timer or a scroll asks only for a change, and only while no other part of
// the page asked for a seat after this function, so it takes her from nobody.
function seatStrip({ fresh = true } = {}) {
  clearTimeout(roundTimer);
  if (document.querySelector('.edit-buttons:not([hidden])')) { // she is at Save of the open text
    light.then(({ work }) => work(null)); // no timer watches the news now, so no work is left for later
    return;
  }
  const busy = matchMedia(WIDE).matches && (pane.id || sheet);
  let spot = null;
  if (!busy && !$('loadError').hidden) spot = 'errorSeat';
  else if (!sheet && !$('empty').hidden) spot = 'emptySeat';
  else if (!busy && !selection.size() && !$('needsStrip').hidden) spot = 'startSeat'; // while you select she is at home
  const rows = spot === 'errorSeat' || spot === 'emptySeat' ? [] : workRows();
  const now = performance.now();
  const next = rounds.next({ rows, start: spot === 'startSeat', selecting: selection.size() > 0, heardAt, still: still.matches }, now);
  if (next.id && spot === 'startSeat') spot = null; // her short round from Start
  if (next.wake !== null) roundTimer = setTimeout(seatStrip, Math.max(next.wake - now, 50), { fresh: false });
  const perch = rows.find((r) => r.id === next.id)?.perch ?? null;
  const ask = spot !== asked || (fresh && !!spot);
  asked = spot;
  light.then(({ seat, work, claimed }) => {
    work(perch, next.mood, { key: next.id });
    const other = claimed();
    if (!ask || (!fresh && other && other !== mine)) return;
    mine = spot ? $(spot) : null;
    if (spot) seat(mine, ...SEATS[spot]);
    else seat(null);
  });
}
let looking = 0;
const lookAgain = () => { looking ||= requestAnimationFrame(() => { looking = 0; seatStrip({ fresh: false }); }); };
document.addEventListener('scroll', lookAgain, { passive: true, capture: true });
addEventListener('resize', lookAgain, { passive: true });
document.addEventListener('visibilitychange', lookAgain);
still.addEventListener('change', lookAgain);

// The server tells a change only once. While work is shown the list is asked again, so that she works only at what is still true.
// The same states are news too, and draw nothing anew.
const NEWS_MS = 10000;
const statesOf = (list) => list.map((r) => `${r.id} ${r.state}`).sort().join();
setInterval(async () => {
  if (document.hidden || !mayLoad || reloading || !records.some((r) => stageOf(r))) return;
  const response = await fetch('/api/recordings', { signal: AbortSignal.timeout(NEWS_MS - 1000) }).catch(() => null);
  if (response?.status === 401 || response?.status === 403) return reload();
  const body = response?.ok ? await response.json().catch(() => null) : null;
  if (!Array.isArray(body)) return; // no news: after 20 s she goes home
  if (statesOf(body) !== statesOf(records)) return reload();
  heardAt = performance.now();
  seatStrip({ fresh: false });
}, NEWS_MS);
matchMedia(WIDE).addEventListener('change', () => seatStrip());
// The one stuck recording opens as its row does. Several show in the list.
$('stuckLink').addEventListener('click', (e) => {
  if (!isPlainClick(e)) return;
  const record = records.find((r) => r.id === calmLine(records).stuck);
  if (!record) { e.preventDefault(); filters.setQuery({ ...parseQuery(''), status: ['failed'] }); return; }
  if (matchMedia(WIDE).matches) { e.preventDefault(); openInPane(record, true); return; }
  keepForNext(record);
});
$('startWalk').addEventListener('click', () => {
  const wide = matchMedia(WIDE).matches; // a narrow screen shows no work area, so nothing counts as open there
  // A recording that opened by itself and is untouched is not skipped: Start goes into it.
  const record = records.find((r) => r.id === startTarget(records, wide && !untouched ? pane.id : null));
  if (!record) return;
  if (wide) {
    if (record.id !== pane.id) openInPane(record, true);
    else if (view.focusForm()) untouched = false;
    else $('paneTitle').focus(); // still loading
    return;
  }
  keepForNext(record);
  location.href = '/recording.html?id=' + encodeURIComponent(record.id);
});
function render() {
  const query = filters.query();
  const shown = applyQuery(records, query);
  drawn = new Date();
  $('recordings').classList.toggle('groups', !flat(query));
  // A redraw (live message, reload) must not close a row the owner has swiped open.
  const swiped = [...$('recordings').querySelectorAll('.track')].filter((t) => t.scrollLeft > 0).map((t) => [t.closest('li').dataset.id, t.scrollLeft]);
  selection.keep(shown);
  $('recordings').replaceChildren(...listNodes(shown, query, drawn));
  rove();
  selection.renderBar(shown);
  for (const [id, left] of swiped) $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"] .track`)?.scrollTo({ left, behavior: 'instant' });
  showEmpty(loaded && records.length === 0); // never while the list loads
  const none = records.length > 0 && shown.length === 0;
  const allTold = none && filters.plain(); // nothing left in Open, no search, no drawer filter
  $('noMatch').hidden = !none || allTold;
  $('allTold').hidden = !allTold;
  $('noMatchText').textContent = query.text ? `Nothing with “${query.text}”.` : 'No recordings match these filters.';
  renderNeeds();
  filters.render(shown.length);
  $('paneEmpty').textContent = told || (records.length > 0 && records.every(isProcessed)) ? 'All told. Nothing left to read.' : 'Pick a finished recording. I read it to you here.';
}
// An empty list has one button: the Add of the header moves into the block, so the page never has two.
function showEmpty(none) {
  $('empty').hidden = !none;
  if (none === document.body.hasAttribute('data-none')) return;
  document.body.toggleAttribute('data-none', none);
  const add = $('add');
  const focused = document.activeElement === $('pick');
  if (none) {
    filters.closeDrawer({ keepFocus: true });
    $('emptyAdd').append(add);
  } else document.querySelector('header.top details.profile').before(add);
  if (focused) $('pick').focus();
}
// Draw again when the local date changes, so Today moves to This week without a reload.
function redrawAtMidnight() {
  setTimeout(() => { render(); redrawAtMidnight(); }, msToNextDay(new Date()) + 50);
}
redrawAtMidnight();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && new Date().toDateString() !== drawn.toDateString()) render();
});
const filters = mountFilters({
  $, el,
  records: () => records,
  selecting: () => selection.size() > 0,
  onChange: () => { syncUrl(); render(); },
});
const selection = mountSelection({
  $, el, api: recordingsApi, patchInOrder, toast, endToast, reload, closeWork,
  records: () => records,
  setRecords: (next) => { records = next; },
  draw: () => render(),
  paneId: () => pane.id,
  open: (record) => openInPane(record, true),
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!filters.closeDrawer()) selection.back(); // a closed drawer keeps the selection
});
let firstList = true;
let loaded = false; // true once the records are an answer of the server
function showLoadError(failed, offline = false) {
  const title = $('loadError').querySelector('h2');
  const text = offline ? 'No connection, I try again.' : 'The recordings did not load, and I try again.';
  if (failed && title.textContent !== text) title.textContent = text; // the same text again would be read again
  $('loadError').hidden = !failed;
  // Made at the first failure: a page that loads has the markers of its rows only.
  if (failed && !$('loadError').querySelector('.marker')) $('loadError').prepend(markerSvg({ mood: 'trouble', shape: 'mark' }));
  seatStrip();
}
// Draws the list. false when it did not load.
async function loadList() {
  const list = await fetch('/api/recordings').catch(() => null); // a network error is a failed load, like a 5xx
  const next = viewForList(list?.status);
  enter(next);
  if (next !== 'app') return false;
  // A body that breaks off or is not JSON is a failed load too: a throw here would end the retries.
  const body = list?.ok ? await list.json().catch(() => null) : null;
  if (!body) { showLoadError(true, !list); return false; }
  records = body;
  loaded = true;
  heardAt = performance.now();
  const retried = document.activeElement === $('tryNow'); // read it before the button hides
  showLoadError(false);
  selection.redraw(); // a waiting change stays on the screen
  if (pane.id && !records.some((r) => r.id === pane.id)) closeWork(); // deleted elsewhere
  render();
  if (firstList) { firstList = false; groundLoaded(); openFirst(); } // once: a later change does not draw the ground again
  if (retried) (selection.size() ? $('bulkDone') : records.length ? $('pills').querySelector('[aria-pressed=true]') ?? $('pills').firstElementChild : $('pick')).focus();
  return true;
}

// A state message changes one row in place. An id the list does not know reloads the list once.
// A message sent before the socket opens is lost, so every open reloads the list too.
// A request that comes while one runs makes one more run, because the running fetch may predate it.
let again = false;
let retry; // one waiting retry at most, also after presses on Try now
const RETRY_MS = 9000;
async function reload() {
  if (!mayLoad) return; // no request for recordings without a session
  if (reloading) { again = true; return; }
  reloading = true;
  clearTimeout(retry);
  let ok;
  try {
    do { again = false; ok = await loadList(); } while (again);
  } finally { reloading = false; }
  // A failed load heals itself: without this the list stays empty until the owner reloads the page.
  if (!ok && mayLoad) retry = setTimeout(reload, RETRY_MS);
}
const tryAgain = () => (known ? reload() : start());
$('tryNow').addEventListener('click', tryAgain);
addEventListener('online', tryAgain);

addEventListener('tatl-uploaded', reload);
navigator.serviceWorker?.addEventListener('message', (event) => { if (event.data?.type === 'sync-result' && event.data.uploaded) reload(); });

async function onLive(m) {
  if (m.type !== 'state') return;
  for (const fn of subscribers) fn(m); // the open recording view reads its own state
  heardAt = performance.now();
  const known = records.find((r) => r.id === m.id);
  if (known) {
    known.state = m.state;
    known.failureReason = null;
    if (m.state === 'Done') known.processedAt = null; // a run again gives a new output
    render();
    if (m.state === 'Failed') nameFailure(known);
  } else {
    await reload();
  }
}

// The live message has no reason: read it, so that the row can name the problem.
async function nameFailure(record) {
  const view = await recordingsApi.get(record.id).catch(() => null);
  if (!view?.failureReason || record.state !== 'Failed') return;
  record.failureReason = view.failureReason;
  render();
}

// The view waits for the session. 'signin' and 'denied' end all loading.
function enter(next) {
  if (next === 'denied' && homeView !== 'denied') startAccessRequest();
  clearTimeout(slow);
  homeView = next;
  showView(next);
  if (next === 'app') return openKept();
  mayLoad = false;
  forgetKept();
  hostLive?.close();
}
// A network that hangs must not leave a blank page. The app does not show before the access is known.
const slow = setTimeout(() => { homeView = 'slow'; showView('slow'); }, 3000);
// The start runs again until /.auth/me says who is there: signed in, signed out or no access.
const CHECK_MS = 15000; // a check without an answer must not block the next one
let known = false;
let checking = false;
let checkAgain = false; // the connection came back, or a press came, while a check ran
let startRetry;
async function start() {
  if (checking) { checkAgain = true; return; }
  checking = true;
  clearTimeout(startRetry);
  let session, answered;
  do {
    checkAgain = false;
    answered = false;
    session = await checkSession(async (url) => {
      const response = await fetch(url, { signal: AbortSignal.timeout(CHECK_MS) });
      answered = true;
      return response;
    }).catch(() => ({ state: 'offline' }));
  } while (session.state === 'offline' && checkAgain);
  checking = false;
  const { state, principal: me } = session;
  if (state === 'offline') {
    enter('app'); // without recordings: nothing of a user shows before the session is known
    showLoadError(true, !answered);
    startRetry = setTimeout(start, RETRY_MS);
    return;
  }
  known = true;
  if (me) { $('noAccessName').textContent = displayName(me); $('noAccessWho').hidden = false; }
  const next = viewForSession(state);
  if (next !== 'app') return enter(next);
  mayLoad = true;
  initProfileMenu({ details: document.querySelector('details.profile'), me });
  who = userKey(me);
  $('add').hidden = false;
  restoreKept(); // after the parts above the list have their size, so the scroll position is the one that was kept
  // The page shows with the first list answer, so an account without access never sees it.
  reload(); // connectLive reloads on open as well; a reload that runs meanwhile is joined
  hostLive = connectLive(onLive, { onOpen: reload });
}
start();
document.querySelector('#noAccess form').addEventListener('submit', forgetKept);

// The recording page paints its head from what the list kept. Both keys carry the user, so another user in the same tab gets nothing.
let who = null;
function keepForNext(r) {
  if (!who) return;
  sessionStorage.setItem('tatl.peek', JSON.stringify({ user: who, id: r.id, title: r.title, at: r.recordedAt ?? r.uploadedAt, state: r.state }));
  sessionStorage.setItem('tatl.list', JSON.stringify({ user: who, records, y: scrollY || document.querySelector('.home-list').scrollTop })); // wide screens: the list column scrolls, not the page
}
// Back from a recording: draw the kept list at the same scroll position, but only after /.auth/me named the same user.
// Accepted: this shows the app before the list answer. A user whose access was removed since sees the titles that
// this tab showed already, until the 403 of the list replaces them with the no access view.
function restoreKept() {
  try {
    const kept = JSON.parse(sessionStorage.getItem('tatl.list'));
    sessionStorage.removeItem('tatl.list');
    if (kept?.user === who && Array.isArray(kept.records)) { enter('app'); records = kept.records; loaded = true; render(); scrollTo({ top: kept.y || 0, behavior: 'instant' }); document.querySelector('.home-list').scrollTo({ top: kept.y || 0, behavior: 'instant' }); }
  } catch { /* no kept list */ }
}
