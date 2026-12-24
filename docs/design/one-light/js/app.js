// The frame of the product: router, header, list column, pane, layers, toasts and the one fairy. Screens get `ctx` and never build a frame.
import { h, fill, icon, iconButton, button, avatar, stopSound } from './kit.js';
import { createStore, info } from './data.js';
import { createBackdrop } from './backdrop.js';
import { createList } from './list.js';
import { openProfile } from './profile.js';
import { SCREENS, screen, load } from './screens/index.js';
import { createDemo } from './demo.js';

const DEMO = ['theme', 'frame', 'still', 'bare'];
const app = document.querySelector('.app'), store = createStore(), backdrop = createBackdrop(app), calm = matchMedia('(prefers-reduced-motion: reduce)');
let demo = {}, now = { name: null, params: {}, mod: null, group: null, layout: null }, leave = [], subs = [], moved = false, serial = 0, size = '', forced = null;

/* ================= the frame ================= */
const top = h('header.top'), cols = h('div.cols'), layer = h('div.layer'), toasts = h('div.toasts', { role: 'status', 'aria-live': 'polite' }), said = h('div.vh', { 'aria-live': 'polite' });
const skip = h('button.btn.primary.skip', { onclick: () => toPane() }, h('span', 'Skip to the recording'));
app.append(skip, h('div.shell', top, cols), layer, toasts, said);
const pane = h('main.pane', { id: 'main' }), scroller = h('div.pane-scroll', { 'data-scroll': '' }), barSlot = h('div.bar-slot'); pane.append(scroller, barSlot);
new ResizeObserver(() => app.style.setProperty('--bar', `${barSlot.offsetHeight}px`)).observe(barSlot); // toasts stand above it
/** The keyboard goes to the page beside the list. */
function toPane() { const h1 = scroller.querySelector('h1'); if (h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); } }
const widthName = () => app.clientWidth >= 1024 ? 'desk' : app.clientWidth >= 700 ? 'tablet' : 'phone';

