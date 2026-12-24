// What the screens "at work" share: the clock that moves a recording through its five steps, the head, the step line, the stream of sound, the slip she carries. Owner: area "work".
import { h, fill, icon, iconButton, perch, chip, field, button } from './kit.js';
import { STEPS, info, when, minutes } from './data.js';

/* ================= the clock: work goes on when you leave the page =================
   A step has a length in ms. The store changes only when a step ends; a screen asks progress(rec) as often as it likes. */
const MS = { Uploading: 2600, Queued: 700, Converting: 1000, Transcribing: 11000, Correcting: 6600, Writing: 7600, Finalizing: 6400 };
const runs = new Map();
function after(rec) {
  switch (rec.state) {
    case 'Uploading': return 'Queued';
    case 'Queued': return 'Converting';
    case 'Converting': return 'Transcribing';
    case 'Transcribing': return 'Correcting';
    case 'Correcting': return rec.names ? (rec.typeId ? 'Writing' : 'AwaitingType') : 'AwaitingSpeakers';
    case 'Writing': return 'AwaitingAnswers';
    default: return 'Done';
  }
}
/** Starts (or goes on with) the work on a recording. state: where it starts. ms: another length for this step. from: 0 to 1, the part that is done already. */
export function run(store, id, state, { ms, from = 0 } = {}) {
  const rec = store.get(id); if (!rec) return; const len = ms ?? MS[state] ?? 0; clearTimeout(runs.get(id)?.timer);
  const r = { state, t0: performance.now() - len * from, ms: len }; r.timer = setTimeout(() => step(store, id, r), len * (1 - from)); runs.set(id, r);
  if (rec.state !== state) store.update(id, { state, reason: null });
}
function step(store, id, r) {
  const rec = store.get(id); if (runs.get(id) !== r) return; runs.delete(id); if (!rec || rec.state !== r.state) return; // somebody put it in another state: that wins
  const to = after(rec); MS[to] ? run(store, id, to) : store.update(id, { state: to });
}
/** 0 to 1 in the present step, or null when nothing runs. */
export const progress = (rec) => { const r = runs.get(rec.id); return r && r.state === rec.state ? Math.min(1, (performance.now() - r.t0) / r.ms) : null; };
export const running = (rec) => progress(rec) !== null;

const story = () => /^Stop/.test(document.querySelector('.demo .play')?.textContent ?? ''); // while the story plays, the story moves the recording
/** A recording that is at work and that nobody moves (a sample, or one that another screen sent here): it goes on now. */
export function goOn(store, rec, o) { if (MS[rec.state] && !running(rec) && !story()) run(store, rec.id, rec.state, o); }

// "Skip this step" stands in the demo bar, outside the product.
let skipper = null;
function offerSkip(ctx, rec) {
  const bar = document.querySelector('.demo'); if (!bar) return; skipper ??= h('button', { hidden: true }, 'Skip this step'); if (!skipper.isConnected) bar.querySelector('.play')?.after(skipper);
  skipper.onclick = () => { const r = runs.get(rec.id); if (r) { clearTimeout(r.timer); step(ctx.store, rec.id, r); } }; skipper.hidden = !running(rec);
  ctx.onChange(() => { skipper.hidden = !running(rec); }); ctx.onLeave(() => { skipper.hidden = true; });
}

/** The page goes on with its recording: when the state asks for another screen, that screen opens. It waits while you type. before(state): ms to wait for a last gesture. */
export function follow(ctx, rec, name, root, { before, changed } = {}) {
  let was = rec.state; offerSkip(ctx, rec);
  const move = () => { const el = document.activeElement; if (root.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'checkbox') return el.addEventListener('blur', () => ctx.later(move, 200), { once: true });
    const to = info(rec).screen; ctx.go(to, to === 'read' ? { id: rec.id, fresh: 1 } : { id: rec.id }, { replace: true }); };
  ctx.onChange(() => { if (rec.state === was || !ctx.store.get(rec.id)) return; was = rec.state; if (info(rec).screen === name) { ctx.announce(`${rec.title}. ${info(rec).voice}`); return changed?.(rec.state); } ctx.later(move, 80 + (before?.(rec.state) ?? 0)); });
}
/** Calls f(seconds) in every frame until you leave or it returns false. */
export function frames(ctx, f) { let raf = 0, t0 = performance.now(), on = true; const go = (now) => { if (on && f(Math.max(0, now - t0) / 1000) !== false) raf = requestAnimationFrame(go); }; raf = requestAnimationFrame(go); const stop = () => { on = false; cancelAnimationFrame(raf); }; ctx.onLeave(stop); return stop; }

