// The kit: small functions that give a finished element. Text goes in as textContent only. See KIT.md for an example of each one.
import { info } from './data.js';

/* ================= elements ================= */
/** h('p.meta', { onclick, hidden, 'aria-label': 'x', style: { width: '4px' } }, 'text', child, [children], null). The tag may carry classes. */
export function h(tag, props, ...kids) {
  if (props instanceof Node || typeof props !== 'object' || Array.isArray(props)) { kids.unshift(props); props = null; }
  const [name, ...cls] = tag.split('.'), el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (name === 'button') el.type = 'button';
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = `${el.className} ${v}`.trim();
    else if (k === 'style') for (const [p, x] of Object.entries(v)) el.style.setProperty(p, x);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids); return el;
}
const add = (el, kids) => { for (const k of kids.flat(9)) if (k !== null && k !== undefined && k !== false && k !== '') el.append(k); };
/** Puts new children in an element. */
export const fill = (el, ...kids) => { el.replaceChildren(); add(el, kids); return el; };
let ids = 0;
export const uid = (p = 'k') => `${p}${++ids}`;

const NS = 'http://www.w3.org/2000/svg';
export function svg(tag, attrs = {}, ...kids) { const el = document.createElementNS(NS, tag); for (const k in attrs) if (attrs[k] !== undefined) el.setAttribute(k, attrs[k]); el.append(...kids.flat()); return el; }

