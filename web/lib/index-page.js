import { stateView, formatWhen, needsYou } from '/lib/status.js';
import { dateGroups, listDate, rowWhen, msToNextDay } from '/lib/date-groups.js';
import { addToOutbox, removeForRecording } from '/lib/outbox.js';
import { connectLive } from '/lib/live.js';
import { initProfileMenu, forgetKept, userKey } from '/lib/profile-menu.js';
import { addToAll, keepShown } from '/lib/bulk.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import { createReadingPane, isPlainClick, WIDE } from '/lib/reading-pane.js';
import { applyQuery, facets, isEmpty, needsOrder, nextNeeds, parseQuery, toSearch, fromInput, toInputValue, periodLabel } from '/lib/list-filter.js';

const when = (r) => formatWhen(listDate(r));
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const $ = (id) => document.getElementById(id);

// Selection mode: the Set of ids lives outside the DOM, so a redraw keeps it.
let selecting = false;
let selected = new Set();

function selectRowFor(r, dateText, view) {
  const li = el('li', 'swipe');
  li.dataset.id = r.id;
  const row = el('label', 'row select-row');
  const box = el('input', '');
  box.type = 'checkbox';
  box.checked = selected.has(r.id);
  box.addEventListener('change', () => { if (box.checked) selected.add(r.id); else selected.delete(r.id); renderBar(); });
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', r.title), el('span', 'row-meta', dateText));
  row.append(box, main, el('span', `chip tone-${view.tone}`, view.chip));
  li.append(row);
  return li;
}

// A processed row is a Done row with the owner's mark. 'Processed' is not a state, so it stays out of STATES.
const isProcessed = (r) => r.state === 'Done' && !!r.processedAt;
const viewOf = (r) => (isProcessed(r) ? { ...stateView(r.state), chip: 'Processed', tone: 'muted' } : stateView(r.state));

function rowFor(r, dateText = when(r)) {
  const view = viewOf(r);
  if (selecting) return selectRowFor(r, dateText, view);
  const li = el('li', 'swipe');
  const track = el('div', 'track');
  const a = el('a', 'row');
  a.href = '/recording.html?id=' + encodeURIComponent(r.id);
  if (pane.id === r.id) a.setAttribute('aria-current', 'true');
  a.addEventListener('click', (e) => {
    if (!isPlainClick(e)) return;
    // A Done row opens in the pane on a wide screen. Other clicks and other rows follow the link.
    if (r.state === 'Done' && matchMedia(WIDE).matches) { e.preventDefault(); openInPane(r, true); return; }
    keepForNext(r);
  });
  const orb = el('span', `orb tone-${view.tone}` + (needsYou(r.state) ? ' needs-you' : ''));
  orb.append(el('span', `glyph g-${view.glyph}`));
  orb.firstChild.setAttribute('aria-hidden', 'true');
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', r.title), el('span', 'row-meta', dateText));
  a.append(orb, main, el('span', `chip tone-${view.tone}`, view.chip));
  const del = el('button', 'del');
  del.type = 'button';
  del.setAttribute('aria-label', `Delete ${r.title}`);
  del.append(el('span', 'glyph g-delete'));
  del.firstChild.setAttribute('aria-hidden', 'true');
  del.addEventListener('click', () => askDelete(li, r));
  const actions = el('div', 'actions');
  if (r.state === 'Done') actions.append(markButton(r));
  actions.append(del);
  track.append(a, actions);
  li.append(track);
  li.dataset.id = r.id;
  return li;
}

function markButton(r) {
  const mark = el('button', 'mark-btn');
  mark.type = 'button';
  mark.setAttribute('aria-label', `Mark ${r.title} as ${isProcessed(r) ? 'not ' : ''}processed`);
  mark.append(el('span', 'glyph g-check'));
  mark.firstChild.setAttribute('aria-hidden', 'true');
  mark.addEventListener('click', () => setProcessed(r, !isProcessed(r)));
  return mark;
}

// The row changes at once. A failed request puts the old mark back.
async function setProcessed(record, processed) {
  const before = record.processedAt;
  record.processedAt = processed ? new Date().toISOString() : null;
  render();
  $('recordings').querySelector(`li[data-id="${CSS.escape(record.id)}"] .mark-btn`)?.focus(); // a redraw must not drop the keyboard position
  toast(processed ? 'Marked as processed.' : 'Marked as not processed.');
  const res = await fetch('/api/recordings/' + encodeURIComponent(record.id), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ processed }),
  }).catch(() => null);
  if (res?.ok) return;
  record.processedAt = before;
  render();
  toast('Update failed.');
}

