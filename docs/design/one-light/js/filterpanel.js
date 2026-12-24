// The filters. Beside the list on a desktop, so that the list changes while you choose; a sheet on a phone. Owner: area "list".
import { h, fill, button, iconButton, chip, tabs, select } from './kit.js';
import { shown, facet, periods, periodOf, periodText, plural, NONE, STATUS, SORTS, KINDS, statusOf } from './listing.js';

const FEW = 8;
export function openFilters(ctx, anchor) {
  const { store } = ctx, f = store.filter, phone = ctx.narrow(), open = new Set(), body = h('div.sheet-body.filter-body', { 'data-scroll': '' });
  const change = (fn) => () => { fn(); store.emit(); };
  const flip = (key, v) => change(() => { const l = f[key], i = l.indexOf(v); i < 0 ? l.push(v) : l.splice(i, 1); if (key === 'states') f.tab = l.length ? 'all' : 'open'; });
  const done = button({ label: '', kind: phone ? 'primary' : 'tonal', wide: true, onClick: () => close() }), clear = button({ label: 'Clear all', kind: 'text', onClick: change(() => { const { text } = f; Object.assign(f, NONE(), { text, tab: f.states.length ? 'open' : f.tab }); }) });

  function period() {
    const kind = f.period.split(':')[0], all = kind === 'all' ? [] : periods(store, kind), i = all.indexOf(f.period), t = i >= 0 && periodText(f.period), to = (k) => change(() => { f.period = all[k]; });
    const first = (k) => periodOf(k, store.recordings.reduce((a, b) => a.recordedAt > b.recordedAt ? a : b));
    return h('section', h('h3', 'Period'), tabs({ label: 'Period', kind: 'segment', cls: 'fill', value: kind, items: KINDS.map(([id, label]) => ({ id, label })), onChange: (k) => change(() => { f.period = k === 'all' ? 'all' : first(k); })() }),
      t && h('div.period', iconButton({ icon: 'back', label: 'Earlier', onClick: to(i + 1), disabled: i === all.length - 1, 'data-k': 'earlier' }), h('p', { 'aria-live': 'polite' }, h('strong', t.name), t.span && t.span !== t.name && h('span.meta', t.span)), iconButton({ icon: 'next', label: 'Later', onClick: to(i - 1), disabled: i === 0, 'data-k': 'later' })));
  }
  function chips(title, key) {
    const all = facet(store, key), some = open.has(key) ? all : all.filter(([v], i) => i < FEW || f[key].includes(v));
    return h('section', h('h3', title), h('div.row', { role: 'group', 'aria-label': title }, some.map(([v, n]) => chip({ label: v, count: n, small: true, selected: f[key].includes(v), onClick: flip(key, v) })), some.length < all.length && button({ label: 'Show all', kind: 'text', onClick: () => { open.add(key); paint(); } })));
  }
  function paint() {
    const a = document.activeElement, k = body.contains(a) ? a.dataset.k ?? a.dataset.id ?? a.querySelector('span')?.textContent : null, y = body.scrollTop, n = shown(store).length, count = (s) => store.recordings.filter((r) => statusOf(r) === s).length;
    fill(body, period(), chips('People', 'people'), chips('Tags', 'tags'), h('section', h('h3', 'Status'), h('div.row', { role: 'group', 'aria-label': 'Status' }, STATUS.map(([v, label]) => [v, label, count(v)]).filter(([v, , c]) => c || f.states.includes(v)).map(([v, label, c]) => chip({ label, count: c, small: true, selected: f.states.includes(v), onClick: flip('states', v) })))),
      h('section', select({ label: 'Sort', value: f.sort, options: SORTS, onChange: (v) => change(() => { f.sort = v; })() })));
    body.scrollTop = y; done.querySelector('span').textContent = n ? `Show ${plural(n)}` : 'Nothing matches'; clear.style.visibility = store.filterCount() ? '' : 'hidden';
    if (k) { const all = [...body.querySelectorAll('button')], e = all.find((b) => !b.disabled && (b.dataset.k ?? b.dataset.id ?? b.querySelector('span')?.textContent) === k) ?? (k === 'earlier' || k === 'later' ? all.find((b) => b.dataset.k && !b.disabled) : null); e?.focus({ preventScroll: true }); }
  }
  paint(); const off = store.on(paint);
  const el = h('section.sheet.filter-sheet', { role: 'dialog', 'aria-label': 'Filters' }, h('div.sheet-head', h('h2', 'Filters'), h('div.row', clear, iconButton({ icon: 'close', label: 'Close', onClick: () => close() }))), body, h('div.sheet-foot', done));
  const close = ctx.layer(el, phone ? { modal: true, place: 'sheet-place', onClose: off } : { place: 'beside-list', onClose: () => { off(); anchor?.setAttribute('aria-expanded', 'false'); } }); anchor?.setAttribute('aria-expanded', 'true'); return close;
}
