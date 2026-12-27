/**
 * The one fairy of a page (One light). Importing this module puts her at [data-home]; seat() sends her to another empty element
 * ([data-perch]) that the page keeps free. It owns two fixed canvases in window coordinates and one frame loop, which runs only while
 * she moves. light-flight.js moves her and light-body.js draws her. Ported from docs/design/one-light/js/app.js and fairy.js.
 */
import { drawBody } from './light-body.js';
import { createMotion } from './light-flight.js';
import { HABITS, MOODS, POSE, lightAt, mixLight } from './light-moods.js';
import { lerp } from './light-wing.js';

const HOME_SIZE = 30, HOME_WAIT_MS = 1000, DONE_MS = 4500, COLOR_S = 0.45, LQ = 0.5; // LQ: light is soft, it needs few pixels
const COVERS = 'details.profile[open], .upload-bar details[open], dialog[open], [popover]:popover-open, #filters.open';
const ACTS = ['nod', 'greet', 'shake', 'celebrate', 'startle'];

const still = matchMedia('(prefers-reduced-motion: reduce)'), night = matchMedia('(prefers-color-scheme: dark)');
const phone = matchMedia('(max-width: 699px)');

function layer(name) {
  const c = document.createElement('canvas');
  c.className = `light-${name}`;
  c.setAttribute('aria-hidden', 'true');
  c.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:25;visibility:hidden';
  document.body.append(c);
  return c;
}
const glowCanvas = layer('glow'), canvas = layer('body'), glow = glowCanvas.getContext('2d'), ctx = canvas.getContext('2d');

let wanted = { el: null, mood: 'rest', size: 40 }; // what she does now
let pending = null, queued = false, held = null, momentTimer = 0, doneTimer = 0, habitTimer = 0, homeTimer = 0;
let motion = null, target = null, size = HOME_SIZE, goal = HOME_SIZE, shown = false, ratio = 1, drawn = null;
let mood = 'rest', colors = lightAt('rest', night.matches), from = colors, mixed = 1;
let raf = 0, last = 0, frames = 0, heard = 0, heardAt = 0, level = 0;

const boxOf = () => ({ x0: -goal, y0: -goal, x1: innerWidth + goal, y1: innerHeight + goal }); // wide: a seat is never moved

/* ---------------- where ---------------- */
const visible = (selector) => [...document.querySelectorAll(selector)].find((e) => e.getClientRects().length) ?? null;
const home = () => visible('[data-home]') ?? titlePerch();

/** A phone shows no wordmark on the pages but home: there her home is at the end of the page title. app.css keeps the room for her.
 *  A page that writes its title anew takes the place with it, so it is made again here. */
function titlePerch() {
  if (document.body.classList.contains('home') || !phone.matches) return null;
  const h1 = visible('h1:not(.vh)');
  if (!h1) return null;
  const perch = document.createElement('span'), place = document.createElement('span');
  perch.className = 'title-perch';
  perch.setAttribute('aria-hidden', 'true');
  place.setAttribute('data-home', '');
  place.setAttribute('data-perch', '');
  perch.append(place);
  h1.append(perch);
  return place;
}

/** Is the seat in the window, in the part its scrolling parents let through, and not under the header? */
function inSight(el, r) {
  let top = 0, left = 0, bottom = innerHeight, right = innerWidth;
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const o = getComputedStyle(p);
    if (o.overflowX === 'visible' && o.overflowY === 'visible') continue;
    const c = p.getBoundingClientRect();
    top = Math.max(top, c.top); left = Math.max(left, c.left); bottom = Math.min(bottom, c.bottom); right = Math.min(right, c.right);
  }
  const header = document.querySelector('header.top');
  if (header && !header.contains(el)) top = Math.max(top, header.getBoundingClientRect().bottom);
  const x = r.left + r.width / 2, y = r.bottom - 1;
  return x >= left && x <= right && y >= top + r.height / 2 && y <= bottom;
}

/** Does the panel of this cover lie over what she draws: two of her sizes around the seat? A <details> is only its button: its panel is the rest. */
function under(cover, point, size) {
  const panel = cover.matches('details') ? cover.querySelector(':scope > :not(summary)') : cover;
  const r = panel?.getBoundingClientRect();
  return !!r && r.width > 0 && r.left < point.x + 2 * size && r.right > point.x - 2 * size && r.top < point.y + 2 * size && r.bottom > point.y - 2 * size;
}

