import { formatWhen } from '/lib/status.js';
import { groundLoaded } from '/lib/backdrop.js';
import { dateGroups, listDate, rowWhen, msToNextDay } from '/lib/date-groups.js';
import { addToOutbox, removeForRecording } from '/lib/outbox.js';
import { connectLive } from '/lib/live.js';
import { initProfileMenu, forgetKept, userKey, displayName } from '/lib/profile-menu.js';
import { checkSession } from '/lib/session.js';
import { showView, viewForSession, viewForList, startAccessRequest } from '/lib/gate.js';
import { addLabels, removeLabel, addToAll, exact, ignoreCase, keepShown, joinSelected, joinRefusalText } from '/lib/bulk.js';
import { defer, flushPending } from '/lib/defer.js';
import { fillChoosePart, fillDeletePart, plural } from '/lib/bulk-panel.js';
import { loadSuggestions } from '/lib/chips.js';
import { mountSheet, listenForDrops, refusedText } from '/lib/add-sheet.js';
import { acceptFiles } from '/lib/add-page.js';
import { mountRecording } from '/lib/recording-view.js';
import { createWorkPane, isPlainClick, LONG_TITLE, WIDE } from '/lib/work-pane.js';
import { marker, rowLine, stripText, isProcessed } from '/lib/row-text.js';
import { markerSvg } from '/lib/marker-svg.js';
import { light } from '/lib/light-boot.js';
import { firstToOpen, startTarget, nextNeeding, nextFinished, thanks, ALL_TOLD, LOSE_TEXT } from '/lib/walk.js';
import { applyQuery, statusGroup, facets, needsOrder, calmLine, parseQuery, toSearch, fromInput, toInputValue, periodLabel } from '/lib/list-filter.js';

const when = (r) => formatWhen(listDate(r));
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const $ = (id) => document.getElementById(id);

// The selected ids live outside the DOM, so a redraw keeps them. Hidden rows leave the set in render().
let selected = new Set();
let anchor = null; // the row of the last plain pick: Shift click selects from here

