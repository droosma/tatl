import { backdrop, groundLoaded } from './backdrop.js';

// Which view the home page shows. 'app' is the normal page; 'signin' and 'denied' replace it whole.
export const viewForSession = (state) => ({ login: 'signin', denied: 'denied' })[state] ?? 'app';
export const viewForList = (status) => ({ 401: 'signin', 403: 'denied' })[status] ?? 'app';

// The page starts with data-view="wait": nothing shows until the first answer (see css/signin.css).
// 'slow' is a wait that takes long: only the top bar with the files on this device and one neutral line.
export function showView(view, doc = document) {
  if (view === 'app') delete doc.body.dataset.view; else doc.body.dataset.view = view;
  doc.getElementById('gate').hidden = view === 'app' || view === 'slow';
  doc.getElementById('signin').hidden = view !== 'signin';
  doc.getElementById('noAccess').hidden = view !== 'denied';
  if ((view === 'signin' || view === 'denied') && doc.defaultView) stage(view, doc);
}

/* --- the stage of the two views: the night, and she on it --- */
const SHOWN = 'tatl.show'; // the show ran in this tab: a return from GitHub gets no second one
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let staged = null, her = null; // her: a promise of the fairy of these views, or of null

function stage(view, doc) {
  if (staged === view) return;
  staged = view;
  const gate = doc.getElementById('gate');
  backdrop(gate, { night: true });
  her = createHer(gate).catch(() => null);
  const seat = doc.querySelector(`#${view === 'signin' ? 'signin' : 'noAccess'} .gate-seat`);
  if (view === 'signin') show(gate, seat);
  else her.then((f) => f?.sit(seat, moodOf(doc)));
}

/** She on two canvases over the whole gate. Her frame loop runs only while she moves. */
async function createHer(gate) {
  const [{ createMotion }, { drawBody, POSE, lightAt, mixLight }] = await Promise.all([import('./light-flight.js'), import('./light-body.js')]);
  const size = innerWidth < 700 ? 52 : 60;
  const [glow, body] = ['gate-glow', 'gate-fairy'].map((name) => {
    const c = gate.ownerDocument.createElement('canvas');
    c.className = name;
    c.setAttribute('aria-hidden', 'true');
    gate.append(c);
    return c;
  });
  let motion = null, seat = null, mood = 'ask', colors = lightAt(mood, true), from = colors, mixed = 1, raf = 0, last = 0, watch = null;

  const box = () => ({ x0: -size, y0: -3 * size, x1: gate.clientWidth + size, y1: gate.clientHeight + size });
  const boxOf = (el) => {
    const a = gate.getBoundingClientRect(), b = el.getBoundingClientRect();
    return { l: b.left - a.left, r: b.right - a.left, t: b.top - a.top, b: b.bottom - a.top };
  };
  const edge = () => { const b = boxOf(seat); return { x: (b.l + b.r) / 2, y: b.b - 1 }; };

  function paint(state) {
    const [g, lit] = [[body, Math.min(devicePixelRatio || 1, 2)], [glow, 0.5]].map(([c, k]) => {
      const w = Math.ceil(gate.clientWidth * k), h = Math.ceil(gate.clientHeight * k);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      const context = c.getContext('2d');
      context.setTransform(k, 0, 0, k, 0, 0);
      context.clearRect(0, 0, gate.clientWidth, gate.clientHeight);
      return context;
    });
    drawBody(g, lit, { ...state, size, light: colors, dark: true });
  }

  function frame(now) {
    raf = 0;
    const dt = last ? Math.min(Math.max((now - last) / 1000, 0.001), 0.05) : 1 / 60;
    last = now;
    mixed = Math.min(1, mixed + dt / 0.45);
    colors = mixLight(from, lightAt(mood, true), mixed);
    const state = motion.step(dt);
    paint(state);
    watch?.(state, now);
    if (state.resting && mixed === 1 && !watch) last = 0;
    else raf ||= requestAnimationFrame(frame);
  }
  const wake = () => { if (!still()) raf ||= requestAnimationFrame(frame); };

  function setMood(next) {
    if (next === mood) return;
    mood = next;
    from = colors;
    mixed = 0;
    motion?.setPose(POSE[mood]);
  }

  /** To a point of the gate. The first time, and under reduced motion, she is there without a flight. */
  function to(point, next = mood) {
    setMood(next);
    if (!motion || still()) {
      motion = createMotion({ seed: 7, size, box: box() });
      motion.setPose(POSE[mood]);
      from = colors = lightAt(mood, true);
      mixed = 1;
      motion.goTo(point);
      paint(motion.step(0));
    } else motion.goTo(point);
    wake();
  }

  // The page moved under her seat: she rides along.
  const follow = () => {
    if (!motion) return;
    motion.resize(box(), size);
    if (seat) motion.ride(edge());
    paint(motion.step(0));
    wake();
  };
  new ResizeObserver(follow).observe(gate);
  gate.ownerDocument.fonts.ready.then(follow);

  return {
    size,
    boxOf,
    to(point, next) { seat = null; to(point, next); },
    sit(el, next) { seat = el; to(edge(), next); },
    act(name) { if (!still()) { motion?.gesture(name); wake(); } },
    /** fn(state, now) runs on each frame until watch(null). */
    watch(fn) { watch = fn; wake(); },
  };
}