/* ---------------- drawing ---------------- */
function fit() {
  ratio = Math.min(Math.max(devicePixelRatio || 1, 1), 2);
  for (const [c, k] of [[canvas, ratio], [glowCanvas, LQ]]) {
    const w = Math.ceil(c.clientWidth * k), h = Math.ceil(c.clientHeight * k);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; drawn = null; }
  }
}

function paint(state) {
  fit();
  // Only the box of the last drawing and of this one is cleared.
  for (const [g, k] of [[ctx, ratio], [glow, LQ]]) {
    g.setTransform(k, 0, 0, k, 0, 0);
    for (const d of [drawn, state]) if (d) g.clearRect(d.x - 2 * d.size, d.y - 2 * d.size, 4 * d.size, 4 * d.size);
  }
  const pose = { ...state.pose };
  if (level > 0.01 && mood === 'listen') { // each sound moves her: wings open like ears, the core swells
    for (const k of ['nfa', 'ffa']) pose[k] -= level * 26;
    for (const k of ['nfe', 'ffe']) pose[k] += level * 15;
    pose.glow += level * 0.55;
    pose.sq += level * 0.16;
  }
  drawBody(ctx, glow, { ...state, pose, size, light: colors, dark: night.matches });
  drawn = { x: state.x, y: state.y, size };
}

function show(on) {
  if (on === shown) return;
  shown = on;
  for (const c of [canvas, glowCanvas]) c.style.visibility = on ? '' : 'hidden';
}
function blend() {
  glowCanvas.style.mixBlendMode = night.matches ? 'screen' : 'multiply';
}

/* ---------------- the loop: runs only while something moves ---------------- */
function frame(now) {
  raf = 0;
  const dt = last ? Math.min(Math.max((now - last) / 1000, 0.001), 0.05) : 1 / 60;
  last = now;
  frames++;
  size = Math.abs(goal - size) < 0.2 ? goal : lerp(size, goal, 1 - Math.exp(-dt * 7));
  motion.resize(boxOf(), size);
  mixed = Math.min(1, mixed + dt / COLOR_S);
  colors = mixLight(from, lightAt(mood, night.matches), mixed);
  level += ((mood === 'listen' && now - heardAt < 300 ? heard : 0) - level) * (1 - Math.exp(-dt * 12));
  const state = motion.step(dt);
  paint(state);
  if (state.resting && mixed === 1 && size === goal && level < 0.01) last = 0;
  else raf = requestAnimationFrame(frame);
}
function wake() {
  if (!raf && motion && shown && !still.matches && !document.hidden) raf = requestAnimationFrame(frame);
}
function halt() {
  cancelAnimationFrame(raf);
  raf = 0;
  last = 0;
}

/* ---------------- following the page ---------------- */
/** Her seat is gone and the page names no other: she stays where she is for a moment, so that a seat that comes now takes her straight there. */
function lingers() {
  if (still.matches || !shown || !target || target.matches('[data-home]')) return false;
  homeTimer ||= setTimeout(() => { homeTimer = 0; target = null; sync(); }, HOME_WAIT_MS);
  return true;
}

/** She is there, without a flight: the first time, after she was out of sight, and under reduced motion. */
function place(point) {
  size = goal;
  motion = createMotion({ seed: 7, size, box: boxOf() });
  motion.setPose(POSE[mood]);
  motion.goTo(point);
  from = colors = lightAt(mood, night.matches);
  mixed = 1;
}

/** Looks where her seat is now and puts her there. It draws only when something changed. */
function sync(redraw = false) {
  let calmed = false;
  if (wanted.el && !wanted.el.isConnected && !pending) { // a pending call replaces the removed seat
    wanted = { el: null, mood: 'rest', size: wanted.size };
    if (held) return endMoment();
    calmed = setMood('rest');
    redraw = true;
  }
  const own = wanted.el?.getClientRects().length ? wanted.el : null;
  if (!own && lingers()) {
    if (calmed) wake();
    return;
  }
  clearTimeout(homeTimer);
  homeTimer = 0;
  const el = own ?? home();
  if (!el) { halt(); show(false); target = null; return; }
  goal = own ? wanted.size : HOME_SIZE;
  const r = el.getBoundingClientRect(), point = { x: r.left + r.width / 2, y: r.bottom - 1 };
  if (!inSight(el, r)) { halt(); show(false); target = null; return; }

  const covers = [...document.querySelectorAll(COVERS)].filter((c) => !c.contains(el));
  // Under a panel or a dialog she is not seen at all; beside one she is dim.
  const opacity = covers.some((c) => under(c, point, goal)) ? '0' : covers.length ? '0.3' : '';
  for (const c of [canvas, glowCanvas]) if (c.style.opacity !== opacity) c.style.opacity = opacity;

  const moved = el !== target, appeared = !shown;
  target = el;
  show(true);
  if (!motion || appeared || (still.matches && (moved || redraw || size !== goal))) place(point);
  else if (moved) motion.goTo(point);
  else if (!motion.ride(point) && !redraw) return;
  if (!raf) paint(motion.step(0));
  if (moved || calmed) wake();
}