/* ================= the head: title, one line of facts, and what else there is ================= */
export function gone(root, ctx) { root.append(h('h1', 'This recording is gone'), h('p.meta', 'It was deleted.'), button({ label: 'All recordings', onClick: () => ctx.go('home') })); }
export function head(root, ctx, rec, { end } = {}) {
  const heard = !['Uploading', 'Queued', 'Converting', 'Transcribing', 'Failed'].includes(rec.state) || rec.reason === 'speech-truncated';
  const more = iconButton({ icon: 'more', label: 'More', cls: 'work-more', 'aria-haspopup': 'menu', onClick: () => ctx.menu(more, [
    heard && { label: 'Word for word', icon: 'page', onClick: () => ctx.go('words', { id: rec.id }) }, { label: 'Details', icon: 'edit', onClick: () => ctx.go('details', { id: rec.id }) }, null,
    { label: 'Delete', icon: 'trash', danger: true, onClick: () => { const undo = ctx.store.remove(rec.id); ctx.narrow() ? ctx.go('home') : ctx.next(rec.id); ctx.toast(`${rec.title} is deleted.`, { undo: () => { undo(); ctx.open(rec); } }); } },
  ].filter((x) => x !== false)) });
  root.append(h('header.work-head', h('div.work-title', h('h1', rec.title), h('div.work-ends', end, more)), h('p.meta', [when(rec.recordedAt), minutes(rec.minutes), rec.people.join(', ')].filter(Boolean).map((x, i) => [i ? h('i.dot') : null, x]))));
}

/** Ctrl or Cmd and Enter, wherever the focus is on this page. Not while a menu or a sheet is open. */
export function onCtrlEnter(ctx, f) { const k = (e) => { if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || ctx.app.hasAttribute('data-layer')) return; e.preventDefault(); e.stopPropagation(); f(); }; addEventListener('keydown', k, true); ctx.onLeave(() => removeEventListener('keydown', k, true)); }

/* ================= the step line: a light travels along it ================= */
export const stepOf = (rec) => rec.state === 'Transcribing' && (progress(rec) ?? 0) > 0.8 ? 1 : info(rec).step ?? 0; // the last part of listening is writing it down
const last = {}; // where the light was, per recording: it goes on from there on the next screen
/** room: the height above the line, her place on the stage. seat: her size. Gives el with set(at, part) and perch. */
export function stepLine(ctx, rec, { room = 44, seat = 40 } = {}) {
  const spot = perch(seat), place = h('span.steps-seat', { style: { width: `${seat}px` } }, spot), stage = h('div.steps-room', { style: { height: `${room}px` } }, place), comet = h('i.steps-light', { 'aria-hidden': 'true' });
  const items = STEPS.map((name) => h('li', h('span.bar', h('i')), h('span.label', name))), list = h('ol', { 'aria-hidden': 'true' }, items), count = h('p.steps-now', { 'aria-hidden': 'true' }), el = h('div.w-steps', { 'data-mood': info(rec).mood, role: 'img' }, stage, list, comet, count);
  const x = (i) => `${10 + 20 * i}%`; let at = -1;
  el.set = (n, part = 0) => {
    items[n]?.firstChild.firstChild.style.setProperty('--part', part.toFixed(3)); if (n === at) return false;
    const from = at >= 0 ? at : last[rec.id] ?? n; at = last[rec.id] = n; items.forEach((li, i) => { li.className = i < n ? 'past' : i === n ? 'now' : ''; });
    place.style.setProperty('--x', x(n)); count.textContent = `${n + 1} of 5 · ${STEPS[n]}`; el.setAttribute('aria-label', `Step ${n + 1} of 5: ${STEPS[n]}`);
    if (from < n && !ctx.still()) comet.animate([{ left: x(from), opacity: 0 }, { opacity: 1, offset: 0.2 }, { opacity: 1, offset: 0.8 }, { left: x(n), opacity: 0 }], { duration: 620 + 160 * (n - from), easing: 'cubic-bezier(.5,.1,.3,1)' }); return true;
  };
  /** Everything is told: the light runs over the whole line and turns it mint. */
  el.finish = () => { el.dataset.mood = 'done'; el.classList.add('told'); items.forEach((li, i) => { li.className = 'past'; li.style.setProperty('--i', i); }); if (!ctx.still()) comet.animate([{ left: '0%', opacity: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 1, offset: 0.9 }, { left: '100%', opacity: 0 }], { duration: 760, easing: 'cubic-bezier(.4,0,.4,1)' }); delete last[rec.id]; };
  return Object.assign(el, { perch: spot, room: stage });
}