/** Puts each word of the example in its own span, so that it can get its light when she passes. */
function words(element) {
  const doc = element.ownerDocument;
  element.replaceChildren(...element.textContent.trim().split(' ').flatMap((word, i) => {
    const span = doc.createElement('span');
    span.className = 'w';
    span.textContent = word;
    return i ? [' ', span] : [span];
  }));
  return [...element.children];
}

/**
 * The show, about 4 s: she comes in once, passes the two lines of the example, "Decided" and "To do" light up,
 * and she lands at the button. The text and the button work from the first frame; a touch of the button ends it.
 */
function show(gate, seat) {
  const doc = gate.ownerDocument, $ = (selector) => [...doc.querySelectorAll(`#signin ${selector}`)];
  const lines = $('.example-said').map((e) => ({ el: e, words: words(e) }));
  const notes = $('.example-told p').map((p) => ({ el: p, words: [p.querySelector('strong'), ...words(p.querySelector('.example-note'))] }));
  notes.forEach((n) => n.words[0].classList.add('w'));
  const light = (list) => list.forEach((w) => w.classList.add('lit'));
  let over = false;
  const end = () => {
    over = true;
    light([...lines, ...notes].flatMap((x) => x.words));
    notes.forEach((n) => n.el.classList.add('ticked'));
    gate.dataset.show = 'done';
  };
  let ran = false;
  try { ran = !!sessionStorage.getItem(SHOWN); sessionStorage.setItem(SHOWN, '1'); } catch { /* no storage: the show runs again */ }
  if (ran || still()) {
    end();
    her.then((f) => f?.sit(seat, 'ask'));
    return;
  }
  gate.dataset.show = 'run';
  const land = () => {
    if (over) return;
    end();
    her.then((f) => { f?.watch(null); f?.sit(seat, 'ask'); });
  };
  const button = doc.querySelector('#signin .gate-button');
  for (const event of ['pointerenter', 'pointerdown', 'focus']) button.addEventListener(event, land);
  setTimeout(land, 6000); // the last guard: a slow device still gets all the light
  her.then((f) => (f && !over ? play(f, lines, notes, land) : land()));
}

/** She flies over the words in reading order. A word gets its light when she is above it. */
function play(f, lines, notes, land) {
  const { size, boxOf } = f, width = document.getElementById('gate').clientWidth;
  const clamp = (x) => Math.min(Math.max(x, size * 0.7), width - size * 0.7);
  const above = (list, mood) => {
    const all = list.flatMap((x) => x.words), a = boxOf(all[0]), z = boxOf(all.at(-1)), top = Math.min(a.t, z.t) - size * 0.5;
    return [{ x: clamp(a.l - size * 0.3), y: top, mood }, { x: clamp(Math.max(...all.map((w) => boxOf(w).r)) + size * 0.35), y: top, words: all }];
  };
  const [first, last] = [notes[0], notes.at(-1)].map((n) => boxOf(n.el));
  const way = [
    ...above([lines[0]], 'listen'),
    ...above([lines[1]], 'listen'),
    { x: clamp(first.l + size * 0.4), y: first.t - size * 0.2, mood: 'done' },
    { x: clamp(last.r - size), y: first.t - size * 0.2, words: notes.flatMap((n) => n.words) },
  ];
  let i = -1, since = 0;
  const next = (now) => {
    const step = way[++i];
    if (!step) return land();
    since = now;
    f.to({ x: step.x, y: step.y }, step.mood);
  };
  f.to({ x: width * 0.7, y: -size }, 'listen'); // where she comes from
  next(performance.now());
  f.watch((state, now) => {
    const step = way[i];
    if (!step) return;
    const passed = step.words?.filter((w) => { const b = boxOf(w); return (b.l + b.r) / 2 < state.x + size * 0.1; }) ?? [];
    passed.forEach((w) => { w.classList.add('lit'); notes.find((n) => n.words[0] === w)?.el.classList.add('ticked'); });
    if (Math.hypot(state.x - step.x, state.y - step.y) < size * (step.words ? 0.5 : 0.8) || now - since > 900) {
      step.words?.forEach((w) => w.classList.add('lit'));
      next(now);
    }
  });
}