/* ================= icons: one set, 20 px grid, 1.6 line, round ends ================= */
const ICONS = {
  search: 'M9 14.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11ZM13 13l4 4', plus: 'M10 4v12M4 10h12', close: 'M5 5l10 10M15 5L5 15', check: 'M4 10.6l4 4 8-9', back: 'M12.5 4.5L7 10l5.5 5.5', next: 'M7.5 4.5L13 10l-5.5 5.5', down: 'M4.5 7.5L10 13l5.5-5.5', up: 'M4.5 12.5L10 7l5.5 5.5',
  filter: 'M3 5.5h14M5.5 10h9M8 14.5h4', trash: 'M4 5.5h12M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M5.5 5.5l.7 10a1.5 1.5 0 0 0 1.5 1.4h4.6a1.5 1.5 0 0 0 1.5-1.4l.7-10M8.5 8.7v5M11.5 8.7v5', copy: 'M7.5 7.5h8a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1ZM4 12.5h-.5v-8a1 1 0 0 1 1-1h8V4', edit: 'M4 16l.8-3.4L13.4 4a1.4 1.4 0 0 1 2 0l.6.6a1.4 1.4 0 0 1 0 2L7.4 15.2 4 16ZM12 5.5L14.5 8',
  expand: 'M11.5 3.5h5v5M16.5 3.5L11 9M8.5 16.5h-5v-5M3.5 16.5L9 11', person: 'M10 10a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4ZM3.8 16.6c.7-2.7 3.1-4.2 6.2-4.2s5.5 1.5 6.2 4.2', people: 'M7.5 9.6a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4ZM2.5 15.8c.5-2.4 2.5-3.7 5-3.7s4.5 1.3 5 3.7M12.8 4.5a2.6 2.6 0 0 1 0 4.9M14.3 12.3c1.7.4 2.9 1.6 3.2 3.5',
  tag: 'M3.5 9.3V4.5a1 1 0 0 1 1-1h4.8a1.5 1.5 0 0 1 1 .4l5.8 5.8a1.5 1.5 0 0 1 0 2.1l-4.3 4.3a1.5 1.5 0 0 1-2.1 0L3.9 10.3a1.5 1.5 0 0 1-.4-1ZM7 7h.01', join: 'M3.5 5h3c4 0 3.5 10 7.5 10h2.5M3.5 15h3c1.7 0 2.6-1.8 3.3-3.9M11 7.5C11.7 6 12.5 5 14 5h2.5M14.5 3l2 2-2 2M14.5 13l2 2-2 2', download: 'M10 3.5v9M6 9l4 4 4-4M4 16.5h12', upload: 'M10 13V4M6 7.5l4-4 4 4M4 16.5h12', undo: 'M7 4L3.5 7.5 7 11M4 7.5h7.5a4.5 4.5 0 0 1 0 9H8',
  settings: 'M3.5 6h6M13.5 6h3M3.5 14h3M10.5 14h6M11.5 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8.5 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z', signout: 'M8 3.5H5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3M12.5 6.5L16 10l-3.5 3.5M16 10H8', question: 'M7 7.3A3 3 0 0 1 10 4.5c1.8 0 3.1 1.1 3.1 2.7 0 2.2-3.1 2.3-3.1 4.5M10 15.2h.01', mark: 'M10 4.5v7M10 15.2h.01',
  page: 'M5.5 3.5h6L15 7v9a.6.6 0 0 1-.6.6H5.6A.6.6 0 0 1 5 16V4a.5.5 0 0 1 .5-.5ZM11.5 3.5V7H15M7.5 10.5h5M7.5 13.3h3', web: 'M10 16.8a6.8 6.8 0 1 0 0-13.6 6.8 6.8 0 0 0 0 13.6ZM3.3 10h13.4M10 3.2c2.3 2 3.2 4.3 3.2 6.8s-.9 4.8-3.2 6.8c-2.3-2-3.2-4.3-3.2-6.8s.9-4.8 3.2-6.8Z', key: 'M7 13.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM10.5 10h6.5v2.5M14 10v2', moon: 'M15.8 12.1A6.5 6.5 0 0 1 7.9 4.2a6.5 6.5 0 1 0 7.9 7.9Z', pen: 'M4 13.5L12.3 5a1.2 1.2 0 0 1 1.7 0l1 1a1.2 1.2 0 0 1 0 1.7L7 15.7l-3.4.7.4-2.9ZM11 16.5h5.5', bars: 'M4 8.5v3M7 6v8M10 3.8v12.4M13 7v6M16 8.5v3', clock: 'M10 16.8a6.8 6.8 0 1 0 0-13.6 6.8 6.8 0 0 0 0 13.6ZM10 6.3V10l2.5 1.7', retry: 'M15.8 8.5A6 6 0 1 0 16 11.5M16.3 4.5v4h-4', mic: 'M10 12.5a2.5 2.5 0 0 0 2.5-2.5V5.5a2.5 2.5 0 0 0-5 0V10a2.5 2.5 0 0 0 2.5 2.5ZM5 10a5 5 0 0 0 10 0M10 15v2',
};
const SOLID = { more: 'M4.5 11.4a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8ZM10 11.4a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8ZM15.5 11.4a1.4 1.4 0 1 0 0-2.8 1.4 1.4 0 0 0 0 2.8Z', play: 'M6.5 4.3v11.4a.6.6 0 0 0 .9.5l9.1-5.7a.6.6 0 0 0 0-1L7.4 3.8a.6.6 0 0 0-.9.5Z', stop: 'M6 5h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z', pause: 'M6 4.5h2.5v11H6zM11.5 4.5H14v11h-2.5z', github: 'M10 2.2a8 8 0 0 0-2.5 15.6c.4.1.5-.2.5-.4v-1.5c-2.2.5-2.7-1-2.7-1-.4-.9-.9-1.2-.9-1.2-.7-.5.1-.5.1-.5.8.1 1.2.8 1.2.8.7 1.2 1.9.9 2.3.7.1-.5.3-.9.5-1.1-1.8-.2-3.6-.9-3.6-4 0-.9.3-1.6.8-2.1-.1-.2-.4-1 .1-2.1 0 0 .7-.2 2.2.8a7.6 7.6 0 0 1 4 0c1.5-1 2.2-.8 2.2-.8.4 1.1.2 1.9.1 2.1.5.6.8 1.3.8 2.1 0 3.1-1.9 3.8-3.6 4 .3.2.5.7.5 1.5v2.2c0 .2.1.5.5.4A8 8 0 0 0 10 2.2Z' };
/** icon('check'), icon('play', 24). Always decoration: the control carries the label. */
export function icon(name, size = 20) {
  const s = SOLID[name], el = svg('svg', { viewBox: '0 0 20 20', width: size, height: size, 'aria-hidden': 'true', class: `icon${s ? ' solid' : ''}` }, svg('path', { d: s ?? ICONS[name] ?? ICONS.mark })); return el;
}
export const iconNames = () => [...Object.keys(ICONS), ...Object.keys(SOLID)];

