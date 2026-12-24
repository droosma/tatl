// Sign in: the show, on the night sky in both themes. Also the night itself (sky and fairy), which No access uses too.
import { h, svg, button, icon, avatar, perch, voice } from '../kit.js';

/* ================= the night ================= */
const rnd = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** The sky behind these two screens: stars that keep 26 px from every word and button, and two hills against the last light. Drawn once per size. */
function sky(root) {
  const c = h('canvas.night-sky', { 'aria-hidden': 'true' }), g = c.getContext('2d'); root.prepend(c); let queued = 0;
  const draw = () => {
    const w = root.clientWidth, H = root.clientHeight, d = Math.min(devicePixelRatio || 1, 2); if (!w || !H) return;
    c.width = w * d; c.height = H * d; g.setTransform(d, 0, 0, d, 0, 0);
    const o = root.getBoundingClientRect(), no = [], range = document.createRange(), add = (b, m) => b.width && no.push([b.left - o.left - m, b.top - o.top - m, b.right - o.left + m, b.bottom - o.top + m]);
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n; (n = walk.nextNode());) if (n.data.trim()) { range.selectNodeContents(n); for (const b of range.getClientRects()) add(b, 26); }
    for (const e of root.querySelectorAll('button, [data-lit]')) add(e.getBoundingClientRect(), 22);
    const r = rnd(1998), hill = (x, k) => { const u = x / Math.max(w, 700); return k ? H - 20 - Math.min(H, 900) * 0.085 * (0.5 + 0.5 * Math.cos((u - 0.16) * 4.4)) - 3 * Math.sin(u * 23) : H - 34 - Math.min(H, 900) * 0.12 * (0.5 + 0.5 * Math.cos((u - 0.74) * 5.2)) - 4 * Math.sin(u * 17 + 1); };
    for (let i = 0, n = Math.round(w * H / 6200); i < n; i++) {
      const x = r() * w, y = r() ** 1.35 * H * 0.9, b = r(), size = b > 0.95 ? 1.5 : b > 0.72 ? 1 : 0.65, t = r(), a = (0.38 + 0.62 * r()) * (1 - 0.62 * y / H), k = t > 0.88 ? '255,214,140' : t > 0.5 ? '205,200,255' : '244,242,255';
      if (y > hill(x, 0) - 20 || no.some((q) => x > q[0] && x < q[2] && y > q[1] && y < q[3])) continue;
      if (size > 1.2) { const f = g.createRadialGradient(x, y, 0, x, y, 10); f.addColorStop(0, `rgba(${k},${a * 0.34})`); f.addColorStop(1, `rgba(${k},0)`); g.fillStyle = f; g.fillRect(x - 10, y - 10, 20, 20); }
      g.fillStyle = `rgba(${k},${a})`; g.beginPath(); g.arc(x, y, size, 0, 7); g.fill();
    }
    for (const [k, top, low] of [[0, '#221D54', '#19163F'], [1, '#17143A', '#0E0C26']]) {
      g.beginPath(); g.moveTo(0, H); for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, hill(x, k)); g.lineTo(w, H); g.closePath();
      const f = g.createLinearGradient(0, H - 130, 0, H); f.addColorStop(0, top); f.addColorStop(1, low); g.fillStyle = f; g.fill();
      g.beginPath(); for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, hill(x, k)); g.strokeStyle = k ? 'rgba(170,158,255,.10)' : 'rgba(170,158,255,.20)'; g.lineWidth = 1; g.stroke();
    }
  };
  const eye = new ResizeObserver(() => { cancelAnimationFrame(queued); queued = requestAnimationFrame(draw); }); eye.observe(root); return () => { eye.disconnect(); cancelAnimationFrame(queued); };
}

/** Makes this screen night, whatever the theme is, and gives a fairy in her night colors.
 *  The app tells its own fairy the theme of the product, so on paper she would be drawn as pigment on a dark sky. She waits here unseen on the same seat, and flies on from there when you leave: you see one.
 *  from: where she starts, in the stage. Gives { her: a promise of the fairy or null, seat(perch, mood) }. */
export function night(root, ctx, { size = 56, mood = 'ask', from } = {}) {
  const { app } = ctx; app.dataset.theme = 'dark'; app.toggleAttribute('data-night', true); const noSky = sky(root); let dead = false, fairy = null;
  const her = (async () => {
    const make = (await import('../fairy.js')).createFairy; if (dead) return null;
    const old = new Set(app.children); // a fairy starts in the middle of her stage: this moves that middle to where she must start
    if (from) for (const [k, v] of [['clientWidth', from.x * 2], ['clientHeight', from.y / 0.4]]) Object.defineProperty(app, k, { value: v, configurable: true });
    try { fairy = make(app, { size, mood, theme: 'dark', still: ctx.still() }); } finally { delete app.clientWidth; delete app.clientHeight; }
    for (const c of app.children) if (c.tagName === 'CANVAS' && !old.has(c)) c.classList.add('of-night'); return fairy;
  })().catch((e) => { console.error(e); return null; });
  ctx.onLeave(() => { dead = true; noSky(); fairy?.destroy(); app.removeAttribute('data-night'); }); // route() has put the theme of the product back before this runs
  return { her, seat: (p, m) => ctx.seat(p, m, { size }) };
}

