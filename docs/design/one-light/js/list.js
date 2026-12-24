// The list column: what needs you, the filters, the rows. The frame keeps one and moves it between screens. Owner: area "list".
import { h, fill, perch, icon, iconButton, button, tabs, chip, marker, voice } from './kit.js';
import { info } from './data.js';
import { shown, parts, statusOf, periodText, NONE, SORTS, STATUS } from './listing.js';
import { openFilters } from './filterpanel.js';
import { createBulk } from './bulkbar.js';
import { watchDrops } from './drop.js';
import { nothingYet } from './empty.js';
import { ctx } from './app.js'; // used in handlers only: app.js makes the list, so this is not there yet while this file loads

export function createList({ store, go, open, next, app, her, toast, isNarrow, current, seat, hold, toPane }) {
  const head = h('h1.vh', 'Recordings'); // on a phone the list is the page, and the pane with its h1 is not there
  const strip = h('div.strip-slot'), body = h('div.list-scroll', { 'data-scroll': '' }), foot = h('div.list-foot');
  const pick = tabs({ label: 'Which recordings', value: 'open', cls: 'compact', items: [{ id: 'open', label: 'Open' }, { id: 'needs', label: 'Needs you' }, { id: 'processed', label: 'Processed' }, { id: 'all', label: 'All' }], onChange: (id) => { store.filter.tab = id; store.filter.states = []; body.scrollTop = 0; store.emit(); } });
  const more = iconButton({ icon: 'filter', label: 'More filters', cls: 'more', 'aria-haspopup': 'dialog', onClick: () => openFilters(ctx, more) }), bar = h('div.filter-row', pick, more);
  const selCount = h('strong', { role: 'status' }), selAll = button({ label: 'Select all', kind: 'text', onClick: () => { for (const r of shown(store)) store.selected.add(r.id); store.emit(); } });
  const selBar = h('div.filter-row.select-row', { hidden: true }, iconButton({ icon: 'close', label: 'Stop selecting', onClick: () => clear() }), selCount, selAll);
  const el = h('aside.list-col', { 'aria-label': 'Recordings' }, head, strip, bar, selBar, body, foot), still = () => ctx.still();
  const visible = () => el.isConnected && el.getClientRects().length > 0, rowOf = (id) => body.querySelector(`[data-id="${CSS.escape(id)}"]`);
  const bulk = createBulk({ store, shown: () => shown(store), clear: () => clear(), rowOf });
  watchDrops(app);

  /* ---------- the strip: one element that stays, so that she can sit on it while its words change ---------- */
  const stripPerch = perch(40), standIn = h('span.stand-in', { 'aria-hidden': 'true' }, marker({ mood: 'ask', shape: 'question' }, 32)), needText = h('strong.need'), calm = h('p.voice.calm-line'), start = button({ label: 'Start', kind: 'mood', onClick: () => begin() });
  const stripBox = h('div.strip', standIn, stripPerch, needText, calm, start); start.addEventListener('pointerenter', () => her.lookAt(start)); start.addEventListener('pointerleave', () => her.lookAt(null));
  let needed = null, owed = false;
  /** Start opens the newest one that needs you. When it is open already, you go to its first answer. */
  function begin() {
    const n = store.needs()[0]; if (!n) return; if (isNarrow() || current() !== n.id) return open(n);
    const first = app.querySelector('.pane .view [data-focus], .pane .view :is(button, input, textarea):not(.tab, .icon-btn, .play, .text, :disabled)'); first?.focus({ focusVisible: true }); her.act('hand');
  }
  /** Her line when nothing needs you: what is true now, in two short parts. The second can be a link. */
  function calmLine() {
    const all = store.recordings, at = all.map(statusOf), stuck = all.filter((r) => statusOf(r) === 'failed');
    if (stuck.length) return ['Nothing to ask.', h('button.w-link', { onclick: () => stuck.length === 1 ? open(stuck[0]) : (Object.assign(store.filter, { tab: 'all', states: ['failed'] }), store.emit()) }, stuck.length === 1 ? 'One recording is stuck.' : `${stuck.length} recordings are stuck.`)];
    if (at.includes('working')) return ['Nothing to ask.', all.some((r) => info(r).mood === 'think') ? 'I am still writing.' : 'I am still listening.'];
    if (at.every((s) => s === 'processed')) return isNarrow() ? ['All told.', 'Nothing left to read.'] : ['Nothing to ask.']; // on a desktop the pane says it
    return at.includes('done') ? ['Nothing to ask.', 'The rest is only to read.'] : ['Nothing to ask.'];
  }
  function paintStrip() {
    const n = store.needs().length, was = needed; needed = n; if (!store.recordings.length) return fill(strip); if (!stripBox.isConnected || stripBox.parentNode !== strip) fill(strip, stripBox);
    stripBox.classList.toggle('calm', !n); stripBox.dataset.mood = n ? 'ask' : 'rest';
    const text = n === 1 ? '1 needs you' : `${n} need you`; if (needText.textContent !== text) { fill(needText, h('b', { class: was && n ? 'roll' : '' }, String(n)), n === 1 ? ' needs you' : ' need you'); }
    needText.hidden = start.hidden = !n; calm.hidden = Boolean(n); if (!n) fill(calm, calmLine().flatMap((x) => [h('span', x), ' ']));
    if (was && !n) { owed = true; if (!isNarrow() && visible() && !still()) hold(stripPerch, 'done', { wait: 240, ms: 3000 }); } if (n) owed = false; if (owed) setTimeout(exhale, 260); // after the screen that opens next has said where she belongs
  }
  /** The last one that needed you is answered: the light lets go of the strip and runs down through the rows, and she makes her round. */
  function exhale() {
    if (!owed || !visible() || needed) return; owed = false; body.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' });
    ctx.announce(calm.textContent); const here = location.hash; const home = () => { el.classList.remove('exhale'); const m = her.state()?.mood; if (location.hash === here && !needed && (m === 'done' || m === 'rest')) api.home ? api.home() : isNarrow() ? seat(stripPerch, 'rest') : seat(null); };
    el.classList.remove('exhale'); void el.offsetWidth; el.classList.add('exhale'); if (isNarrow() || still()) seat(stripPerch, 'done'); setTimeout(home, 4800); // on a desktop hold() has sent her: what happens in the pane waits for her
  }

  /* ---------- a row: made once, painted when something changes ---------- */
  const rows = new Map(); // id: { el, paint }
  let anchor = null, selecting = false;
  function choose(id, range) {
    const ids = shown(store).map((r) => r.id); let a = ids.indexOf(anchor), b = ids.indexOf(id);
    if (range && a >= 0 && b >= 0) { if (a > b) [a, b] = [b, a]; for (const k of ids.slice(a, b + 1)) store.selected.add(k); } else { store.selected.has(id) ? store.selected.delete(id) : store.selected.add(id); anchor = id; }
    store.emit();
  }
  function clear() { store.selected.clear(); anchor = null; store.emit(); }
  function process(r) { const was = r.processedAt, undo = store.update(r.id, { processedAt: was ? null : new Date().toISOString() }); toast(was ? `${r.title} is back in your list.` : `${r.title} is processed.`, { undo }); }
  function remove(r) { const on = current() === r.id, undo = store.remove(r.id); toast(`${r.title} is deleted.`, { undo }); if (on) next(r.id); }
  function row(id) {
    const r = store.get(id), mark = h('button.row-mark', { 'aria-label': `Select ${r.title}`, onclick: (e) => choose(id, e.shiftKey) }), acts = h('div.row-acts');
    const link = h('a.row-link', { draggable: 'false', onclick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); if (el._held) return; if (isNarrow() && store.selected.size) return choose(id); if (current() === id && !isNarrow() && ['home', info(store.get(id)).screen].includes(app.dataset.screen)) return toPane(); open(store.get(id)); } });
    const inner = h('div.row-in', mark, link, acts), el = h('div.row-item', { 'data-id': id }, inner); let sig = '';
    function paint(time, i) {
      const r = store.get(id), s = info(r), on = current() === id && !isNarrow(), chosen = store.selected.has(id), said = s.line && !r.processedAt, line = r.processedAt ? 'Processed' : s.line ?? r.people.join(', '), now = JSON.stringify([r.title, r.state, r.tags, line, r.parts, time, r.processedAt]);
      el.classList.toggle('on', on); el.classList.toggle('chosen', chosen); el.classList.toggle('past', Boolean(r.processedAt)); el.style.setProperty('--i', i); mark.setAttribute('aria-pressed', String(chosen)); link.href = `#/${s.screen}?id=${id}`; on ? link.setAttribute('aria-current', 'true') : link.removeAttribute('aria-current');
      if (sig === now) return; sig = now; el.dataset.mood = s.mood; mark.setAttribute('aria-label', `Select ${r.title}`);
      fill(mark, marker(r), h('span.box', { 'aria-hidden': 'true' }, icon('check', 16)));
      fill(link, h('span.row-title', r.title), h('span.row-line', h('span.time', time), r.parts ? h('span.state', `${r.parts} parts`) : null, h('span.state', { class: said ? 'tells' : '' }, line), r.tags[0] ? h('span.tag', r.tags.length > 1 ? `${r.tags[0]} +${r.tags.length - 1}` : r.tags[0]) : null));
      fill(acts, r.state === 'Done' ? iconButton({ icon: r.processedAt ? 'undo' : 'check', label: r.processedAt ? 'Back to open' : 'Mark processed', onClick: () => process(store.get(id)) }) : null, iconButton({ icon: 'trash', label: 'Delete', cls: 'bin', onClick: () => ask(el, id) }));
    }
    el.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && her.lookAt(el)); el.addEventListener('pointerleave', () => her.lookAt(null)); touch(el, inner, id); return { el, paint };
  }
  /** Delete asks in the row itself, focus on Keep. */
  function ask(el, id) {
    const r = store.get(id), inner = el.querySelector('.row-in'), back = () => { box.remove(); inner.hidden = false; el.classList.remove('asking'); el.querySelector('.row-link').focus({ preventScroll: true }); };
    const keep = button({ label: 'Keep', onClick: back }), box = h('div.row-ask', { role: 'group', 'aria-label': `Delete ${r.title}?`, onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back(); } } }, h('span.main', h('span.row-title', r.title), h('span.row-line', 'Delete it?')), keep, button({ label: 'Delete', kind: 'danger', onClick: () => { rows.delete(id); remove(r); } }));
    inner.hidden = true; el.classList.add('asking'); el.append(box); keep.focus();
  }

  /* ---------- a finger: hold to select, to the left Delete, to the right Processed ---------- */
  let slid = null; const shut = () => { slid?.(); slid = null; };
  function touch(el, inner, id) {
    let at = null, dx = 0, hold = 0, under = null, axis = ''; const REVEAL = 92;
    const to = (x, soft) => { dx = x; inner.style.transition = soft && !still() ? 'transform 220ms var(--ease)' : 'none'; inner.style.transform = x ? `translateX(${x}px)` : ''; el.classList.toggle('slid', x !== 0); };
    const close = () => { to(0, true); setTimeout(() => { if (!dx) { under?.remove(); under = null; } }, 240); };
    const drop = () => { clearTimeout(hold); at = null; };
    function ground() { if (under) return; const r = store.get(id); under = h('div.row-under', r.state === 'Done' ? h('span.go', { 'data-mood': 'done' }, icon(r.processedAt ? 'undo' : 'check', 24), r.processedAt ? 'Back to open' : 'Processed') : h('span'), h('button.bin', { 'data-mood': 'trouble', 'aria-label': `Delete ${r.title}`, onclick: () => { slid = null; remove(store.get(id)); } }, icon('trash'), 'Delete')); el.prepend(under); }
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' || e.target.closest('.row-under, .row-acts, .row-ask')) return; el._held = false; if (slid) { const mine = dx; shut(); el._held = true; if (mine) return; }
      at = { x: e.clientX, y: e.clientY, id: e.pointerId }; axis = ''; hold = setTimeout(() => { at = null; el._held = true; navigator.vibrate?.(12); choose(id); }, 480);
    });
    el.addEventListener('pointermove', (e) => {
      if (!at || e.pointerId !== at.id) return; const x = e.clientX - at.x, y = e.clientY - at.y; if (!axis) { if (Math.hypot(x, y) < 9) return; clearTimeout(hold); if (Math.abs(x) < Math.abs(y) * 1.2 || store.selected.size) return drop(); axis = 'x'; el._held = true; el.setPointerCapture(e.pointerId); ground(); }
      const can = store.get(id).state === 'Done'; to(x > 0 ? (can ? Math.min(x, 122 + (x - 122) * 0.25) : x * 0.12) : x > -REVEAL ? x : -REVEAL + (x + REVEAL) * 0.25, false); el.classList.toggle('armed', can && x > 96);
    });
    el.addEventListener('pointerup', () => { if (!at) return; drop(); if (axis !== 'x') return; if (el.classList.contains('armed')) { el.classList.remove('armed'); process(store.get(id)); return close(); } if (dx < -44) { to(-REVEAL, true); slid = close; } else close(); });
    el.addEventListener('pointercancel', () => { if (at && axis === 'x') close(); drop(); }); el.addEventListener('contextmenu', (e) => { if (e.pointerType !== 'mouse') e.preventDefault(); });
  }
  body.addEventListener('scroll', () => { shut(); stick(); }, { passive: true });
  /** The head of the part you are in stays at the top. It gets a ground only while rows run under it. */
  function stick() { const top = body.getBoundingClientRect().top; for (const d of body.querySelectorAll('.day')) d.classList.toggle('stuck', body.scrollTop > 2 && d.getBoundingClientRect().top <= top + 1 && d.parentElement.getBoundingClientRect().bottom > top + 40); }

  /* ---------- what is on, above the rows: press to take it off ---------- */
  function active() {
    const f = store.filter, off = (key, v) => () => { Array.isArray(f[key]) ? f[key].splice(f[key].indexOf(v), 1) : f[key] = NONE()[key]; if (key === 'states' && !f.states.length) f.tab = 'open'; store.emit(); }, one = (label, key, v) => chip({ label, onRemove: off(key, v) });
    const all = [f.period !== 'all' && one(periodText(f.period).name, 'period'), ...f.people.map((v) => one(v, 'people', v)), ...f.tags.map((v) => one(v, 'tags', v)), ...f.states.map((v) => one(STATUS.find((s) => s[0] === v)[1], 'states', v)), f.sort !== 'recorded' && one(SORTS.find((s) => s[0] === f.sort)[1], 'sort')].filter(Boolean);
    return all.length ? h('div.on-now', { role: 'group', 'aria-label': 'Filters that are on' }, all) : null;
  }
  const showAll = () => { Object.assign(store.filter, NONE(), { tab: 'open' }); store.emit(); };
  function nothing() {
    const f = store.filter, plain = !f.text.trim() && !store.filterCount();
    if (plain && f.tab === 'open') return h('div.none', button({ label: 'Look at what is processed', kind: 'text', onClick: () => { f.tab = 'processed'; store.emit(); } }));
    if (plain) return h('div.none', voice(f.tab === 'needs' ? 'Nothing. I manage.' : 'Nothing here yet.'), button({ label: 'Show what is open', kind: 'text', onClick: showAll }));
    return h('div.none', h('p', f.text.trim() ? `Nothing with “${f.text.trim()}”.` : 'No recordings match these filters.'), button({ label: 'Clear filters', kind: 'text', onClick: showAll }));
  }

  /* ---------- the keyboard: the rows are one stop. Tab goes through the controls of one row, the arrows go to another ---------- */
  let stop = null;
  function rove(id) {
    const all = [...body.querySelectorAll('.row-item[data-id]')]; if (!all.length) return; if (id) stop = id; const at = [stop, current()].map((x) => all.find((e) => e.dataset.id === x)).find(Boolean) ?? all[0];
    for (const e of all) for (const b of e.querySelectorAll('.row-mark, .row-link, .row-acts button')) b.tabIndex = e === at ? 0 : -1;
  }
  body.addEventListener('focusin', (e) => { const id = e.target.closest('.row-item')?.dataset.id; if (id && id !== stop) rove(id); });
  /** The row that is open stays in sight, clear of the head above it and the fade under it. */
  let shownRow = null, tall = 0;
  function reveal(force) {
    const id = isNarrow() ? null : current(), e = id && rowOf(id); if (!e || !visible()) { shownRow = null; return; } if (id === shownRow && !force) return; const first = shownRow === null; shownRow = id; stop = id; rove();
    const a = e.getBoundingClientRect(), b = body.getBoundingClientRect(), d = a.top < b.top + 42 ? a.top - b.top - 42 : a.bottom > b.bottom - 36 ? a.bottom - b.bottom + 36 : 0; if (d) body.scrollTo({ top: body.scrollTop + d, behavior: first || force || still() ? 'auto' : 'smooth' });
  }
  new ResizeObserver(() => { if (body.clientHeight !== tall) { tall = body.clientHeight; if (tall) reveal(true); } }).observe(body);

  /* ---------- drawing ---------- */
  let last = '', drawn = false;
  const tops = () => { const o = body.getBoundingClientRect().top - body.scrollTop; return new Map([...body.querySelectorAll('.row-item:not(.ghost), .day')].map((e) => [e.dataset.id ?? e.firstChild.textContent, [e, e.getBoundingClientRect().top - o]])); };
  /** Rows that stay glide to their new place, and a row that left lets go. Only after an action, never after a filter. */
  function glide(before) {
    const y = body.scrollTop, end = y + body.clientHeight, t = { duration: 240, easing: 'cubic-bezier(.2,.75,.25,1)' }, now = tops();
    for (const [k, [e, top]] of now) { const was = before.get(k)?.[1]; if (was === undefined) { if (e.dataset.id) e.animate([{ opacity: 0.25 }, { opacity: 1 }], t); } else if (was !== top && Math.min(was, top) < end && Math.max(was, top) > y - 80) e.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], t); }
    for (const [k, [e, top]] of before) if (!now.has(k) && e.dataset.id && top < end && top > y - 80) { const g = e.cloneNode(true); g.removeAttribute('data-id'); g.inert = true; g.classList.add('ghost'); g.style.top = `${top}px`; body.append(g); g.animate([{ opacity: 0.9 }, { opacity: 0, transform: 'translateX(28px)' }], t).finished.catch(() => {}).then(() => g.remove()); }
  }
  function update() {
    const list = shown(store), ids = new Set(list.map((r) => r.id)), f = store.filter, a = document.activeElement, focus = body.contains(a) ? a.closest('.row-item')?.dataset.id : null, cls = a?.closest?.('.row-mark, .row-acts, .row-link')?.className ?? '', at = [...rows.keys()].filter((id) => rows.get(id).el.isConnected);
    for (const id of [...store.selected]) if (!ids.has(id)) store.selected.delete(id); // what you do not see is not selected
    const key = JSON.stringify([f, store.scene]), same = drawn && key === last && visible() && !still(), before = same ? tops() : null, n = store.selected.size, none = !store.recordings.length; last = key; drawn = true;
    app.toggleAttribute('data-selecting', n > 0); app.toggleAttribute('data-none', none); selecting = n > 0; selBar.hidden = !selecting; bar.hidden = none || selecting; selCount.textContent = `${n} selected`; selAll.querySelector('span').textContent = `Select all ${list.length}`; selAll.hidden = n === list.length;
    head.hidden = !isNarrow(); paintStrip(); f.states.length ? pick.set('') : pick.set(f.tab); if (f.states.length) pick.firstChild.tabIndex = 0; const c = store.filterCount(); more.querySelector('.badge')?.remove(); if (c) more.append(h('span.badge', String(c))); more.setAttribute('aria-label', c ? `More filters, ${c} on` : 'More filters');
    const input = app.querySelector('.search input'); if (input && !f.text && input.value) input.value = '';
    for (const id of [...rows.keys()]) if (!store.get(id)) rows.delete(id);
    let i = 0; const y = body.scrollTop, sections = parts(store).map((g) => h('section.group', g.label && h('h2.day', h('span', g.label), h('span.meta', g.span), h('span.meta.n', String(g.rows.length))), g.rows.map(([r, time]) => { if (!rows.has(r.id)) rows.set(r.id, row(r.id)); const x = rows.get(r.id); x.paint(time, i++); return x.el; })));
    fill(body, none ? (isNarrow() ? nothingYet(ctx, 'phone').el : null) : [active(), sections, !list.length && nothing()]); body.scrollTop = y; stick();
    fill(foot, none ? (isNarrow() ? button({ label: 'Add recordings', icon: 'plus', kind: 'primary', large: true, wide: true, onClick: () => go('add') }) : null) : selecting ? bulk.bar() : isNarrow() ? button({ label: 'Add', icon: 'plus', kind: 'primary', large: true, cls: 'fab', onClick: () => go('add') }) : null);
    foot.classList.toggle('acts-on', selecting); if (before) glide(before);
    rove(); reveal();
    if (focus) { const e = rowOf(focus) ?? rowOf([...at.slice(at.indexOf(focus)), ...at.slice(0, at.indexOf(focus)).reverse()].find((id) => ids.has(id)) ?? ''); if (e && !e.contains(document.activeElement)) (cls.includes('row-mark') ? e.querySelector('.row-mark') : cls.includes('row-acts') ? e.querySelector('.row-acts button') : e.querySelector('.row-link'))?.focus({ preventScroll: true }); } // a row that left gives the focus to the next one
  }

  body.addEventListener('keydown', (e) => { const d = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (!d) return; const all = [...body.querySelectorAll('.row-link')], n = all[all.indexOf(document.activeElement.closest('.row-item')?.querySelector('.row-link')) + d]; if (n) { e.preventDefault(); n.focus(); } });
  /** Escape: first the selection, then the pane. It stays empty until you choose. Not where typed text would be lost. */
  document.addEventListener('keydown', (e) => { // not on .app: the focus can be on the page itself
    if (e.key !== 'Escape' || e.defaultPrevented || app.hasAttribute('data-layer') || e.target.closest?.('input, textarea, select')) return; if (store.selected.size) return clear();
    const id = current(); if (!id || isNarrow() || app.dataset.layout !== 'split' || ['edit', 'details', 'add'].includes(app.dataset.screen)) return; go('home', { open: 'none' }); setTimeout(() => rowOf(id)?.querySelector('.row-link').focus({ preventScroll: true }), 60);
  });
  store.on(update);
  const api = { /** Set by home: where she goes after her round. */ home: null, el, update, body, strip, rowOf, /** The place for her in the strip, or null. */ stripPerch: () => stripPerch.getClientRects().length ? stripPerch : null, needs: () => needed }; return api;
}