/* ================= markers: a silhouette and a sign per state ================= */
// The ground has its own outline per mood, so that you can tell them apart in grey: speech bubble (ask), round (listen), drop of ink (think), nothing but a check (done), lozenge (trouble), crescent (sleep).
const GROUND = {
  ask: 'M16 3c7.5 0 13 5.1 13 11.7S23.5 26.4 16 26.4c-1.3 0-2.5-.1-3.7-.4L6.4 29.3c-.6.3-1.2-.2-1-.8l1.3-4.7C4.3 21.6 3 18.4 3 14.7 3 8.1 8.5 3 16 3Z', listen: 'M16 2.5a13.5 13.5 0 1 1 0 27 13.5 13.5 0 0 1 0-27Z',
  think: 'M10.5 3.5h11A8 8 0 0 1 29.5 11.5v9a8 8 0 0 1-8 8h-15a3.5 3.5 0 0 1-3.5-3.5V11.5a8 8 0 0 1 7.5-8Z', done: 'M16 4a12 12 0 1 1 0 24 12 12 0 0 1 0-24Z', trouble: 'M13.3 3.6a3.8 3.8 0 0 1 5.4 0l9.7 9.7a3.8 3.8 0 0 1 0 5.4l-9.7 9.7a3.8 3.8 0 0 1-5.4 0l-9.7-9.7a3.8 3.8 0 0 1 0-5.4Z', sleep: 'M16 2.5a13.5 13.5 0 1 1 0 27 13.5 13.5 0 0 1 0-27Z', rest: 'M16 4a12 12 0 1 1 0 24 12 12 0 0 1 0-24Z',
};
/** marker(recording) or marker({ mood: 'ask', shape: 'people' }), size 34. */
export function marker(what, size = 34) {
  const v = what?.state ? info(what) : what, k = v.shape === 'moon' ? 1.05 : 0.96, o = 16 - 10 * k, dy = v.mood === 'ask' ? -1.2 : 0;
  return h('span.marker', { 'data-mood': v.mood, 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px` } }, svg('svg', { viewBox: '0 0 32 32', width: size, height: size }, svg('path', { d: GROUND[v.mood] ?? GROUND.rest, class: 'marker-ground' }), svg('path', { d: ICONS[v.shape] ?? ICONS.check, class: 'marker-sign', transform: `translate(${o} ${o + dy}) scale(${k})` })));
}

/* ================= buttons ================= */
/** kind: 'primary' (one per view), 'tonal' (default), 'text', 'danger', 'mood' (tint of the mood around it). */
export function button({ label, icon: i, end, kind = 'tonal', onClick, disabled, large, wide, title, cls = '', keyHint, ...rest }) {
  return h('button.btn', { class: `${kind}${large ? ' large' : ''}${wide ? ' wide' : ''} ${cls}`, onclick: onClick, disabled, title, ...rest }, i && icon(i), h('span', label), end && icon(end), keyHint && h('kbd', { 'aria-hidden': 'true' }, keyHint));
}
/** A round-cornered square with an icon. label is the name and the tooltip. */
export const iconButton = ({ icon: i, label, onClick, kind = 'plain', size, cls = '', ...rest }) => h('button.icon-btn', { class: `${kind} ${cls}`, 'aria-label': label, 'data-tip': label, onclick: onClick, ...rest }, typeof i === 'string' ? icon(i, size) : i);
/** Changes the label of a button for a moment ("Copied"), then puts it back. The width stays. */
export function flash(btn, label, ms = 1600) { const s = btn.querySelector('span'), old = btn.dataset.old ?? s.textContent; btn.dataset.old = old; btn.style.minWidth = `${btn.offsetWidth}px`; s.textContent = label; clearTimeout(btn._t); btn._t = setTimeout(() => { s.textContent = old; btn.style.minWidth = ''; }, ms); }
/** Asks in place: the button turns into the question, focus on the safe answer. Escape keeps. */
export function confirmIn(btn, { question, yes = 'Delete', no = 'Keep', onYes }) {
  const back = () => { box.replaceWith(btn); btn.focus(); };
  const keep = button({ label: no, onClick: back }), box = h('div.confirm', { role: 'group', 'aria-label': question, onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); back(); } } }, h('p', question), h('div.row', keep, button({ label: yes, kind: 'danger', onClick: () => { box.replaceWith(btn); onYes(); } })));
  btn.replaceWith(box); keep.focus(); return box;
}

/* ================= choosing ================= */
/** Tabs with a line, or a segmented control (kind 'segment'). Arrow keys move. onChange(id) */
export function tabs({ items, value, onChange, label, kind = 'line', cls = '' }) {
  const list = h('div.tabs', { class: `${kind} ${cls}`, role: 'tablist', 'aria-label': label });
  const set = (id) => { for (const b of list.children) { const on = b.dataset.id === String(id); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; } };
  for (const t of items) list.append(h('button.tab', { role: 'tab', 'data-id': t.id, 'data-label': t.label, onclick: () => { if (list.querySelector('[aria-selected=true]')?.dataset.id === String(t.id)) return; set(t.id); onChange?.(t.id); } }, h('span', t.label), t.count ? h('span.count', { 'aria-label': `${t.count} open` }, String(t.count)) : null));
  list.addEventListener('keydown', (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); const all = [...list.children], n = all[(all.indexOf(document.activeElement) + d + all.length) % all.length]; n.focus(); n.click(); });
  set(value); list.set = set; return list;
}
/** A chip. selected: true or false makes it a toggle (tint and check, never a fill). onRemove adds a cross. count is muted. */
export function chip({ label, selected, count, onClick, onRemove, dashed, small }) {
  if (onRemove) return h('span.chip.removable', h('span', label), h('button', { 'aria-label': `Remove ${label}`, onclick: onRemove }, icon('close', 14)));
  if (!onClick) return h('span.chip.quiet', label);
  return h('button.chip', { class: `${dashed ? 'dashed' : ''} ${small ? 'small' : ''}`, 'aria-pressed': selected === undefined ? null : String(selected), onclick: onClick }, selected ? icon('check', 16) : null, h('span', label), count !== undefined && h('span.n', String(count)));
}
/** A switch with its label. onChange(on) */
export function toggle({ label, on = false, onChange, hideLabel }) {
  const input = h('input', { type: 'checkbox', role: 'switch', checked: on, 'aria-label': hideLabel ? label : null, onchange: () => onChange?.(input.checked) }); return h('label.toggle', !hideLabel && h('span', label), input, h('span.knob', { 'aria-hidden': 'true' }));
}
/** A checkbox in our own colors. */
export function check({ label, on = false, onChange, hideLabel }) { const input = h('input', { type: 'checkbox', checked: on, 'aria-label': hideLabel ? label : null, onchange: () => onChange?.(input.checked) }); return h('label.check', input, h('span.box', { 'aria-hidden': 'true' }, icon('check', 16)), !hideLabel && h('span', label)); }

/* ================= fields ================= */
/** field({ label, value, placeholder, help, rows, onInput, end, hideLabel, onEnter }). `rows` makes it a textarea; `end` is a button inside the right end. The control is `.control`. */
export function field({ label, value = '', placeholder, help, rows, onInput, onEnter, end, hideLabel, type = 'text', icon: i, cls = '', ...rest }) {
  const id = uid('f'), control = h(rows ? 'textarea' : 'input', { id, type: rows ? null : type, rows, placeholder, value, autocomplete: 'off', 'aria-describedby': help ? `${id}h` : null, 'aria-label': hideLabel ? label : null, oninput: () => onInput?.(control.value), onkeydown: (e) => { if (e.key === 'Enter' && onEnter && !rows) { e.preventDefault(); onEnter(control.value, control); } }, ...rest });
  const el = h('div.field', { class: cls }, !hideLabel && h('label', { for: id }, label), h('div.box', i && icon(i), control, end), help && h('p.help', { id: `${id}h` }, help)); el.control = control; return el;
}
/** The browser's own list, in our look. options: [[value, label]] or strings. */
export function select({ label, value, options, onChange, hideLabel }) { const id = uid('s'), s = h('select', { id, 'aria-label': hideLabel ? label : null, onchange: () => onChange?.(s.value) }, options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; const x = h('option', { value: v }, l); x.selected = v === value; return x; })); const el = h('div.field', !hideLabel && h('label', { for: id }, label), h('div.box.select', s, icon('down', 16))); el.control = s; return el; }

/* ================= text ================= */
/** Her line: serif italic, first person, one line. Only for states and empty states. */
export const voice = (text, large) => h('p.voice', { class: large ? 'large' : '' }, text);
/** An initial in a soft circle. */
export const avatar = (name, size = 40) => h('span.avatar', { 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px`, 'font-size': `${Math.round(size * 0.44)}px` } }, name[0].toUpperCase());
const rich = (r) => [r].flat().map((x) => typeof x === 'string' ? x : h('strong', x.b));
/** A finished text from blocks (see OUTPUTS in data.js) as an article. */
export function prose(blocks) {
  return h('article.prose', blocks.map((b) => b.h ? h('h2', b.h) : b.p ? h('p', rich(b.p)) : b.ul ? h('ul', b.ul.map((x) => h('li', rich(x)))) : h('table', h('thead', h('tr', b.table.head.map((x) => h('th', { scope: 'col' }, x)))), h('tbody', b.table.rows.map((r) => h('tr', r.map((x, i) => h('td', { 'data-label': b.table.head[i] }, x))))))));
}
/** A tinted line with a reason and one button. mood 'ask' | 'trouble' | 'sleep' | 'think' | 'done'. title makes it a block (failed, paused). */
export function notice({ mood = 'ask', shape, title, text, line, note, actions = [], cls = '' }) {
  return h('section.notice', { class: `${title ? 'block' : ''} ${cls}`, 'data-mood': mood }, shape && marker({ mood, shape }, title ? 40 : 28), h('div.notice-text', title && h('h2', title), line && voice(line), text && h('p', text), note && h('p.note', note)), actions.length ? h('div.row', actions) : null);
}
/** Empty place for the fairy. She stands on its lower edge. Give it to ctx.seat(). size: 40, 28 or 88. */
export const perch = (size = 40) => h('span.perch', { 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px` } }, h('span.edge', { 'data-perch': 'slot' }));
/** Loading, in the final shape. */
export const skeleton = (lines = 4) => h('div.skeleton', { 'aria-hidden': 'true' }, h('i.sk-title'), h('i.sk-meta'), Array.from({ length: lines }, (_, k) => h('i', { style: { width: `${[96, 88, 93, 61][k % 4]}%` } })));

/* ================= page parts ================= */
/** The bar at the bottom of the pane: what is open at the left, the way on at the right. On a phone it is the thumb zone. status can be '' or an element. */
export const actionBar = ({ status, actions }) => h('div.action-bar', h('div.status', { role: 'status' }, status ?? ''), h('div.acts', actions));
/** A row of a list with hairlines: { lead, title, text, end, onClick }. */
export const listRow = ({ lead, title, text, end, onClick, cls = '' }) => h(onClick ? 'button.list-row' : 'div.list-row', { class: cls, onclick: onClick }, lead, h('span.main', h('span.title', title), text && h('span.text', text)), end && h('span.end', end));
/** A heading with a muted count or a button at its right. */
export const heading = (text, end, tag = 'h2') => h('div.heading', h(tag, text), end && (typeof end === 'string' ? h('span.meta', end) : end));

/* ================= sound: a wave you can play ================= */
const curve = (seed, n) => Array.from({ length: n }, (_, i) => { const a = Math.sin(seed * 12.9 + i * 0.71) * Math.sin(seed * 3.1 + i * 0.23), b = Math.abs(Math.sin(seed * 7.7 + i * 2.399)); return Math.max(0.12, Math.min(1, (0.25 + 0.75 * b) * (0.35 + 0.9 * Math.abs(a)))); });
let playing = null;
/** Stops the sound that plays, if any. The app calls it when you leave a screen. */
export const stopSound = () => playing?.stop();
/** A play button and a wave: const c = clip({ label: 'Mara', seconds: 6, seed: 3, onPlay, onStop, onLevel }). The prototype makes no sound; the levels are what the fairy hears (ctx.fairy.hear).
 *  wave: false gives only the button. large: 56 px. The parts are c.play and c.wave, so a screen can place them apart. */
export function clip({ label, seconds = 5, seed = 1, wave = true, large, onPlay, onStop, onLevel, bars = 32, text }) {
  const levels = curve(seed, bars), w = svg('svg', { class: 'wave', viewBox: `0 0 ${bars * 5 - 2} 32`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, levels.map((v, i) => svg('rect', { x: i * 5, y: 16 - 14 * v, width: 3, height: 28 * v, rx: 1.5 }))), name = (on) => `${on ? 'Stop' : 'Play'} ${label}`;
  const b = h('button.play', { class: large ? 'large' : '', 'aria-label': name(false), onclick: () => on ? stop() : start() }, icon('play'), text && h('span', text)); let on = false, raf = 0, t0 = 0;
  const show = (now) => { const t = (now - t0) / 1000 / seconds; if (t >= 1 || !b.isConnected) return stop(); const i = Math.floor(t * bars); [...w.children].forEach((r, k) => r.classList.toggle('past', k <= i)); b.style.setProperty('--at', t); onLevel?.(levels[i] * (0.7 + 0.3 * Math.sin(now / 47))); raf = requestAnimationFrame(show); };
  function start() { playing?.stop(); playing = api; on = true; t0 = performance.now(); b.classList.add('on'); b.setAttribute('aria-label', name(true)); b.firstChild.replaceWith(icon('stop')); onPlay?.(); raf = requestAnimationFrame(show); }
  function stop() { if (!on) return; on = false; cancelAnimationFrame(raf); if (playing === api) playing = null; b.classList.remove('on'); b.setAttribute('aria-label', name(false)); b.firstChild.replaceWith(icon('play')); for (const r of w.children) r.classList.remove('past'); b.style.removeProperty('--at'); onLevel?.(0); onStop?.(); }
  const el = h('div.clip', b, wave && w), api = Object.assign(el, { play: b, wave: w, start, stop }); return api;
}