// The confirm row replaces the row. Keep or Escape puts the row back and focuses its trash button.
function askDelete(li, record) {
  const track = li.firstChild;
  const orb = el('span', 'orb tone-bad');
  orb.append(el('span', 'glyph g-delete'));
  orb.firstChild.setAttribute('aria-hidden', 'true');
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', record.title), el('span', 'row-meta', 'Delete for good?'));
  const keep = el('button', 'btn quiet', 'Keep');
  keep.type = 'button';
  const yes = el('button', 'btn yes');
  yes.type = 'button';
  const glyph = el('span', 'glyph g-delete');
  glyph.setAttribute('aria-hidden', 'true');
  yes.append(glyph, 'Delete');
  const asking = el('div', 'row asking');
  asking.append(orb, main, keep, yes);
  const restore = () => { asking.replaceWith(track); track.querySelector('.del').focus(); };
  const shownAt = Date.now();
  keep.addEventListener('click', restore);
  asking.addEventListener('keydown', (e) => { if (e.key === 'Escape') restore(); });
  yes.addEventListener('click', async () => {
    if (Date.now() - shownAt < 400) return; // a fast double tap on the phone hits this button too
    yes.disabled = true;
    if (!(await deleteRecording(record))) { yes.disabled = false; asking.replaceWith(track); track.querySelector('.del').focus(); }
  });
  track.replaceWith(asking);
  keep.focus();
}

let toastTimer;
function toast(text) {
  $('status').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('status').textContent = ''; }, 4000);
}

// true when the recording is gone and the list is drawn again.
async function deleteRecording(record) {
  const res = await fetch('/api/recordings/' + encodeURIComponent(record.id), { method: 'DELETE' }).catch(() => null);
  if (!res || (!res.ok && res.status !== 404)) { toast('Delete failed.'); return false; }
  await removeForRecording(record.id);
  records = records.filter((r) => r.id !== record.id);
  if (pane.id === record.id) pane.clear();
  render();
  toast(`Deleted "${record.title}".`);
  return true;
}

const pane = createReadingPane(
  { root: $('pane'), title: $('paneTitle'), date: $('paneDate'), open: $('paneOpen'), download: $('paneDownload'), copy: $('paneCopy'), body: $('paneBody') },
  { onChange: (id) => { syncUrl(); markCurrent(id); } },
);
function openInPane(record, focus) {
  const done = pane.show(record, when(record));
  if (focus) $('paneTitle').focus();
  return done;
}
function markCurrent(id) {
  for (const a of $('recordings').querySelectorAll('a.row')) {
    if (a.closest('li').dataset.id === id) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
  }
}
// The choice sits in the URL next to the filter values.
function syncUrl() {
  const filters = toSearch(query);
  const open = pane.id ? `${filters ? '&' : '?'}open=${encodeURIComponent(pane.id)}` : '';
  history.replaceState(null, '', location.pathname + filters + open);
}
let restoreOpen = new URLSearchParams(location.search).get('open');
// Escape empties the pane and gives the focus back to its row.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !pane.id || selecting || $('bulkDialog').open) return;
  const id = pane.id;
  pane.clear();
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

// The same steps as share() in web/sw.js, without the service worker.
$('pick').addEventListener('change', async (event) => {
  const ids = [];
  for (const file of event.target.files) ids.push(await addToOutbox(file));
  if (ids.length) location.href = `/add.html?local=${ids.join(',')}`;
});

let records = [];
let drawn = new Date();
let reloading = false;
let query = parseQuery(location.search);

