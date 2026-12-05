import { stateView, formatWhen } from '/lib/status.js';
import { addToOutbox } from '/lib/outbox.js';
import { connectLive } from '/lib/live.js';
import { initProfileMenu } from '/lib/profile-menu.js';
import { applyQuery, facets, parseQuery, toSearch } from '/lib/list-filter.js';

const when = (r) => formatWhen(r.recordedAt ?? r.uploadedAt);
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const $ = (id) => document.getElementById(id);

function rowFor(r) {
  const view = stateView(r.state);
  const li = document.createElement('li');
  const a = el('a', 'row');
  a.href = '/recording.html?id=' + encodeURIComponent(r.id);
  const orb = el('span', `orb tone-${view.tone}`);
  orb.append(el('span', `glyph g-${view.glyph}`));
  orb.firstChild.setAttribute('aria-hidden', 'true');
  const main = el('span', 'row-main');
  main.append(el('span', 'row-title', r.title), el('span', 'row-meta', when(r)));
  a.append(orb, main, el('span', `chip tone-${view.tone}`, view.chip));
  li.append(a);
  li.dataset.id = r.id;
  return li;
}

const deleted = sessionStorage.getItem('tatl.deleted');
if (deleted !== null) {
  sessionStorage.removeItem('tatl.deleted');
  $('status').textContent = `Deleted "${deleted}".`;
}

// The same steps as share() in web/sw.js, without the service worker.
$('pick').addEventListener('change', async (event) => {
  const ids = [];
  for (const file of event.target.files) ids.push(await addToOutbox(file));
  if (ids.length) location.href = `/add.html?local=${ids[0]}`;
});

let records = [];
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
const activeCount = (q) => q.status.length + q.tags.length + q.attendees.length + (q.sort === 'recorded' ? 0 : 1);
function render() {
  renderFacets();
  const shown = applyQuery(records, query);
  $('recordings').replaceChildren(...shown.map(rowFor));
  $('empty').hidden = records.length > 0;
  $('noMatch').hidden = !(records.length > 0 && shown.length === 0);
  $('sort').value = query.sort;
  const active = activeCount(query);
  $('filterButton').textContent = active ? `Filter · ${active}` : 'Filter';
  for (const box of document.querySelectorAll('#filters input[name=status]')) box.checked = query.status.includes(box.value);
}
function setQuery(next) {
  query = next;
  history.replaceState(null, '', location.pathname + toSearch(query));
  render();
}
$('sort').addEventListener('change', (e) => setQuery({ ...query, sort: e.target.value }));
$('filters').addEventListener('change', (e) => {
  if (e.target.name !== 'status') return;
  setQuery({ ...query, status: [...document.querySelectorAll('#filters input[name=status]:checked')].map((b) => b.value) });
});
for (const link of document.querySelectorAll('#clearFilters, .clear-link')) {
  link.addEventListener('click', (e) => { e.preventDefault(); setQuery(parseQuery('')); });
}
$('filtersToggle').addEventListener('click', () => {
  const collapsed = $('filters').classList.toggle('collapsed');
  $('filtersToggle').setAttribute('aria-expanded', String(!collapsed));
  try { localStorage.setItem('tatl.filters.collapsed', collapsed ? '1' : '0'); } catch { /* private mode: not kept */ }
});
try { if (localStorage.getItem('tatl.filters.collapsed') === '1') $('filtersToggle').click(); } catch { /* not kept */ }
// Below 900 px the panel is a drawer. CSS hides the button and the drawer controls on wide screens.
function openDrawer() { $('filters').classList.add('open'); $('filtersClose').focus(); }
function closeDrawer() {
  if (!$('filters').classList.contains('open')) return;
  $('filters').classList.remove('open');
  $('filterButton').focus();
}
$('filterButton').addEventListener('click', openDrawer);
$('filtersClose').addEventListener('click', closeDrawer);
$('filtersBackdrop').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
// Draws the list. false when it did not load.
async function loadList() {
  const list = await fetch('/api/recordings').catch(() => null); // a network error is a failed load, like a 5xx
  if (list?.status === 403) { $('denied').hidden = false; return false; }
  if (!list?.ok) { $('loadError').hidden = false; return false; }
  $('loadError').hidden = true;
  records = await list.json();
  render();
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
    render();
  } else {
    await reload();
  }
}

fetch('/.auth/me').then(async (response) => {
  const user = $('user');
  if (response.status === 401) {
    const link = document.createElement('a');
    link.href = '/.auth/login/github?post_login_redirect_uri=/';
    link.textContent = 'Sign in with GitHub';
    user.append(link);
    document.querySelector('details.profile').hidden = true;
  } else if (response.ok) {
    const me = await response.json();
    initProfileMenu({ details: document.querySelector('details.profile'), me });
    $('add').hidden = false;
    reload(); // connectLive reloads on open as well; a reload that runs meanwhile is joined
    connectLive(onLive, { onOpen: reload });
  }
});