/* ================= the stream: sound goes in, words come out ================= */
const rng = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
/** People who talk: phrases with a swell, syllables in it, and pauses. */
function talk(n, seed = 7) { const r = rng(seed), out = []; while (out.length < n) { const len = 9 + r() * 24 | 0, loud = 0.55 + r() * 0.45; for (let i = 0; i < len; i++) { const swell = Math.sin(Math.PI * (i + 0.7) / len) ** 0.6, beat = 0.35 + 0.65 * Math.abs(Math.sin(i * 1.05 + r() * 1.1)); out.push(Math.max(0.07, loud * swell * beat)); } for (let i = 2 + r() * 6 | 0; i > 0; i--) out.push(0.035); } return out; }
const mixer = (a, b, t) => a + (b - a) * t, ramp = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
/** Draws in the room of the step line. Right of her is sound, left of her are words. what() tells { ended } when the sound is over. onLevel hears the bar that reaches her. */
export function stream(ctx, line, { onLevel, ended }) {
  const c = h('canvas.stream', { 'aria-hidden': 'true' }), g = c.getContext('2d'), bars = talk(720), PITCH = 7, CORE = 25; line.room.prepend(c);
  const r = rng(21), words = []; for (let i = 0, row = 0; i < 720;) { const n = 2 + r() * 6 | 0; words.push({ i, n, row: row++ % 3 }); i += n - 1 + (r() < 0.12 ? 2 : 0); }
  const css = getComputedStyle(line), light = css.getPropertyValue('--m-light').trim(), ink = css.getPropertyValue('--m-ink').trim(), dpr = Math.min(2, devicePixelRatio || 1); let W = 0, H = 0, x = 0, go = 0, pos = 34, prev = 0, stop = -1;
  const draw = () => {
    if (c.clientWidth !== W || c.clientHeight !== H) { W = c.clientWidth; H = c.clientHeight; c.width = W * dpr; c.height = H * dpr; } if (!W) return;
    const seat = line.perch.parentElement, to = seat.offsetLeft + seat.offsetWidth / 2; x = x ? x + (to - x) * 0.09 : to; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); g.lineCap = 'round';
    const near = Math.min(46, W * 0.1), first = Math.floor(pos);
    g.strokeStyle = light; g.lineWidth = 3.4;
    for (let k = 0; ; k++) { // sound: small and bright where it reaches her
      const i = first + k, px = x + near + (i - pos) * PITCH; if (px > W - 2) break; if (px < x + near || (stop >= 0 && i > stop)) continue; const d = px - x - near, a = bars[i % 720], grow = ramp(d / 130), y = H - mixer(CORE, 46, grow), half = Math.max(0.3, a * mixer(9, 42, grow));
      g.globalAlpha = mixer(1, 0.5, ramp(d / 300)) * ramp((W - px) / 70 + 0.06); g.beginPath(); g.moveTo(px, y - half); g.lineTo(px, y + half); g.stroke();
    }
    g.strokeStyle = ink; g.lineWidth = 5; const back = 0.62; // words are shorter than their sound
    for (const w of words) { const b = (pos - w.i - w.n) * PITCH * back; if (b < 0 || (stop >= 0 && w.i > stop)) continue; const x1 = x - Math.min(44, near + 8) - b, x0 = x1 - Math.max(3, (w.n - 1.2) * PITCH * back); if (x1 < 4) continue; const out = ramp(b / 60), y = H - mixer(CORE, 18 + w.row * 17, out); g.globalAlpha = 0.42 * ramp(b / 22) * ramp(x1 / 40); g.beginPath(); g.moveTo(Math.max(3, x0), y); g.lineTo(x1, y); g.stroke(); }
    g.globalAlpha = 1;
  };
  const quiet = () => ctx.still(); document.fonts?.ready.then(draw); requestAnimationFrame(draw);
  if (!quiet()) frames(ctx, (t) => {
    const dt = Math.min(0.05, t - prev); prev = t; if (stop < 0 && ended()) stop = pos + 20; go += ((stop >= 0 && pos > stop + 40 ? 0 : 1) - go) * Math.min(1, dt * 3); pos += dt * 11 * go; if (pos > 1e4) return false;
    draw(); onLevel?.(stop >= 0 && pos > stop ? 0 : Math.min(1, bars[Math.floor(pos + 0.5) % 720] * 1.15)); return go > 0.004;
  });
  return c;
}