/* ================= the address: #/<screen>?id=...&theme=dark&frame=phone ================= */
const parse = () => { const [path, q] = location.hash.replace(/^#\/?/, '').split('?'), p = Object.fromEntries(new URLSearchParams(q)); return { name: path || 'home', p }; };
const href = (name, params = {}) => { const q = new URLSearchParams({ ...params, ...demo }).toString(); return `#/${name}${q ? `?${q}` : ''}`; };
/** go('read', { id: 'done' }). `fresh` puts the recording back to how it was (demo bar only). */
function go(name, params = {}, { fresh, replace } = {}) {
  moved = true; if (fresh) { const s = screen(name); if (s?.rec) store.reset(params.id ?? s.rec); }
  const to = href(name, params); if (location.hash === to) return route(); if (replace) { history.replaceState(null, '', to); return route(); } location.hash = to;
}
const open = (r) => go(info(typeof r === 'string' ? store.get(r) : r).screen, { id: r.id ?? r });
const next = (except) => { const r = store.next(except); return r ? open(r) : go('home'); };
const setDemo = (patch) => { demo = { ...demo, ...patch }; for (const k in demo) if (demo[k] === null || demo[k] === '') delete demo[k]; moved = false; history.replaceState(null, '', href(now.name, now.params)); route(); };

/* ================= the fairy: one, kept between screens ================= */
let fairy = null, made = '', seatNow = null, seatLater = 0, dark = false, held = null, heldEnd = 0;
let create = null;
async function maker() { // without js/fairy.js the product works, without her
  try { create ??= (await import('./fairy.js')).createFairy; } catch (e) { if (e instanceof SyntaxError) console.error(e); }
  return create;
}
async function light(px, mood) {
  const still = Boolean(demo.still) || calm.matches, theme = dark ? 'dark' : 'light', create = await maker(); if (!create) return null;
  const key = fairy?.setTheme ? 'live' : [theme, still].join();
  if (fairy && made === key && (fairy.px === px || fairy.setSize)) { if (fairy.now.theme !== theme) fairy.setTheme(theme); if (fairy.now.still !== still) fairy.setStill(still); fairy.now = { theme, still }; if (fairy.px !== px) fairy.setSize(px); fairy.px = px; return fairy; }
  const old = fairy?.state?.(), from = old ?? firstPlace(px); fairy?.destroy();
  // A fairy starts in the middle of her stage. This lets a new one start where the last one was, or near her first seat.
  if (from) for (const [k, v] of [['clientWidth', from.x * 2], ['clientHeight', from.y * 2.4]]) Object.defineProperty(app, k, { value: v, configurable: true });
  try { fairy = create(app, { size: px, mood: old?.mood ?? mood, theme, still }); } finally { delete app.clientWidth; delete app.clientHeight; }
  fairy.px = px; fairy.now = { theme, still }; made = fairy.setTheme ? 'live' : [theme, still].join(); for (const c of app.children) if (c.tagName === 'CANVAS' && !c.classList.contains('backdrop')) c.classList.add('fairy'); return fairy;
}
const firstPlace = (px) => { const el = seatNow?.el; if (!el?.isConnected) return null; const a = app.getBoundingClientRect(), b = el.getBoundingClientRect(); return { x: Math.min(b.left - a.left + b.width * 0.7 + 60, app.clientWidth - px), y: Math.max(px, b.top - a.top - px * 1.6) }; };
const edgeOf = (el) => el?.classList?.contains('perch') ? el.querySelector('.edge') : el;
/** Says where she belongs now. element: a perch() (best), a card, a row or a button; null is home. The last call in one turn wins.
 *  mood: rest listen think ask done trouble sleep. act: greet nod shake celebrate startle, done when she is there. size: 40, 28 or 88. */
function seat(element, mood = 'rest', { act, size: px = 40 } = {}) {
  if (held) { held.want = [element, mood, { act, size: px }]; return; } // she has a moment of her own; after it she goes where the last call says
  for (const p of app.querySelectorAll('.perch.taken')) if (p !== element) p.classList.remove('taken'); if (element?.classList?.contains('perch')) element.classList.add('taken'); // in the bar of a phone her place opens only when she comes
  const el = edgeOf(element) ?? homeSeat(); if (!element) px = 30; if (!el) return;
  seatNow = { el, mood, act, px }; clearTimeout(seatLater); seatLater = setTimeout(sit, 30);
}
async function sit() {
  const want = seatNow; if (!want) return; if (!want.el.isConnected) { if (want.el.closest?.('.view') === null) return; seatNow = null; return seat(null); }
  const f = await light(want.px, want.mood); if (!f || want !== seatNow) return;
  f.setMood(want.mood); f.moveTo(want.el); away(); if (want.act) setTimeout(() => want === seatNow && f.act(want.act), f.setTheme ? 0 : 750); // the light waits by herself until she has landed
}
/** A moment that nothing may take from her: she goes to `element` after `wait` ms and stays there for `ms`. What asks for her meanwhile, waits. */
function hold(element, mood, { wait = 0, ms = 2600 } = {}) {
  clearTimeout(heldEnd); clearTimeout(seatLater); held = { want: held?.want ?? null, then: held?.then ?? [] }; const me = held;
  setTimeout(() => { if (held !== me || !element.isConnected) return; held = null; seat(element, mood); held = me; }, wait);
  heldEnd = setTimeout(() => { if (held !== me) return; held = null; if (me.want) seat(...me.want); for (const f of me.then) f(); }, ms);
}
/** Runs f now, or when her moment is over. */
const free = (f) => { if (!held) return f(); const me = held; me.then.push(f); leave.push(() => { me.then = me.then.filter((x) => x !== f); }); };
/** Home: the wordmark. On the pages of a phone she sits at the end of the title, and in the header only when the title fills its line. */
const homeSeat = () => { const all = [...app.querySelectorAll('.pane .view [data-home]'), ...top.querySelectorAll('[data-home]')]; return all.find((e) => e.getClientRects().length && (e.closest('.top') || fits(e))) ?? null; };
/** Is there room for her behind the last word of a title: before the edge and before the buttons in the same row? */
function fits(e) { const b = e.getBoundingClientRect(), row = e.closest('h1')?.parentElement, next = row && [...row.children].find((x) => !x.contains(e) && x.getClientRects().length && x.getBoundingClientRect().left > b.left - 20 && x.getBoundingClientRect().bottom > b.top - 30 && x.getBoundingClientRect().top < b.bottom); return b.right < Math.min(app.getBoundingClientRect().right - 8, next ? next.getBoundingClientRect().left - 4 : 9e9); }
const act = (name) => fairy?.act(name);
/** Hides her while her seat is scrolled out of sight. */
function away() {
  const el = seatNow?.el, s = el?.closest('[data-scroll]'); let out = !el?.isConnected; if (el && s) { const a = el.getBoundingClientRect(), b = s.getBoundingClientRect(); out = (s.scrollTop > 0 && a.top < b.top + 0.7 * (seatNow.px ?? 40)) || a.top < b.top || a.top > b.bottom - 2; } // before her wings stand over the header
  app.toggleAttribute('data-away', out);
}
app.addEventListener('scroll', away, { capture: true, passive: true });
/** What a screen may ask of her directly. Safe before she is there. */
const her = { act, setMood: (m) => { if (seatNow) seatNow.mood = m; fairy?.setMood(m); }, lookAt: (t) => fairy?.lookAt?.(t), hear: (v) => fairy?.hear?.(v), state: () => fairy?.state?.() ?? null, moveTo: (t, o) => fairy?.moveTo(t, o) };

/* ================= layers: menus, sheets, panels ================= */
let closeLayer = null;
/** Opens an element over the page. anchor: it hangs under this control. modal: a scrim, focus stays inside. Gives close(). Escape and a click outside close it; focus goes back. */
const canFocus = (box) => [...box.querySelectorAll('button, a[href], input, select, textarea')].filter((x) => !x.disabled && x.tabIndex >= 0 && x.getClientRects().length && getComputedStyle(x).visibility !== 'hidden');
function openLayer(el, { anchor, modal, align = 'end', onClose, place = 'menu' } = {}) {
  if (modal && el.getAttribute('role') === 'dialog') el.setAttribute('aria-modal', 'true');
  closeLayer?.(); const back = document.activeElement, box = h('div.layer-box', { class: `${place} ${modal ? 'modal' : ''}` }, el);
  if (anchor) { const a = anchor.getBoundingClientRect(), o = app.getBoundingClientRect(); box.style.setProperty('top', `${a.bottom - o.top + 6}px`); if (align === 'end') box.style.setProperty('right', `${Math.max(16, o.right - a.right)}px`); else box.style.setProperty('left', `${Math.max(16, a.left - o.left)}px`); anchor.setAttribute('aria-expanded', 'true'); }
  const outside = (e) => { if (!box.contains(e.target) && !anchor?.contains(e.target)) close(); };
  const keys = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Tab' && modal) { const f = canFocus(box); if (!f.length) return; const i = f.indexOf(document.activeElement); if (!box.contains(document.activeElement) || (e.shiftKey ? i <= 0 : i === f.length - 1)) { e.preventDefault(); f.at(e.shiftKey ? -1 : 0).focus(); } } else if (['ArrowDown', 'ArrowUp'].includes(e.key) && place === 'menu' && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) { const f = [...box.querySelectorAll('button, a[href]')]; e.preventDefault(); f[(f.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + f.length) % f.length]?.focus(); } };
  function close() { if (closeLayer !== close) return; closeLayer = null; box.remove(); app.removeAttribute('data-layer'); document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', keys); anchor?.setAttribute('aria-expanded', 'false'); if (back?.isConnected) back.focus({ preventScroll: true }); onClose?.(); }
  closeLayer = close; fill(layer, box); app.setAttribute('data-layer', modal ? 'modal' : 'open'); setTimeout(() => closeLayer === close && document.addEventListener('pointerdown', outside, true)); document.addEventListener('keydown', keys); // on the document: the focus can be on the page itself
  if (moved || !demo.bare || navigator.userActivation?.hasBeenActive) (box.querySelector('[data-focus]') ?? canFocus(box)[0])?.focus({ preventScroll: true }); return close;
}
/** A list of actions under a control: items = [{ label, icon, onClick, danger, checked } | null for a line]. */
const menu = (anchor, items, o) => { const close = openLayer(h('div.menu', { role: 'menu' }, items.map((i) => i ? h('button.menu-item', { role: 'menuitem', class: i.danger ? 'danger' : '', onclick: () => { close(); i.onClick?.(); } }, i.icon && icon(i.icon), h('span', i.label), i.checked && icon('check')) : h('hr'))), { anchor, ...o }); return close; };
/** A sheet: from the bottom on a phone, a dialog in the middle on a desktop. */
const sheet = ({ title, content, foot, ...o }) => { const close = openLayer(h('section.sheet', { role: 'dialog', 'aria-label': title }, h('div.sheet-head', h('h2', title), iconButton({ icon: 'close', label: 'Close', onClick: () => close() })), h('div.sheet-body', { 'data-scroll': '' }, content), foot && h('div.sheet-foot', foot)), { modal: true, place: 'sheet-place', ...o }); return close; };

/* ================= toasts, speech ================= */
let toastNow = null;
/** One line at the bottom. undo: a function; it stays 8 s then, else 4 s. The time stands still while the pointer or the focus is on it. Ctrl or Cmd and Z does the undo. */
function toast(text, { undo, mood } = {}) {
  toastNow?.end(); let timer = 0, back = null; const ms = undo ? 8000 : 4000;
  const end = () => { clearTimeout(timer); if (toastNow === me) toastNow = null; const inside = el.contains(document.activeElement); el.remove(); if (inside) (back?.isConnected ? back : pane.querySelector('h1[tabindex]'))?.focus({ preventScroll: true }); };
  const go = () => { clearTimeout(timer); timer = setTimeout(end, ms); }, stay = () => clearTimeout(timer), leave = () => { if (!el.matches(':hover') && !el.contains(document.activeElement)) go(); };
  const el = h('div.toast', { 'data-mood': mood, onpointerenter: stay, onpointerleave: () => setTimeout(leave), onfocusin: (e) => { if (e.relatedTarget && !el.contains(e.relatedTarget)) back = e.relatedTarget; stay(); }, onfocusout: () => setTimeout(leave) }, h('span', text), undo && button({ label: 'Undo', kind: 'text', 'aria-keyshortcuts': 'Control+Z Meta+Z', title: 'Ctrl+Z', onClick: () => me.undo() }));
  const me = { end, undo: undo && (() => { end(); undo(); }) }; toastNow = me; fill(toasts, el); go(); return end;
}
document.addEventListener('keydown', (e) => { if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || !toastNow?.undo || e.target.closest?.('input:not([type="checkbox"]), textarea, select')) return; e.preventDefault(); toastNow.undo(); announce('Undone'); });
const announce = (text) => { said.textContent = ''; setTimeout(() => { said.textContent = text; }, 60); };

/* ================= header ================= */
const list = createList({ store, go, open, next, app, her, toast, menu, isNarrow: () => size !== 'desk', current: () => now.params.id ?? null, seat, hold, toPane: () => toPane() });
const search = h('div.search', icon('search'), h('input', { type: 'search', placeholder: 'Find a title, a person or a tag', 'aria-label': 'Find a recording', oninput: (e) => { store.filter.text = e.target.value; store.emit(); } }));
const brand = h('a.brand', { href: '#/home', 'aria-label': 'Tatl, all recordings', onclick: (e) => { e.preventDefault(); go('home'); } }, 'Tatl', h('span.edge', { 'data-home': '', 'data-perch': 'slot' }));
const homePerch = h('span.home-perch', { 'aria-hidden': 'true' }, h('span.edge', { 'data-home': '', 'data-perch': 'slot' }));
const profile = h('button.profile', { 'aria-label': 'Your menu', 'aria-haspopup': 'dialog', onclick: () => closeLayer ? closeLayer() : openProfile(ctx, profile) });
const paintProfile = () => { const n = store.requests.length; fill(profile, avatar(store.me.name, 36), n ? h('span.badge', { 'aria-label': `${n} asks for access` }, String(n)) : null); };
const title = h('span.top-title', { 'aria-hidden': 'true' });
function header(layout, mod) {
  const desk = size === 'desk', atList = !desk && mod?.list, gap = h('span.gap'), add = button({ label: 'Add recordings', icon: 'plus', onClick: () => go('add') }); paintProfile();
  if (layout === 'bare') return fill(top);
  if (atList) { const b = iconButton({ icon: 'search', label: 'Search', onClick: () => { top.toggleAttribute('data-search', true); search.querySelector('input').focus(); } }); return fill(top, brand, search, gap, store.recordings.length ? b : null, size === 'tablet' && store.recordings.length ? add : null, profile); }
  if (!desk) return fill(top, iconButton({ icon: 'back', label: mod?.backLabel ?? 'Recordings', onClick: goBack }), title, homePerch, profile);
  fill(top, h('div.top-left', brand, layout === 'page' ? button({ label: 'Recordings', icon: 'back', kind: 'text', onClick: goBack }) : null), layout === 'split' ? search : null, gap, h('div.top-status'), layout === 'split' || mod?.add ? add : null, profile);
}
search.addEventListener('focusout', () => { if (!store.filter.text) top.removeAttribute('data-search'); });
function goBack() { const b = now.mod?.back; b ? go(...[typeof b === 'function' ? b(ctx, now.params) : b].flat()) : go('home'); }

/* ================= showing a screen ================= */
const PLACEHOLDER = (s, error) => ({ title: s?.label ?? 'Not here', layout: 'split', list: s?.depth === 0 && s.area === 'Recordings', render(root) { root.append(h('div.placeholder', h('h1', s?.label ?? 'Not here'), h('p.voice', error ? 'That did not go well.' : 'Not drawn yet.'), error && h('pre', String(error.stack ?? error)))); } });
async function route() {
  const { name, p } = parse(), me = ++serial, params = {}; demo = {}; for (const k in p) if (DEMO.includes(k)) demo[k] = p[k]; else params[k] = p[k];
  const meta = screen(name); if (meta?.rec && !params.id) params.id = meta.rec; dress(); demoBar.update({ name, ...demo });
  const got = await load(name); if (me !== serial) return; if (got.error && !got.missing) console.error(got.error);
  show(name, meta, got.mod ?? PLACEHOLDER(meta, got.missing ? null : got.error), params);
}
function dress() {
  const was = dark; dark = (demo.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark'; app.dataset.theme = dark ? 'dark' : 'light'; document.documentElement.dataset.theme = app.dataset.theme;
  document.body.dataset.frame = demo.frame === 'phone' ? 'phone' : 'desk'; document.body.toggleAttribute('data-bare', Boolean(demo.bare)); app.toggleAttribute('data-still', Boolean(demo.still)); if (was !== dark) backdrop.draw(); size = widthName(); app.dataset.size = size;
}
const depth = (name) => screen(name)?.depth ?? 1;
const place = (id) => store.visible().findIndex((r) => r.id === id);
function show(name, meta, mod, params, { quiet } = {}) {
  const from = now, group = mod.group ?? null, same = group && from.group === group && from.params.id === params.id && from.layout === mod.layout, layout = mod.layout ?? 'split', desk = size === 'desk', focused = list.el.contains(document.activeElement);
  stopSound(); for (const f of leave.splice(0)) f(); for (const f of subs.splice(0)) f(); closeLayer?.(); store.setScene(meta?.scene ?? null);
  now = { name, params, mod, group, layout: mod.layout }; app.dataset.screen = name; app.dataset.layout = layout;
  const root = h('div.view', { class: `view-${name}` }), split = layout === 'split', showList = split && (desk || mod.list);
  header(layout, mod); barSlot.replaceChildren(); title.textContent = '';
  const alone = split && !desk && mod.list; // on a phone the list is the page
  const want = [showList && list.el, !alone && pane].filter(Boolean); if (cols.children.length !== want.length || want.some((e, i) => cols.children[i] !== e)) cols.replaceChildren(...want); // the column stays as it is, with its scroll
  if (showList) list.update(); fill(scroller, root); seatNow = quiet || held ? seatNow : null; skip.hidden = !(showList && desk); const wasFresh = params.fresh;
  try { mod.render(root, ctx, params); } catch (e) { console.error(e); root.replaceChildren(); PLACEHOLDER(meta, e).render(root); }
  if (!desk && !alone) { const t = root.querySelector('h1:not(.vh)'); if (t && !t.querySelector('.title-perch') && layout !== 'bare') t.append(h('span.title-perch', { 'aria-hidden': 'true' }, h('span.perch', { style: { width: '30px', height: '30px' } }, h('span.edge', { 'data-perch': 'slot', 'data-home': '' })))); else t?.querySelector('.title-perch .edge')?.setAttribute('data-home', ''); if (seatNow?.el?.closest('.top')) seat(null, seatNow.mood); } // the screen sent her home before this place was there
  if (!seatNow || !seatNow.el.isConnected) seat(null); // a screen that says nothing sends her home
  const h1 = root.querySelector('h1'); document.title = `${h1?.textContent || mod.title || 'Recordings'} · Tatl`;
  if (!quiet) { // a short move along one axis: into and out of a page sideways, from one recording to the next up or down
    const tabs = same && root.querySelector('.tabs'); scroller.scrollTop = tabs ? Math.min(scroller.scrollTop, Math.max(0, tabs.offsetTop - 8)) : 0;
    const part = (same && root.querySelector('[data-move]')) || root, d = depth(name) - depth(from.name), sib = from.name && params.id && from.params.id && params.id !== from.params.id;
    if (from.name) { part.classList.add('enter'); part.style.setProperty('--dx', same || sib ? '0px' : d < 0 ? '-20px' : '20px'); part.style.setProperty('--dy', same ? '6px' : sib ? (place(params.id) < place(from.params.id) ? '-18px' : '18px') : '0px'); }
    if (moved && !(focused && desk) && h1) { h1.tabIndex = -1; h1.focus({ preventScroll: true }); } if (from.name) announce(spoken(root, name, document.title.replace(' · Tatl', ''), wasFresh));
  }
  watchTitle(h1); backdrop.draw(); moved = false;
}
/** What a screen reader hears when the page changes by itself or by you: the title, and what Tatl does or wants now. */
function spoken(root, name, title, fresh) {
  const mark = root.querySelector('.work-stage .voice') ?? root.querySelector('.who-page .heading, .q-page .heading, .w-type h2, .halt h2'), parts = mark ? mark.children.length ? [...mark.children].map((e) => e.textContent.trim()) : [mark.textContent] : name === 'read' && fresh ? ['All told'] : [];
  return [title, ...parts].filter(Boolean).map((t) => /[.?!]$/.test(t) ? t : `${t}.`).join(' ');
}
let titleEye = null;
function watchTitle(h1) { titleEye?.disconnect(); top.removeAttribute('data-title'); title.textContent = h1?.textContent ?? now.mod?.title ?? ''; if (!h1 || size === 'desk') return; titleEye = new IntersectionObserver((e) => top.toggleAttribute('data-title', !e.at(-1).isIntersecting), { root: scroller, rootMargin: '-8px 0px 0px' }); titleEye.observe(h1); }

/* ================= what a screen gets ================= */
export const ctx = {
  app, store, go, open, next, seat, toast, announce, menu, sheet, layer: openLayer, fairy: her, list,
  /** The sticky bar at the bottom of the pane (actionBar(...)), or null. */ bar: (el) => { barSlot.replaceChildren(...[el].flat().filter(Boolean)); },
  /** 'desk' | 'tablet' | 'phone'. Prefer container queries; use this only when the structure differs. The screen renders again when it changes. */ size: () => size,
  /** Writes the address again from the parameters, without a move: after a screen took one away. */ tidy: () => history.replaceState(null, '', href(now.name, now.params)),
  /** Her own moment, and what waits for its end. */ hold, free, fits,
  narrow: () => size !== 'desk', still: () => Boolean(demo.still) || calm.matches,
  /** Runs when you leave this screen: stop timers here. */ onLeave: (f) => leave.push(f),
  /** Runs when the store changes, as long as this screen is open. */ onChange: (f) => subs.push(store.on(f)),
  /** setTimeout that dies with the screen. */ later: (f, ms) => { const t = setTimeout(f, ms); leave.push(() => clearTimeout(t)); return t; },
  /** Draws this screen again, without a move and with the same scroll. */ refresh: () => { const y = scroller.scrollTop; show(now.name, screen(now.name), now.mod, now.params, { quiet: true }); scroller.scrollTop = y; },
  openProfile: () => openProfile(ctx, profile), scroller, get params() { return now.params; }, SCREENS,
};
store.on(() => { paintProfile(); });
const demoBar = createDemo({ el: document.querySelector('.demo'), SCREENS, go, setDemo, store, get: () => ({ ...demo, name: now.name }) });
let roomy = null; // over 1200 a title has room for all its buttons
new ResizeObserver(() => { const s = widthName(), w = app.clientWidth >= 1200, turned = roomy !== null && w !== roomy; roomy = w; if (size && (s !== size || turned)) { size = s; app.dataset.size = s; if (now.name) { const y = scroller.scrollTop; show(now.name, screen(now.name), now.mod, now.params, { quiet: true }); scroller.scrollTop = y; sit(); } } }).observe(app);
addEventListener('hashchange', route); calm.addEventListener('change', () => sit());
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (!demo.theme) route(); });
route(); (window.requestIdleCallback ?? setTimeout)(() => SCREENS.forEach((s) => s.load().catch(() => {})));