const FACET_LIMIT = 8;
const expanded = new Set();
// A checkbox per entry, label "value (count)". A picked value no record has stays listed with count 0.
function fillFacet(listEl, entries, picked, onChange) {
  const lower = (v) => v.toLowerCase();
  const all = [...entries, ...picked.filter((p) => !entries.some((e) => lower(e.value) === lower(p))).map((value) => ({ value, count: 0 }))];
  const open = expanded.has(listEl.id);
  const isPicked = (e) => picked.some((p) => lower(p) === lower(e.value));
  // The 8 most used, plus every picked entry so the owner sees what filters the list.
  const shown = open ? all : all.filter((e, i) => i < FACET_LIMIT || isPicked(e));
  const nodes = shown.flatMap((e, i) => {
    const id = `${listEl.id}-${i}`;
    const box = document.createElement('input');
    box.type = 'checkbox'; box.id = id; box.value = e.value; box.checked = isPicked(e);
    const label = el('label', '', `${e.value} (${e.count})`);
    label.htmlFor = id;
    return [box, label];
  });
  if (all.length > shown.length) {
    const more = el('button', 'btn', 'Show all');
    more.type = 'button';
    more.addEventListener('click', () => { expanded.add(listEl.id); renderFacets(); });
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
  for (const b of document.querySelectorAll('#periodSet .seg button')) b.setAttribute('aria-pressed', String(b.dataset.kind === periodKind && (p !== null || pickedKind)));
  const input = $('periodInput');
  input.type = periodKind === 'day' ? 'date' : periodKind;
  input.hidden = !pickedKind && !p;
  input.value = p ? toInputValue(p) : input.value;
  $('clearPeriod').hidden = !p;
  $('periodChip').hidden = !p;
  if (p) $('periodText').textContent = periodLabel(p);
}
let pickedKind = false;
let lastNeedsId = null;
function renderNeeds() {
  const total = needsOrder(records).length;
  $('needs').hidden = total === 0;
  $('needsText').textContent = String(total);
  $('needs').setAttribute('aria-label', `Go to the next recording that needs you. ${total} need you.`);
}
function onNeeds() {
  if (!isEmpty(query)) setQuery({ ...parseQuery(''), sort: query.sort }); // setQuery renders
  const next = nextNeeds(needsOrder(records), lastNeedsId);
  if (!next) return;
  lastNeedsId = next.id;
  const li = $('recordings').querySelector(`li[data-id="${CSS.escape(next.id)}"]`);
  const row = li.querySelector('.row');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  row.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
  row.classList.remove('flash');
  void row.offsetWidth; // restart the animation on a repeat press
  row.classList.add('flash');
  row.focus({ preventScroll: true });
  $('needsText').textContent = `${next.position}/${next.total}`;
}
$('needs').addEventListener('click', onNeeds);
function render() {
  renderFacets();
  const shown = applyQuery(records, query);
  drawn = new Date();
  $('recordings').classList.toggle('groups', !flat(query));
  // A redraw (live message, reload) must not close a row the owner has swiped open.
  const swiped = [...$('recordings').querySelectorAll('.track')].filter((t) => t.scrollLeft > 0).map((t) => [t.closest('li').dataset.id, t.scrollLeft]);
  if (selecting && records.length === 0) selecting = false;
  if (selecting) selected = keepShown(selected, shown);
  const focusId = selecting ? document.activeElement?.closest?.('li[data-id]')?.dataset.id : null;
  $('recordings').replaceChildren(...listNodes(shown, query, drawn));
  if (focusId) $('recordings').querySelector(`li[data-id="${CSS.escape(focusId)}"] input`)?.focus(); // a redraw must not drop the keyboard position
  $('selectButton').hidden = records.length === 0 || selecting;
  renderBar(shown);
  for (const [id, left] of swiped) $('recordings').querySelector(`li[data-id="${CSS.escape(id)}"] .track`)?.scrollTo({ left, behavior: 'instant' });
  $('empty').hidden = records.length > 0;
  const none = records.length > 0 && shown.length === 0;
  const allTold = none && pillOf(query) === 'open' && !query.text && activeCount(query) === 0; // nothing left in Open, no search, no drawer filter
  $('noMatch').hidden = !none || allTold;
  $('allTold').hidden = !allTold;
  $('sort').value = query.sort;
  renderNeeds();
  renderPeriod();
  const active = activeCount(query);
  $('filterButton').textContent = 'More filters';
  if (active) { const badge = el('span', 'badge', String(active)); badge.setAttribute('aria-label', `${active} on`); $('filterButton').append(badge); }
  for (const b of $('pills').children) b.setAttribute('aria-pressed', String(b.dataset.pill === pillOf(query)));
  if ($('q').value.trim() !== query.text) $('q').value = query.text; // a reload or a clear sets the box; typing keeps its spaces
  $('paneEmpty').textContent = records.length > 0 && records.every(isProcessed) ? 'All told. Nothing left to read.' : 'Pick a finished recording. I read it to you here.';
  for (const box of document.querySelectorAll('#filters input[name=status]')) box.checked = query.status.includes(box.value);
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
$('pills').addEventListener('click', (e) => { const k = e.target.closest('button')?.dataset.pill; if (k) setQuery({ ...query, status: PILLS[k] }); });
$('sort').addEventListener('change', (e) => setQuery({ ...query, sort: e.target.value }));
for (const b of document.querySelectorAll('#periodSet .seg button')) {
  b.addEventListener('click', () => {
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
  link.addEventListener('click', (e) => { e.preventDefault(); setQuery({ ...query, period: null }); });
}
$('filters').addEventListener('change', (e) => {
  if (e.target.name !== 'status') return;
  setQuery({ ...query, status: [...document.querySelectorAll('#filters input[name=status]:checked')].map((b) => b.value) });
});
for (const link of document.querySelectorAll('#clearFilters, .clear-link')) {
  link.addEventListener('click', (e) => { e.preventDefault(); setQuery(parseQuery('')); });
}
// The filter panel is a drawer at every width.
function openDrawer() { $('filters').classList.add('open'); $('filtersClose').focus(); }
function closeDrawer() {
  if (!$('filters').classList.contains('open')) return;
  $('filters').classList.remove('open');
  $('filterButton').focus();
}
$('filterButton').addEventListener('click', openDrawer);
$('filtersClose').addEventListener('click', closeDrawer);
$('filtersBackdrop').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('bulkDialog').open) return; // the dialog closes itself first
  closeDrawer();
  if (selecting) endSelect();
});
// Draws the list. false when it did not load.
async function loadList() {
  const list = await fetch('/api/recordings').catch(() => null); // a network error is a failed load, like a 5xx
  if (list?.status === 403) { $('denied').hidden = false; return false; }
  if (!list?.ok) { $('loadError').hidden = false; return false; }
  $('loadError').hidden = true;
  records = await list.json();
  if (pane.id && !records.some((r) => r.id === pane.id)) pane.clear(); // deleted elsewhere
  render();
  if (restoreOpen) {
    const record = records.find((r) => r.id === restoreOpen && r.state === 'Done');
    restoreOpen = null;
    if (record && matchMedia(WIDE).matches) openInPane(record, false);
  }
  return true;
}

// A state message changes one row in place. An id the list does not know reloads the list once.
// A message sent before the socket opens is lost, so every open reloads the list too.
// A request that comes while one runs makes one more run, because the running fetch may predate it.
let again = false;
async function reload() {
  if (reloading) { again = true; return; }
  reloading = true;
  let ok;
  try {
    do { again = false; ok = await loadList(); } while (again);
  } finally { reloading = false; }
  // A failed load heals itself: without this the list stays empty until the owner reloads the page.
  if (!ok && $('denied').hidden) setTimeout(reload, 2000);
}

addEventListener('tatl-uploaded', reload);
navigator.serviceWorker?.addEventListener('message', (event) => { if (event.data?.type === 'sync-result' && event.data.uploaded) reload(); });

async function onLive(m) {
  if (m.type !== 'state') return;
  const known = records.find((r) => r.id === m.id);
  if (known) {
    known.state = m.state;
    if (m.state === 'Done') known.processedAt = null; // a run again gives a new output
    render();
    if (known.id === pane.id) { if (m.state === 'Done') pane.refresh(); else pane.clear(); }
  } else {
    await reload();
  }
}

fetch('/.auth/me').then(async (response) => {
  const user = $('user');
  if (response.status === 401) {
    const link = document.createElement('a');
    forgetKept();
    link.href = '/.auth/login/github?post_login_redirect_uri=/';
    link.textContent = 'Sign in with GitHub';
    user.append(link);
    document.querySelector('details.profile').hidden = true;
  } else if (response.ok) {
    const me = await response.json();
    initProfileMenu({ details: document.querySelector('details.profile'), me });
    who = userKey(me);
    $('add').hidden = false;
    restoreKept(); // after the parts above the list have their size, so the scroll position is the one that was kept
    reload(); // connectLive reloads on open as well; a reload that runs meanwhile is joined
    connectLive(onLive, { onOpen: reload });
  }
});

// --- selection mode: add tags and attendees to many recordings ---
let shownNow = [];
function renderBar(shown = shownNow) {
  shownNow = shown;
  $('bulkBar').hidden = !selecting;
  document.body.classList.toggle('selecting', selecting);
  $('bulkCount').textContent = `${selected.size} selected`;
  $('bulkAdd').disabled = selected.size === 0;
  $('bulkDownload').disabled = withOutput().length === 0;
}
// The list does not carry an "has output" flag, so a Done row stands for one.
const withOutput = () => shownNow.filter((r) => selected.has(r.id) && r.state === 'Done');
const MAX_ZIP_IDS = 100;
function endSelect() {
  selecting = false;
  selected = new Set();
  render();
  $('selectButton').focus();
}
$('selectButton').addEventListener('click', () => { selecting = true; render(); });
$('bulkDone').addEventListener('click', endSelect);
$('bulkAll').addEventListener('click', () => { selected = new Set(shownNow.map((r) => r.id)); render(); });

const bulkChips = formEditors({ attendees: $('bulk-attendees-slot'), tags: $('bulk-tags-slot') }, loadSuggestions, 'bulk-');
const plural = (n) => `${n} recording${n === 1 ? '' : 's'}`;
$('bulkAdd').addEventListener('click', () => {
  bulkChips.set({});
  $('bulkSubmit').textContent = `Add to ${plural(selected.size)}`;
  $('bulkAsk').hidden = true;
  $('bulkDialog').showModal();
  askPreview();
});
// The line shows when a finished recording of the selection has a label without a name. The server counts: the list carries no transcript.
async function askPreview() {
  const ids = [...selected].filter((id) => shownNow.some((r) => r.id === id && r.state === 'Done'));
  if (!ids.length || ids.length > 100) return;
  const res = await fetch('/api/recordings/speakers-unknown', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(() => null);
  if (res?.ok && $('bulkDialog').open) $('bulkAsk').hidden = !((await res.json()).count > 0);
}
$('bulkDownload').addEventListener('click', () => {
  const ids = withOutput().map((r) => r.id);
  if (ids.length > MAX_ZIP_IDS) { toast('Select at most 100.'); return; }
  const left = selected.size - ids.length;
  const a = document.createElement('a');
  a.href = ids.length === 1 ? `/api/recordings/${encodeURIComponent(ids[0])}/artifacts/output.md` : '/api/recordings/outputs.zip?' + ids.map((id) => 'id=' + encodeURIComponent(id)).join('&');
  a.click(); // a plain GET: the browser streams the file to disk. The selection stays.
  toast(`Downloading ${ids.length} output${ids.length === 1 ? '' : 's'}.` + (left ? ` ${left} ${left === 1 ? 'has' : 'have'} no output yet.` : ''));
});
$('bulkCancel').addEventListener('click', () => $('bulkDialog').close());
const api = {
  get: async (id) => {
    const res = await fetch('/api/recordings/' + encodeURIComponent(id));
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  },
  patch: async (id, body) => {
    const res = await fetch('/api/recordings/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(String(res.status));
  },
};
$('bulkForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('bulkSubmit').disabled = true;
  try {
    const { done, failed } = await addToAll([...selected], { added: bulkChips.get(), api });
    $('bulkDialog').close();
    if (failed.length) selected = new Set(failed);
    toast(failed.length ? `Added to ${plural(done.length)}. ${failed.length} failed.` : `Added to ${plural(done.length)}.`);
    render();
    reload(); // the filter counts follow the new labels
  } finally { $('bulkSubmit').disabled = false; }
});

// The recording page paints its head from what the list kept. Both keys carry the user, so another user in the same tab gets nothing.
let who = null;
function keepForNext(r) {
  if (!who) return;
  sessionStorage.setItem('tatl.peek', JSON.stringify({ user: who, id: r.id, title: r.title, at: r.recordedAt ?? r.uploadedAt, state: r.state }));
  sessionStorage.setItem('tatl.list', JSON.stringify({ user: who, records, y: scrollY }));
}
// Back from a recording: draw the kept list at the same scroll position, but only after /.auth/me named the same user.
function restoreKept() {
  try {
    const kept = JSON.parse(sessionStorage.getItem('tatl.list'));
    sessionStorage.removeItem('tatl.list');
    if (kept?.user === who && Array.isArray(kept.records)) { records = kept.records; render(); scrollTo({ top: kept.y || 0, behavior: 'instant' }); }
  } catch { /* no kept list */ }
}