/* ================= the show ================= */
const words = (text) => text.split(' ').flatMap((w, i) => [i ? ' ' : '', h('span.w', w)]);
const said = (name, text) => h('div.said', h('p.said-who', avatar(name, 28), name), h('p.said-line', words(text)));
const told = (label, text) => h('p.told-line', svg('svg', { viewBox: '0 0 20 20', width: 20, height: 20, class: 'icon tick', 'aria-hidden': 'true' }, svg('path', { d: 'M4 10.6l4 4 8-9', pathLength: 1 })), h('strong.w', label), h('span', words(text)));
let leftAt = -1e9;

export default {
  route: 'signin', title: 'Sign in', area: 'Account', layout: 'bare',
  render(root, ctx) {
    const again = performance.now() - leftAt < 60, phone = ctx.size() === 'phone', size = phone ? 52 : 60; // the same screen drawn again (another size or theme): no second show
    const seat = perch(size), go = button({ label: 'Sign in with GitHub', icon: 'github', kind: 'primary', large: true, cls: 'gate-btn', onClick: () => { go.querySelector('span').textContent = 'Going to GitHub'; her?.act('nod'); ctx.later(() => ctx.go('home'), 650); } });
    const lines = [said('Mara', 'So we move it to Thursday?'), said('Bram', 'Thursday works. I’ll tell the team.')], notes = [told('Decided', 'It moves to Thursday.'), told('To do', 'Bram tells the team.')];
    const example = h('figure.example', h('figcaption.meta', 'An example of what I do'), lines, h('div.told', { 'data-lit': '' }, notes));
    root.append(h('div.gate', h('div.gate-text', h('p.gate-brand', 'Tatl'), h('h1', 'I heard everything.'), voice('Sign in, and I tell you who said what.', true)), h('div.gate-go', seat, go), example));

    const all = [...example.querySelectorAll('.w')], light = (list) => { for (const w of list) w.classList.add('lit'); }, end = () => { light(all); for (const n of notes) n.classList.add('ticked'); };
    const A = ctx.app, n = night(root, ctx, { size, mood: again || ctx.still() ? 'ask' : 'listen', from: again || ctx.still() ? null : { x: A.clientWidth * (phone ? 1 : 0.62), y: -size } }); let her = null, over = false;
    ctx.onLeave(() => { leftAt = performance.now(); over = true; }); n.seat(seat, 'ask');
    const land = () => { if (over) return; over = true; end(); her?.setMood('ask'); her?.moveTo(seat.querySelector('.edge')); };
    if (again || ctx.still()) { end(); n.her.then((f) => { her = f; f?.moveTo(seat.querySelector('.edge')); }); return; }
    for (const e of ['pointerenter', 'focus', 'click']) go.addEventListener(e, land); // the button never waits for the show
    n.her.then((f) => { her = f; if (!f || over) return land(); ctx.later(() => play(f), 260); });

    /** She flies over the words in reading order. A word gets its light when she is above it, so the text and she are one thing. */
    function play(f) {
      const box = (e) => { const a = A.getBoundingClientRect(), b = e.getBoundingClientRect(); return { l: b.left - a.left, r: b.right - a.left, t: b.top - a.top, b: b.bottom - a.top }; };
      const above = (el, ws, mood, lift, tick) => { const b = box(el), a = box(ws[0]), z = box(ws.at(-1)); return [{ x: Math.max(size * 0.7, a.l - size * 0.3), y: b.t - lift, mood }, { x: Math.min(A.clientWidth - size * 0.7, z.r + size * 0.35), y: b.t - lift, ws, tick }]; };
      const L = lines.map((l) => l.querySelector('.said-line')), W = (e) => [...e.querySelectorAll('.w')], card = box(example.querySelector('.told')), mid = { x: (card.l + card.r) / 2 + size, y: card.t - size * 0.2 };
      const way = [...above(L[0], W(L[0]), 'listen', size * 0.3), ...above(L[1], W(L[1]), 'listen', size * 0.3),
        { x: mid.x + size * 0.4, y: card.b - size * 0.2, mood: 'think' }, { x: card.l - size * 0.1, y: card.b - size * 0.6 }, // around the note once, from the right
        { x: card.l + size * 0.7, y: card.t - size * 0.1, mood: 'done' }, { x: card.r - size * 0.6, y: card.t - size * 0.15, ws: notes.flatMap(W), tick: notes }];
      let i = -1, since = 0, from = 0;
      const next = () => { const s = way[++i]; if (!s) return ctx.later(land, 260); since = performance.now(); from = f.state().x; if (s.mood) f.setMood(s.mood); f.moveTo({ x: s.x, y: s.y }, { perch: false }); };
      const watch = (now) => {
        if (over) return; const s = way[i], p = f.state(), gone = now - since; if (!s) return;
        if (s.ws) { for (const w of s.ws) { const b = box(w); if ((b.l + b.r) / 2 < p.x + size * 0.1) w.classList.add('lit'); } for (const t of s.tick ?? []) if (p.x > card.l + (t === notes[0] ? 40 : 120)) t.classList.add('ticked'); }
        if (Math.hypot(p.x - s.x, p.y - s.y) < size * (s.ws ? 0.35 : 0.75) || gone > 1300) { if (s.ws) light(s.ws); next(); } requestAnimationFrame(watch);
      };
      next(); requestAnimationFrame(watch);
    }
  },
};