/* ---------------- mood and habits ---------------- */
/** What she does by herself now and then. Between two habits no frame runs. */
function habit() {
  clearTimeout(habitTimer);
  const { list, every } = HABITS[mood];
  if (!list) return;
  habitTimer = setTimeout(() => {
    let pick = Math.random() * list.reduce((n, [, w]) => n + w, 0);
    const [name] = list.find(([, w]) => (pick -= w) <= 0) ?? list[0];
    if (shown && !document.hidden && !still.matches) { motion.gesture(name); wake(); }
    habit();
  }, (every[0] + Math.random() * (every[1] - every[0])) * 1000);
}

function setMood(next) {
  if (next === mood) return false;
  mood = next;
  from = colors;
  mixed = 0;
  motion?.setPose(POSE[mood]);
  return true;
}

function apply(next) {
  const changed = setMood(next.mood);
  if (changed || next.el !== wanted.el) {
    clearTimeout(doneTimer);
    if (mood === 'done') doneTimer = setTimeout(() => apply({ ...wanted, mood: 'rest' }), DONE_MS);
  }
  wanted = { el: next.el, mood: next.mood, size: next.size };
  sync(changed);
  const enter = next.act ?? (changed ? (mood === 'done' ? 'celebrate' : HABITS[mood].enter) : null);
  if (enter) act(enter);
  if (changed) habit();
  wake();
}

function schedule(next) {
  pending = next;
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    const p = pending;
    pending = null;
    if (p) apply(p);
  });
}

function endMoment() {
  clearTimeout(momentTimer);
  const next = held;
  held = null;
  apply(next);
}

/* ---------------- what a page calls ---------------- */
const request = (el, name, { size: px = 40, act: gesture } = {}) => ({ el: el ?? null, mood: MOODS.includes(name) ? name : 'rest', size: px, act: gesture });

/** Where she belongs now. el: an empty element the page keeps free; null: home at [data-home]. The last call in a turn wins. */
export function seat(el, name = 'rest', options) {
  const next = request(el, name, options);
  if (held) held = next;
  else schedule(next);
}

/** A seat that nothing takes from her for ms. What asks for her meanwhile waits, and the last call wins then. */
export function moment(el, name, ms, options) {
  held ??= pending ?? wanted;
  clearTimeout(momentTimer);
  momentTimer = setTimeout(endMoment, ms);
  schedule(request(el, name, options));
}

/** nod, greet, shake, celebrate, startle. In the air she does it after she lands. */
export function act(name) {
  if (still.matches || !motion || !(ACTS.includes(name) || Object.values(HABITS).some((h) => h.enter === name))) return;
  motion.gesture(name);
  wake();
}

/** The level, 0 to 1, of a voice that plays. She moves to it while her mood is listen. */
export function hear(value) {
  heard = Math.min(Math.max(+value || 0, 0), 1);
  heardAt = performance.now();
  if (heard > 0.01 && mood === 'listen') wake();
}

/** What she does now, for tests. x and y: the middle of her core in window pixels, as last drawn. */
export const state = () => ({ mood, seat: target, shown, x: drawn?.x, y: drawn?.y, size, frames, resting: !raf && !homeTimer });

/* ---------------- the page ---------------- */
const follow = () => sync();
addEventListener('scroll', follow, { passive: true, capture: true });
addEventListener('resize', () => { motion?.resize(boxOf(), size); sync(true); }, { passive: true });
for (const event of ['transitionend', 'animationend', 'toggle', 'load']) document.addEventListener(event, follow, { passive: true, capture: true });
document.fonts.ready.then(follow);
new ResizeObserver(follow).observe(document.body);
new MutationObserver((list) => { if (list.some((m) => m.target !== canvas && m.target !== glowCanvas)) sync(); })
  .observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) halt(); else { sync(); wake(); } });
night.addEventListener('change', () => { blend(); from = colors = lightAt(mood, night.matches); mixed = 1; sync(true); });
still.addEventListener('change', () => { halt(); target = null; shown = false; sync(); wake(); });

blend();
sync();
habit();
