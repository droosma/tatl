import { plural } from '/lib/bulk-panel.js';
import { facets, statusGroup, parseQuery, fromInput, toInputValue, periodLabel } from '/lib/list-filter.js';
import { WIDE } from '/lib/work-pane.js';

export function mountFilters({ $, el, records, selecting, onChange }) {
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
    const { tags, attendees } = facets(records());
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
  // The status chips count all recordings. A status that no recording has does not show, unless it filters the list.
  function renderStatus() {
    const groups = records().map(statusGroup);
    for (const box of document.querySelectorAll('#filters input[name=status]')) {
      const n = groups.filter((g) => g === box.value).length;
      box.checked = query.status.includes(box.value);
      box.parentElement.querySelector('.n').textContent = String(n);
      box.parentElement.hidden = n === 0 && !box.checked && box !== document.activeElement;
    }
  }
  function setQuery(next) {
    query = next;
    onChange();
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
    if (!keepFocus) $(selecting() ? 'bulkDone' : 'filterButton').focus(); // while you select the filter button is gone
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

  function render(count) {
    renderFacets();
    $('sort').value = query.sort;
    renderPeriod();
    const active = activeCount(query);
    $('filterButton').querySelector('.badge')?.remove();
    if (active) { const badge = el('span', 'badge', String(active)); badge.setAttribute('aria-label', `${active} on`); $('filterButton').append(badge); }
    for (const b of $('pills').children) b.setAttribute('aria-pressed', String(b.dataset.pill === pillOf(query)));
    if ($('q').value.trim() !== query.text) $('q').value = query.text; // a reload or a clear sets the box; typing keeps its spaces
    syncSearch();
    renderStatus();
    $('clearFilters').hidden = active === 0;
    $('filtersDone').textContent = count ? `Show ${plural(count)}` : 'Nothing matches';
  }
  const plain = () => pillOf(query) === 'open' && !query.text && activeCount(query) === 0;
  return { query: () => query, setQuery, render, plain, closeDrawer };
}