/* ================= what goes from hand to hand ================= */
const inApp = (ctx, el) => { const a = ctx.app.getBoundingClientRect(), b = el.getBoundingClientRect(); return { x: b.left - a.left + b.width / 2, y: b.top - a.top + b.height / 2 }; };
/** You give her something: a grain of light goes from what you pressed to her. It holds nothing up. */
export function handOver(ctx, from, mood = 'ask') {
  const s = ctx.fairy.state(); if (ctx.still() || !s) return; const a = inApp(ctx, from), dot = h('i.grain', { 'data-mood': mood, 'aria-hidden': 'true' }); ctx.app.append(dot); const mx = (a.x + s.x) / 2, my = Math.min(a.y, s.y) - 26;
  dot.animate([{ transform: `translate(${a.x}px, ${a.y}px) scale(1.5)` }, { transform: `translate(${mx}px, ${my}px)` }, { transform: `translate(${s.x}px, ${s.y}px) scale(.4)` }], { duration: 340, easing: 'cubic-bezier(.4,0,.5,1)' }).finished.catch(() => {}).then(() => dot.remove());
}
/** She carries a slip with words to a place: call it after ctx.seat(). done() when she has landed, or at once when nothing may move. */
export function carry(ctx, text, done) {
  if (ctx.still() || !ctx.fairy.state()) return done(); const slip = h('span.carried', { 'aria-hidden': 'true' }, text); let flew = false, over = false; ctx.app.append(slip);
  const end = () => { if (over) return; over = true; slip.remove(); done(); }; ctx.onLeave(() => { over = true; slip.remove(); });
  frames(ctx, (t) => { const s = ctx.fairy.state(); if (over) return false; if (!s || t > 2.2) return end(), false; slip.style.transform = `translate(${s.x}px, ${s.y + 13}px) translate(-50%, 0)`; if (s.mode === 'fly') flew = true; else if (flew && s.mode === 'sit') return end(), false; });
}

/* ================= people, tags and type as chips: the same on the stage and on the add page ================= */
/** picker({ label, known, value, max, onChange, placeholder }): chips you switch on and off, and a field that opens from "Add a name". value is an array; it is changed in place. */
export function picker({ label, known, value, onChange, add = 'Add a name', say = 'Name', hideLabel }) {
  const el = h('div.picker', { role: 'group', 'aria-label': label }), row = h('div.row'), names = [...known]; let typing = false;
  const has = (n) => value.some((v) => v.toLowerCase() === n.toLowerCase());
  const paint = (focus) => {
    for (const v of value) if (!names.some((n) => n.toLowerCase() === v.toLowerCase())) names.push(v);
    const input = typing && field({ label: say, hideLabel: true, placeholder: say, cls: 'picker-field', onEnter: (v) => take(v, true), end: button({ label: 'Add', onClick: () => take(input.control.value, true) }) });
    if (input) { input.control.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); typing = false; paint('+'); } }); input.addEventListener('focusout', (e) => { if (!input.contains(e.relatedTarget) && typing && input.isConnected) { typing = false; take(input.control.value); } }); }
    fill(row, names.map((n) => { const c = chip({ label: n, selected: has(n), onClick: () => { const i = value.findIndex((v) => v.toLowerCase() === n.toLowerCase()); i < 0 ? value.push(n) : value.splice(i, 1); onChange?.(value); paint(n); } }); c.dataset.n = n; return c; }), input || h('button.chip.plus', { onclick: () => { typing = true; paint(); } }, icon('plus', 16), h('span', add)));
    if (typing) row.querySelector('input')?.focus(); else if (focus) (focus === '+' ? row.lastChild : [...row.children].find((c) => c.dataset.n === focus))?.focus({ preventScroll: true });
  };
  const take = (text, again) => { const n = text.trim().slice(0, 50); if (n && !has(n)) { value.push(names.find((x) => x.toLowerCase() === n.toLowerCase()) ?? n); onChange?.(value); } typing = Boolean(again && n); paint(again ? '+' : null); };
  if (!hideLabel) el.append(h('h3', label)); el.append(row); paint(); return el;
}
export const topPeople = (store, n = 6) => [...store.people].sort((a, b) => b.count - a.count).slice(0, n).map((p) => p.name);
export const topTags = (store, n = 5) => [...store.tags].sort((a, b) => b.count - a.count).slice(0, n).map((t) => t.name);
/** A new name or tag is known from now on. */
export function know(store, list, values) { for (const v of values) if (!store[list].some((x) => x.name.toLowerCase() === v.toLowerCase())) store[list].push({ name: v, count: 1 }); }

/* ================= voices and questions belong to one recording ================= */
const fresh = (o) => JSON.parse(JSON.stringify(o));
export function voicesOf(store, rec, again) {
  if (rec.id === 'who' && rec.state === 'AwaitingSpeakers' && !again) return store.voices; if (again) rec.voices = null;
  return (rec.voices ??= fresh(store.voices).map((v, i) => ({ ...v, name: rec.state === 'AwaitingSpeakers' ? null : rec.people[i] ?? null })));
}
export const questionsOf = (store, rec, again) => { if (again) for (const q of store.questions) q.answer = null; return rec.id === 'ask' ? store.questions : (rec.questions ??= fresh(store.questions).map((q) => ({ ...q, answer: null }))); };
export const UNKNOWN = 'unknown';
export const said = (a) => a === UNKNOWN ? 'I don’t know' : a;