const ACCESS = '/api/access-request';

/* --- no access --- */
const MOOD = { none: 'ask', asked: 'sleep', blocked: 'rest' }; // silver while she waits
const moodOf = (doc) => MOOD[doc.getElementById('noAccess').dataset.state] ?? 'ask';

let putDown = () => {}; // ends the flight with the note

/** She takes the note over the top edge of the page and comes back without it, to wait. */
async function carry(doc) {
  const f = await her;
  if (!f) return;
  const seat = doc.querySelector('#noAccess .gate-seat');
  if (still()) return f.sit(seat, moodOf(doc));
  const gate = doc.getElementById('gate');
  const note = new DOMParser().parseFromString('<svg xmlns="http://www.w3.org/2000/svg" class="gate-note" viewBox="0 0 34 24" width="34" height="24" aria-hidden="true"><rect class="paper" x="1" y="1" width="32" height="22" rx="3.5"/><path class="fold" d="M2.5 3.5 17 14 31.5 3.5"/><circle class="seal" cx="17" cy="14.5" r="3.4"/></svg>', 'image/svg+xml').documentElement;
  gate.append(note);
  f.watch((state) => { note.style.transform = `translate(${state.x - 17}px, ${state.y + f.size * 0.22}px)`; });
  f.to({ x: gate.clientWidth * 0.68, y: -2 * f.size }, 'ask');
  const timer = setTimeout(() => { putDown(); f.sit(seat, moodOf(doc)); }, 1500);
  putDown = () => { clearTimeout(timer); note.remove(); f.watch(null); putDown = () => {}; };
}

// The no access view: asks for access for the person of the login. The button shows only after the first answer,
// so that it does not flash for a person who asked earlier or who is blocked.
export async function startAccessRequest(doc = document, fetchFn = fetch) {
  const $ = (id) => doc.getElementById(id);
  const button = $('askAccess'), retry = $('tryAgain');
  // her: null outside a page. A new seat ends the flight with the note.
  const sit = (name) => her?.then((f) => { putDown(); f?.sit(doc.querySelector('#noAccess .gate-seat'), name); });
  // The requests of a press. After a 401 the session has ended: the page loads again, its start shows the
  // sign-in view, and no caller goes on.
  const send = async (url, init) => {
    const response = await fetchFn(url, init).catch(() => null);
    if (response?.status !== 401) return response;
    doc.defaultView?.location.reload();
    return new Promise(() => {});
  };
  // 'none', 'asked' or 'blocked'
  const show = (state) => {
    $('noAccess').dataset.state = state;
    button.hidden = state !== 'none';
    retry.hidden = state !== 'asked';
    $('noAccessText').hidden = state === 'asked';
    $('noAccessAsked').hidden = state !== 'asked';
    $('noAccessTitle').textContent = state === 'asked' ? 'I asked' : 'You are not on the list yet';
    if (doc.defaultView) groundLoaded(); // the words moved: the stars look again
  };
  let busy = false;
  button.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    $('askError').hidden = true;
    const response = await send(ACCESS, { method: 'POST' });
    busy = false;
    // 409: added meanwhile, so Try again lets the person in. 403: blocked.
    if (response?.ok || response?.status === 409) { show('asked'); $('noAccessTitle').focus(); carry(doc); }
    else if (response?.status === 403) { show('blocked'); sit('rest'); }
    else { $('askError').hidden = false; sit(moodOf(doc)); her?.then((f) => f?.act('shake')); } // the block grew: her seat moved
  });
  const read = async (response) => (response?.ok ? (await response.json().catch(() => null))?.state : undefined);
  retry.addEventListener('click', async () => {
    $('notYet').textContent = '';
    let response = await send('/api/recordings');
    if (response?.ok) return doc.defaultView?.location.reload();
    let state;
    // A 403 does not say why: the request may be blocked meanwhile.
    if (response?.status === 403) {
      response = await send(ACCESS);
      state = await read(response);
    }
    if (state && state !== 'asked') {
      show(state);
      sit(MOOD[state]);
      $('noAccessTitle').focus(); // Try again is gone
      return;
    }
    $('notYet').textContent = state ? 'Not yet. Nobody has answered.' : 'I could not check. Try again.';
    if (doc.defaultView) groundLoaded();
    sit(moodOf(doc));
    her?.then((f) => f?.act('nod'));
  });
  // Without an answer the button shows: a press then tells whether asking works.
  // Not send(): a reload at the start of the page can repeat without end.
  const response = await fetchFn(ACCESS).catch(() => null);
  const state = (await read(response)) ?? 'none';
  show(state);
  sit(MOOD[state]);
}