function pick(id, range) {
  const ids = [...$('recordings').querySelectorAll('li[data-id]')].map((li) => li.dataset.id);
  if (range && anchor && ids.includes(anchor) && ids.includes(id)) {
    const [a, b] = [ids.indexOf(anchor), ids.indexOf(id)].sort((x, y) => x - y);
    for (const k of ids.slice(a, b + 1)) selected.add(k);
  } else {
    if (selected.has(id)) selected.delete(id); else selected.add(id);
    anchor = id;
  }
  render();
  $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"] .pick`)?.focus(); // a redraw must not drop the keyboard position
}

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
  const on = selected.has(r.id);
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
  pickButton.addEventListener('click', (e) => pick(r.id, e.shiftKey));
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
  main.append(el('span', 'row-title', r.title), meta);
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
  const next = nextFinished(applyQuery(records, query), record.id);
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
  const filters = toSearch(query);
  const id = pane.id ?? (closed ? 'none' : null);
  const open = id ? `${filters ? '&' : '?'}open=${encodeURIComponent(id)}` : '';
  history.replaceState(null, '', location.pathname + filters + open);
}
// Only once, after the first load: a live update never replaces what the owner reads. It takes no focus.
function openFirst() {
  if (sheet || pane.id || !matchMedia(WIDE).matches) return;
  const id = firstToOpen(records, { asked: openParam, closed });
  const record = records.find((r) => r.id === id);
  if (!record) return;
  openInPane(record, false);
  untouched = true;
}
// Escape empties the pane and gives the focus back to its row.
$('paneOpen').addEventListener('click', (e) => {
  if (!isPlainClick(e) || !view?.dirty()) return;
  if (!mayLeave()) e.preventDefault(); else closeWork(); // unmounted: the page does not ask a second time
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !pane.id || selected.size || e.target.closest?.('input, textarea, select, .asking')) return;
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
let query = parseQuery(location.search);

const FACET_LIMIT = 8;
const expanded = new Set();
// A chip per entry: a checkbox, the value and its count. A picked value no record has stays listed with count 0.
function fillFacet(listEl, entries, picked, onChange) {
  const lower = (v) => v.toLowerCase();
  const all = [...entries, ...picked.filter((p) => !entries.some((e) => lower(e.value) === lower(p))).map((value) => ({ value, count: 0 }))];
  const open = expanded.has(listEl.id);
  const isPicked = (e) => picked.some((p) => lower(p) === lower(e.value));
  // The 8 most used, plus every picked entry so the owner sees what filters the list.
  const shown = open ? all : all.filter((e, i) => i < FACET_LIMIT || isPicked(e));
  const nodes = shown.map((e, i) => {
    const box = document.createElement('input');
    box.type = 'checkbox'; box.id = `${listEl.id}-${i}`; box.value = e.value; box.checked = isPicked(e);
    const label = el('label', 'fchip');
    label.htmlFor = box.id;
    label.append(box, el('span', 'name', e.value), ' ', el('span', 'n', String(e.count)));
    return label;
  });
  if (all.length > shown.length) {
    const more = el('button', 'quiet', 'Show all');
    more.type = 'button';
    // The button goes away: the focus moves to the first chip that it brought. A picked chip from further down was there already.
    const first = all.findIndex((e) => !shown.includes(e));
    more.addEventListener('click', () => { expanded.add(listEl.id); renderFacets(); listEl.querySelectorAll('input')[first]?.focus(); });
    nodes.push(more);
  }
  const focused = listEl.contains(document.activeElement) ? document.activeElement.id : null;
  listEl.replaceChildren(...nodes);
  if (focused) $(focused)?.focus(); // a redraw must not drop the keyboard position
  listEl.onchange = () => onChange([...listEl.querySelectorAll('input:checked')].map((b) => b.value));
}
function renderFacets() {
  const { tags, attendees } = facets(records);
  fillFacet($('tagFacet'), tags, query.tags, (tags) => setQuery({ ...query, tags }));
  fillFacet($('attendeeFacet'), attendees, query.attendees, (attendees) => setQuery({ ...query, attendees }));
}
// A lone pill value is not a drawer filter: the pills show it.
const PILLS = { open: [], needs: ['needs'], processed: ['processed'], all: ['all'] };
const pillOf = (q) => (q.status.length === 0 || (q.status.length === 1 && q.status[0] === 'open') ? 'open' : Object.keys(PILLS).find((k) => q.status.length === 1 && q.status[0] === PILLS[k][0]));
const activeCount = (q) => (pillOf(q) ? 0 : q.status.length) + q.tags.length + q.attendees.length + (q.sort === 'recorded' ? 0 : 1) + (q.period ? 1 : 0);
// The picked kind lives here while no period is set, so the input type follows the buttons.
let periodKind = 'week';
function renderPeriod() {
  const p = query.period;
  if (p) periodKind = p.kind;
  const chosen = p !== null || pickedKind ? periodKind : 'all';
  for (const b of document.querySelectorAll('#periodSet .seg button')) b.setAttribute('aria-pressed', String(b.dataset.kind === chosen));
  const input = $('periodInput');
  input.type = periodKind === 'day' ? 'date' : periodKind;
  input.hidden = !pickedKind && !p;
  input.value = p ? toInputValue(p) : input.value;
  $('clearPeriod').hidden = !p;
  $('periodChip').hidden = !p;
  if (p) $('periodText').textContent = periodLabel(p);
}
let pickedKind = false;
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
// needs the owner and the work area is empty. Else she is at home.
let asked = false; // what this page asked for last: only a change sends her home, a seat in the work area stays hers
const SEATS = { errorSeat: ['trouble'], emptySeat: ['rest', { size: 88 }], startSeat: ['ask'] };
function seatStrip() {
  if (document.querySelector('.edit-buttons:not([hidden])')) return; // she is at Save of the open text
  const busy = matchMedia(WIDE).matches && (pane.id || sheet);
  let spot = null;
  if (!busy && !$('loadError').hidden) spot = 'errorSeat';
  else if (!sheet && !$('empty').hidden) spot = 'emptySeat';
  else if (!busy && !selected.size && !$('needsStrip').hidden) spot = 'startSeat'; // while you select she is at home
  if (!spot && !asked) return;
  asked = !!spot;
  light.then(({ seat }) => (spot ? seat($(spot), ...SEATS[spot]) : seat(null)));
}
matchMedia(WIDE).addEventListener('change', seatStrip);
// The one stuck recording opens as its row does. Several show in the list.
$('stuckLink').addEventListener('click', (e) => {
  if (!isPlainClick(e)) return;
  const record = records.find((r) => r.id === calmLine(records).stuck);
  if (!record) { e.preventDefault(); setQuery({ ...parseQuery(''), status: ['failed'] }); return; }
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
  renderFacets();
  const shown = applyQuery(records, query);
  drawn = new Date();
  $('recordings').classList.toggle('groups', !flat(query));
  // A redraw (live message, reload) must not close a row the owner has swiped open.
  const swiped = [...$('recordings').querySelectorAll('.track')].filter((t) => t.scrollLeft > 0).map((t) => [t.closest('li').dataset.id, t.scrollLeft]);
  selected = keepShown(selected, shown);
  $('recordings').replaceChildren(...listNodes(shown, query, drawn));
  rove();
  renderBar(shown);
  for (const [id, left] of swiped) $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"] .track`)?.scrollTo({ left, behavior: 'instant' });
  showEmpty(loaded && records.length === 0); // never while the list loads
  const none = records.length > 0 && shown.length === 0;
  const allTold = none && pillOf(query) === 'open' && !query.text && activeCount(query) === 0; // nothing left in Open, no search, no drawer filter
  $('noMatch').hidden = !none || allTold;
  $('allTold').hidden = !allTold;
  $('noMatchText').textContent = query.text ? `Nothing with “${query.text}”.` : 'No recordings match these filters.';
  $('sort').value = query.sort;
  renderNeeds();
  renderPeriod();
  const active = activeCount(query);
  $('filterButton').querySelector('.badge')?.remove();
  if (active) { const badge = el('span', 'badge', String(active)); badge.setAttribute('aria-label', `${active} on`); $('filterButton').append(badge); }
  for (const b of $('pills').children) b.setAttribute('aria-pressed', String(b.dataset.pill === pillOf(query)));
  if ($('q').value.trim() !== query.text) $('q').value = query.text; // a reload or a clear sets the box; typing keeps its spaces
  syncSearch();
  $('paneEmpty').textContent = told || (records.length > 0 && records.every(isProcessed)) ? 'All told. Nothing left to read.' : 'Pick a finished recording. I read it to you here.';
  renderStatus();
  $('clearFilters').hidden = active === 0;
  $('filtersDone').textContent = shown.length ? `Show ${plural(shown.length)}` : 'Nothing matches';
}
// An empty list has one button: the Add of the header moves into the block, so the page never has two.
function showEmpty(none) {
  $('empty').hidden = !none;
  if (none === document.body.hasAttribute('data-none')) return;
  document.body.toggleAttribute('data-none', none);
  const add = $('add');
  const focused = document.activeElement === $('pick');
  if (none) {
    closeDrawer({ keepFocus: true });
    $('emptyAdd').append(add);
  } else document.querySelector('header.top details.profile').before(add);
  if (focused) $('pick').focus();
}
// The status chips count all recordings. A status that no recording has does not show, unless it filters the list.
function renderStatus() {
  const groups = records.map(statusGroup);
  for (const box of document.querySelectorAll('#filters input[name=status]')) {
    const n = groups.filter((g) => g === box.value).length;
    box.checked = query.status.includes(box.value);
    box.parentElement.querySelector('.n').textContent = String(n);
    box.parentElement.hidden = n === 0 && !box.checked && box !== document.activeElement;
  }
}
// Draw again when the local date changes, so Today moves to This week without a reload.
function redrawAtMidnight() {
  setTimeout(() => { render(); redrawAtMidnight(); }, msToNextDay(new Date()) + 50);
}
redrawAtMidnight();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && new Date().toDateString() !== drawn.toDateString()) render();
});
function setQuery(next) {
  query = next;
  syncUrl();
  render();
}
$('q').addEventListener('input', (e) => setQuery({ ...query, text: e.target.value.trim() }));
// On a phone the field is folded into a button (css/index.css). It is open while it has the focus or holds text.
const header = document.querySelector('header.top');
function syncSearch() {
  const open = !!$('q').value.trim() || document.activeElement === $('q');
  header.toggleAttribute('data-search', open && !document.body.hasAttribute('data-none')); // an empty list has no search
}
$('searchButton').addEventListener('click', () => { header.setAttribute('data-search', ''); $('q').focus(); });
$('q').addEventListener('focusout', syncSearch);
$('q').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing || !matchMedia('(max-width: 699px)').matches) return; // the wide field clears itself
  e.preventDefault();
  e.stopPropagation(); // this Escape closes the search only: the selection stays
  setQuery({ ...query, text: '' });
  header.removeAttribute('data-search');
  $('searchButton').focus();
});
$('pills').addEventListener('click', (e) => { const k = e.target.closest('button')?.dataset.pill; if (k) setQuery({ ...query, status: PILLS[k] }); });
$('sort').addEventListener('change', (e) => setQuery({ ...query, sort: e.target.value }));
// No period: "Any time" is chosen and the input is gone.
function clearPeriod() {
  pickedKind = false;
  $('periodInput').value = '';
  setQuery({ ...query, period: null });
}
for (const b of document.querySelectorAll('#periodSet .seg button')) {
  b.addEventListener('click', () => {
    if (b.dataset.kind === 'all') return clearPeriod();
    periodKind = b.dataset.kind;
    pickedKind = true;
    $('periodInput').value = '';
    setQuery({ ...query, period: null });
  });
}
// Firefox shows a text box for week and month: a typed value counts once it is complete.
$('periodInput').addEventListener('input', (e) => {
  const period = fromInput(periodKind, e.target.value);
  if (period) setQuery({ ...query, period });
});
$('periodInput').addEventListener('change', (e) => setQuery({ ...query, period: fromInput(periodKind, e.target.value) }));
for (const link of document.querySelectorAll('#clearPeriod, #periodClear')) {
  link.addEventListener('click', (e) => { e.preventDefault(); clearPeriod(); });
}
$('filters').addEventListener('change', (e) => {
  if (e.target.name !== 'status') return;
  setQuery({ ...query, status: [...document.querySelectorAll('#filters input[name=status]:checked')].map((b) => b.value) });
});
document.querySelector('.clear-link').addEventListener('click', () => {
  setQuery(parseQuery(''));
  $('pills').querySelector('[aria-pressed=true]')?.focus(); // the button is gone now
});
// Clear all empties the panel. The search and the pill stay.
$('clearFilters').addEventListener('click', () => {
  pickedKind = false;
  $('periodInput').value = '';
  const pill = pillOf(query);
  setQuery({ ...parseQuery(''), text: query.text, status: pill ? PILLS[pill] : [] });
  $('filtersClose').focus(); // the button is gone now
});
// From 1024 px the panel stands beside the list and the page stays in use. Below it is a sheet that keeps the focus.
const filtersOpen = () => $('filters').classList.contains('open');
const controls = () => [...$('filters').querySelectorAll('button, input, select, a[href]')].filter((c) => !c.disabled && c.getClientRects().length);
function fitFilters() {
  const narrow = !matchMedia(WIDE).matches;
  if (narrow) $('filters').setAttribute('aria-modal', 'true'); else $('filters').removeAttribute('aria-modal');
  $('filtersDone').className = narrow ? 'primary' : '';
}
matchMedia(WIDE).addEventListener('change', fitFilters);
function openDrawer() {
  fitFilters();
  $('filters').classList.add('open');
  $('filterButton').setAttribute('aria-expanded', 'true');
  $('filtersClose').focus(); // not the first control: with an active filter that is Clear all
}
// false when it was closed already. keepFocus: the press that closes it has put the focus on another control.
function closeDrawer({ keepFocus = false } = {}) {
  if (!filtersOpen()) return false;
  $('filters').classList.remove('open');
  $('filterButton').setAttribute('aria-expanded', 'false');
  if (!keepFocus) $(selected.size ? 'bulkDone' : 'filterButton').focus(); // while you select the filter button is gone
  return true;
}
$('filterButton').addEventListener('click', () => { if (!closeDrawer()) openDrawer(); });
$('filtersClose').addEventListener('click', () => closeDrawer());
$('filtersDone').addEventListener('click', () => closeDrawer());
// A press outside closes it. Capture: before a handler of the target draws the list again.
document.addEventListener('click', (e) => {
  if (!e.detail || $('filters').contains(e.target) || $('filterButton').contains(e.target)) return; // detail 0: not a pointer
  closeDrawer({ keepFocus: document.activeElement !== document.body && !$('filters').contains(document.activeElement) });
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !filtersOpen() || matchMedia(WIDE).matches) return;
  const all = controls();
  const at = all.indexOf(document.activeElement);
  if (at >= 0 && at !== (e.shiftKey ? 0 : all.length - 1)) return;
  e.preventDefault();
  all.at(e.shiftKey ? -1 : 0).focus();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (closeDrawer()) return; // the selection stays
  if (mode) { const open = PARTS[mode]; openPart(''); $(open).focus(); } else if (selected.size) clearSelection(); // the open part closes first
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
  const retried = document.activeElement === $('tryNow'); // read it before the button hides
  showLoadError(false);
  held(); // a waiting change stays on the screen
  if (pane.id && !records.some((r) => r.id === pane.id)) closeWork(); // deleted elsewhere
  render();
  if (firstList) { firstList = false; groundLoaded(); openFirst(); } // once: a later change does not draw the ground again
  if (retried) (selected.size ? $('bulkDone') : records.length ? $('pills').querySelector('[aria-pressed=true]') ?? $('pills').firstElementChild : $('pick')).focus();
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
  const view = await bulkApi.get(record.id).catch(() => null);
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

// --- selection panel: people, tags, processed, download and delete for many recordings ---
let shownNow = [];
let mode = ''; // the part that is open: 'people', 'tag', 'delete' or ''
let part = null;
let partToken = 0;
let partCount = 0;
let held = () => {}; // draws a waiting change again on a list that was just loaded
let keyboard = false; // the last press in the panel came from the keyboard
const PARTS = { people: 'bulkPeople', tag: 'bulkTag', delete: 'bulkDelete' };
const bulkApi = {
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
function renderBar(shown = shownNow) {
  shownNow = shown;
  const n = selected.size;
  $('bulkBar').hidden = n === 0;
  $('bulkHead').hidden = n === 0;
  document.body.classList.toggle('selecting', n > 0);
  if (n === 0 && mode) openPart('');
  $('bulkCount').textContent = `${n} selected`;
  $('bulkAll').hidden = shown.every((r) => selected.has(r.id));
  $('bulkAll').textContent = `Select all ${shown.length}`;
  renderActions();
  if (mode === 'delete' && partCount !== n) openPart('delete'); // the question names the count
  else part?.update?.();
  sizePanel();
}
// An action that does not work for all of them shows for how many it does.
function renderActions() {
  const n = selected.size;
  const open = shownNow.filter((r) => selected.has(r.id) && r.state === 'Done' && !r.processedAt).length;
  const counts = { bulkProcessed: open, bulkDownload: withOutput().length };
  for (const [id, k] of Object.entries(counts)) {
    const some = k > 0 && k < n;
    const badge = $(id).querySelector('.of');
    badge.hidden = !some;
    badge.textContent = some ? String(k) : '';
    if (some) $(id).setAttribute('aria-label', `${$(id).querySelector('.l').textContent}, ${k} of ${n}`);
    else $(id).removeAttribute('aria-label');
  }
  $('bulkDownload').disabled = counts.bulkDownload === 0;
  $('bulkDownload').title = counts.bulkDownload ? '' : 'None of these has a text yet';
  $('bulkProcessed').disabled = counts.bulkProcessed === 0;
  $('bulkProcessed').title = counts.bulkProcessed ? '' : 'None of these is finished and still to be processed';
}
// An open part takes room from the list: scroll so that the selected rows stay above it.
// After the part grew by `grew` pixels, only the rows that were in sight above it count.
function revealSelected(grew) {
  let rows = [...$('recordings').querySelectorAll('li.picked')];
  if (!rows.length) return;
  const wide = matchMedia(WIDE).matches; // a wide screen scrolls the list column, not the page
  const column = document.querySelector('.home-list');
  const top = (wide ? column.getBoundingClientRect().top : 0) + document.querySelector('.list-head').offsetHeight + ($('recordings').querySelector('.day-head')?.offsetHeight ?? 0);
  const panelTop = $('bulkBar').getBoundingClientRect().top;
  if (grew !== undefined) rows = rows.filter((row) => { const r = row.getBoundingClientRect(); return r.top >= top - 1 && r.bottom <= panelTop + grew + 1; });
  if (!rows.length) return;
  const first = rows[0].getBoundingClientRect();
  const hidden = rows.at(-1).getBoundingClientRect().bottom - panelTop;
  const by = first.top < top ? first.top - top : Math.max(0, Math.min(hidden, first.top - top));
  (wide ? column : window).scrollBy({ top: by, behavior: 'instant' });
}
// The toast sits above the panel.
const sizePanel = () => document.documentElement.style.setProperty('--bulk-h', $('bulkBar').hidden ? '0px' : `${$('bulkBar').offsetHeight}px`);
// The list does not carry an "has output" flag, so a Done row stands for one.
const withOutput = () => shownNow.filter((r) => selected.has(r.id) && r.state === 'Done');
const MAX_ZIP_IDS = 100;
let barHeight = 0;
// A part that grows moves the toast and the end of the page, and can cover a selected row: a late line, such as the preview.
new ResizeObserver(() => {
  const grew = $('bulkBar').offsetHeight - barHeight;
  barHeight += grew;
  sizePanel();
  if (mode && grew > 0) revealSelected(grew);
}).observe($('bulkBar'));
function clearSelection() {
  selected = new Set();
  anchor = null;
  render();
}
$('bulkDone').addEventListener('click', clearSelection);
$('bulkAll').addEventListener('click', () => { selected = new Set(shownNow.map((r) => r.id)); render(); $('bulkPeople').focus(); });
$('bulkBar').addEventListener('click', (e) => { keyboard = e.detail === 0; }, true);
for (const [name, id] of Object.entries(PARTS)) $(id).addEventListener('click', () => openPart(mode === name ? '' : name));

async function openPart(next) {
  const token = ++partToken;
  const opened = mode !== next; // false when the delete question is made again for a new count
  mode = next;
  part = null;
  for (const [name, id] of Object.entries(PARTS)) $(id).setAttribute('aria-expanded', String(name === next));
  const host = $('bulkPart');
  if (!next) { host.hidden = true; sizePanel(); return; }
  if (next === 'delete') {
    partCount = selected.size;
    part = fillDeletePart(host, { count: () => selected.size, onYes: confirmDelete, onKeep: () => { openPart(''); $('bulkDelete').focus(); } });
  } else {
    const suggestions = await loadSuggestions(next === 'people' ? 'attendees' : 'tags');
    if (token !== partToken) return; // another press came while the names loaded
    part = fillChoosePart(host, { kind: next, count: () => selected.size, suggestions, onApply: (chosen) => applyLabels(next, chosen), present: () => presentLabels(next), onRemove: (value) => removeLabelFromSelected(next, value) });
    if (next === 'people') askPreview(token);
  }
  host.hidden = false;
  // The part stands before the bar, so the keyboard goes into it: Tab would not reach it from the button.
  if (next === 'delete') part.focus(); // the safe answer
  else if (keyboard) host.querySelector('button, input')?.focus();
  sizePanel();
  if (opened) revealSelected();
}
// The line shows when a finished recording of the selection has a label without a name. The server counts: the list carries no transcript.
async function askPreview(token) {
  const ids = [...selected].filter((id) => shownNow.some((r) => r.id === id && r.state === 'Done'));
  if (!ids.length || ids.length > 100) return;
  const res = await fetch('/api/recordings/speakers-unknown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(() => null);
  if (res?.ok && token === partToken) part?.setAsk((await res.json()).count > 0);
}
$('bulkDownload').addEventListener('click', () => {
  const ids = withOutput().map((r) => r.id);
  if (ids.length > MAX_ZIP_IDS) { toast('Select at most 100.'); return; }
  const left = selected.size - ids.length;
  const a = document.createElement('a');
  a.href = ids.length === 1 ? `/api/recordings/${encodeURIComponent(ids[0])}/artifacts/output.md` : '/api/recordings/outputs.zip?' + ids.map((id) => 'id=' + encodeURIComponent(id)).join('&');
  a.click(); // a plain GET: the browser streams the file to disk. The selection stays.
  toast(`Downloading ${ids.length} text${ids.length === 1 ? '' : 's'}.` + (left ? ` ${left} ${left === 1 ? 'has' : 'have'} no text yet.` : ''));
});

// People, Tag and Delete wait for the toast and send after it: Undo has nothing to take back.
// apply() changes the list on the screen and can run again on a new list. revert() undoes it. send() reports { failed: [ids] }.
function change({ ids, text, apply, revert, send }) {
  const redo = () => { apply(); };
  let h;
  h = defer({
    apply: () => { held = redo; redo(); selected = new Set(); anchor = null; openPart(''); render(); },
    revert: () => { revert(); selected = new Set(ids); render(); },
    send: async (options) => {
      const { failed = [] } = (await send(options)) ?? {};
      if (options?.keepalive) return;
      if (failed.length) { selected = new Set(failed); render(); toast(`${failed.length} of ${plural(ids.length)} failed.`); }
      reload(); // the filter counts follow the new labels
    },
    onEnd: () => { if (held === redo) held = () => {}; endToast(h); },
  });
  toast(text, (kbd) => { h.undo(); if (kbd) $('bulkPeople').focus(); }, h);
  if (keyboard) $('status').querySelector('button')?.focus();
}

function applyLabels(kind, chosen) {
  const ids = [...selected];
  const added = kind === 'people' ? { attendees: chosen } : { tags: chosen };
  const before = new Map(ids.map((id) => { const r = records.find((x) => x.id === id); return [id, { tags: r?.tags ?? [], attendees: r?.attendees ?? [] }]; }));
  const next = (v) => ({ tags: addLabels(v.tags, added.tags ?? [], exact) ?? v.tags, attendees: addLabels(v.attendees, added.attendees ?? [], ignoreCase) ?? v.attendees });
  const n = ids.length;
  const who = chosen.length === 1 ? chosen[0] : `${chosen.length} people`;
  change({
    ids,
    text: kind === 'people' ? `${who} added to ${plural(n)}.` : `Tagged ${plural(n)}.`,
    apply: () => { for (const [id, v] of before) { const r = records.find((x) => x.id === id); if (r) Object.assign(r, next(v)); } },
    revert: () => { for (const [id, v] of before) { const r = records.find((x) => x.id === id); if (r) Object.assign(r, v); } },
    send: async ({ keepalive } = {}) => {
      if (!keepalive) return addToAll(ids, { added, api: bulkApi });
      // The page is going: no time to read each recording again. Send the values worked out here.
      for (const [id, v] of before) { const body = next(v); bulkApi.patch(id, kind === 'people' ? { attendees: body.attendees } : { tags: body.tags }, true).catch(() => {}); }
    },
  });
}

const labelKey = (kind) => (kind === 'people' ? 'attendees' : 'tags');
const labelSame = (kind) => (kind === 'people' ? ignoreCase : exact);
// Each value that one or more selected recordings have, with the number of those recordings.
function presentLabels(kind) {
  const counts = new Map();
  for (const r of records) if (selected.has(r.id)) for (const v of r[labelKey(kind)] ?? []) { const k = kind === 'people' ? v.toLowerCase() : v; const c = counts.get(k) ?? { value: v, count: 0 }; c.count++; counts.set(k, c); }
  return [...counts.values()];
}
function removeLabelFromSelected(kind, value) {
  const key = labelKey(kind);
  const same = labelSame(kind);
  const ids = [...selected].filter((id) => records.find((x) => x.id === id)?.[key]?.some((v) => same(v, value)));
  const before = new Map(ids.map((id) => [id, [...records.find((x) => x.id === id)[key]]]));
  const set = (id, list) => { const r = records.find((x) => x.id === id); if (r) r[key] = list; };
  change({
    ids,
    text: `${value} taken off ${plural(ids.length)}.`,
    apply: () => { for (const [id, list] of before) set(id, removeLabel(list, value, same)); },
    revert: () => { for (const [id, list] of before) set(id, list); },
    send: async ({ keepalive } = {}) => {
      if (keepalive) { for (const [id, list] of before) bulkApi.patch(id, { [key]: removeLabel(list, value, same) }, true).catch(() => {}); return; }
      const failed = [];
      for (const id of ids) {
        try { // read again: the list on the screen can be old
          const list = (await bulkApi.get(id))[key] ?? [];
          if (list.some((v) => same(v, value))) await bulkApi.patch(id, { [key]: removeLabel(list, value, same) });
        } catch { failed.push(id); }
      }
      return { failed };
    },
  });
}

function confirmDelete() {
  const ids = [...selected];
  const gone = records.filter((r) => ids.includes(r.id));
  change({
    ids,
    text: `${plural(ids.length)} deleted.`,
    apply: () => { records = records.filter((r) => !ids.includes(r.id)); if (ids.includes(pane.id)) closeWork(); },
    revert: () => { records = [...records, ...gone.filter((g) => !records.some((r) => r.id === g.id))]; },
    send: async ({ keepalive } = {}) => {
      const failed = [];
      const queue = [...gone];
      const one = async (r) => {
        const res = await fetch('/api/recordings/' + encodeURIComponent(r.id), { method: 'DELETE', keepalive: !!keepalive }).catch(() => null);
        if (res && (res.ok || res.status === 404)) await removeForRecording(r.id); // a 404 is deleted
        else failed.push(r);
      };
      // At most 3 at the same time. A page that goes away has no time to wait for a turn.
      await Promise.all(Array.from({ length: Math.min(keepalive ? queue.length : 3, queue.length) }, async () => { for (let r; (r = queue.shift());) await one(r); }));
      records = [...records, ...failed.filter((g) => !records.some((r) => r.id === g.id))]; // a failed row comes back
      return { failed: failed.map((r) => r.id) };
    },
  });
}

// Processed sends at once, as a tick does. Undo sends the opposite for the changed ids.
$('bulkProcessed').addEventListener('click', async () => {
  const rows = shownNow.filter((r) => selected.has(r.id) && r.state === 'Done' && !r.processedAt);
  if (!rows.length) return;
  flushPending();
  const ids = rows.map((r) => r.id);
  const was = [...selected];
  const mark = (list, on) => { for (const id of list) { const r = records.find((x) => x.id === id); if (r) r.processedAt = on ? new Date().toISOString() : null; } };
  mark(ids, true);
  selected = new Set(); anchor = null;
  openPart('');
  render();
  toast(`${plural(ids.length)} processed.`, async (kbd) => {
    mark(ids, false);
    selected = new Set(was);
    render();
    if (kbd) $('bulkPeople').focus();
    const res = await Promise.all(ids.map((id) => patchInOrder(id, { processed: false })));
    if (res.some((r) => !r?.ok)) { toast('Update failed.'); reload(); }
  });
  if (keyboard) $('status').querySelector('button')?.focus();
  const results = await Promise.all(ids.map((id) => patchInOrder(id, { processed: true })));
  const failed = ids.filter((id, i) => !results[i]?.ok);
  if (failed.length) { mark(failed, false); selected = new Set(failed); render(); toast(`${failed.length} of ${plural(ids.length)} failed.`); }
});
// Join sends at once and has no Undo: deleting the joined recording un-joins it.
const NOT_CONVERTED = ['AwaitingDetails', 'Uploaded', 'Queued', 'Converting'];
$('bulkJoin').addEventListener('click', async () => {
  const ids = [...selected];
  if (ids.length < 2) { toast('Select 2 or more to join.'); return; }
  const byKeyboard = keyboard;
  flushPending();
  openPart('');
  $('bulkJoin').disabled = true; // a second press would join twice
  const { id, reason } = await joinSelected(ids);
  $('bulkJoin').disabled = false;
  if (!id) {
    toast(joinRefusalText(reason, records.filter((r) => ids.includes(r.id) && NOT_CONVERTED.includes(r.state)).map((r) => r.title)));
    if (byKeyboard) $('bulkJoin').focus(); // the disabled button dropped the focus
    return;
  }
  for (const joined of ids) selected.delete(joined); // rows picked during the request stay selected
  anchor = null;
  render();
  const link = el('a', 'btn quiet', 'Open');
  link.href = '/recording.html?id=' + encodeURIComponent(id);
  link.addEventListener('click', (e) => {
    const record = records.find((r) => r.id === id);
    if (record && isPlainClick(e) && matchMedia(WIDE).matches) { e.preventDefault(); openInPane(record, true); }
  });
  toast(`Joined ${ids.length} recordings.`, null, null, link);
  if (byKeyboard) link.focus(); // the focus would be lost
  reload();
});
addEventListener('pagehide', () => flushPending({ keepalive: true }));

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
