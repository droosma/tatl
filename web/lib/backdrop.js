// The ground under every page: a night sky with a few quiet stars, or warm paper with a fine grain.
// One fixed canvas behind the page. It draws again after a resize, a change of theme or content that changes size. It never moves.
// No star comes within 24 px of text, a control or a column that scrolls: draw() looks where they are at that time.

/** The gradient of the ground from top to bottom: [place, color]. tokens.test.js checks the contrast of the ink on it. */
export const SKY = {
  dark: [[0, '#0A0918'], [0.38, '#110F28'], [0.72, '#1A1741'], [1, '#262160']],
  light: [[0, '#F7F0E2'], [0.5, '#F2EADA'], [1, '#EBE1CE']],
};
/** The warm shade at the bottom right of the paper, at its strongest: [r, g, b, alpha]. */
export const SHADE = [176, 124, 62, 0.13];
const CLEAR = 24;

/** A small seeded random generator (mulberry32). */
const rnd = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** The stars of a sky of w x h. The same size and seed give the same stars. `excluded`: [left, top, right, bottom]. */
export function starList(w, h, excluded = [], seed = 2026) {
  const r = rnd(seed), stars = [];
  for (let i = 0, n = Math.round((w * h) / 4200); i < n; i++) {
    const x = r() * w, y = r() ** 1.6 * h, big = r(), tone = r(), a = (0.4 + 0.6 * r()) * (1 - (0.5 * y) / h);
    if (excluded.some(([left, top, right, bottom]) => x >= left && x <= right && y >= top && y <= bottom)) continue;
    stars.push({ x, y, a, size: big > 0.94 ? 1.35 : big > 0.7 ? 0.95 : 0.6, color: tone > 0.86 ? '255,214,140' : tone > 0.5 ? '205,200,255' : '244,242,255' });
  }
  return stars;
}

/**
 * The boxes with no star: each [left, top, right, bottom] of `rects` and 24 px around it.
 * A page that scrolls is one column that scrolls: it has no star over its whole height h.
 */
export function keepOut(rects, h, scrolls) {
  const boxes = rects.map(([left, top, right, bottom]) => [left - CLEAR, top - CLEAR, right + CLEAR, bottom + CLEAR]);
  if (scrolls && boxes.length) boxes.push([Math.min(...boxes.map((b) => b[0])), 0, Math.max(...boxes.map((b) => b[2])), h]);
  return boxes;
}

/** Where the text, the controls and the columns of the page are now. The header has its own strip. */
function taken(host) {
  const rects = [], range = document.createRange();
  const shown = (e) => !e.closest('.vh') && e.checkVisibility({ visibilityProperty: true });
  const add = (r) => { if (r.width && r.height) rects.push([r.left, r.top, r.right, r.bottom].map(Math.round)); };
  for (const part of host.querySelectorAll(':scope > :not(.top, .backdrop, script, template)')) {
    const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      if (!n.data.trim() || !shown(n.parentElement)) continue;
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) add(r);
    }
    const things = 'a, button, input, select, textarea, summary, label, audio, img, .pane, .home-list, .set-nav, .set-sheet';
    for (const e of [part, ...part.querySelectorAll(things)]) if (e.matches(things) && shown(e)) add(e.getBoundingClientRect());
  }
  return rects;
}

/** A page calls this when its content is there, so that the ground looks again where the stars may be. */
export const groundLoaded = () => dispatchEvent(new Event('tatl-loaded'));

/** The width of a scroll bar that takes room, for the width of the page (app.css). */
function measureScrollbar() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;width:99px;height:99px;overflow:scroll';
  document.documentElement.append(probe);
  document.documentElement.style.setProperty('--sbw', `${probe.offsetWidth - probe.clientWidth}px`);
  probe.remove();
}

const tiles = {};
/** A tile of noise. On paper: soft clouds of fibre. At night: fine dither, so that the gradients do not band. */
function grain(dark) {
  if (tiles[dark]) return tiles[dark];
  const n = 256, c = document.createElement('canvas'), g = c.getContext('2d'), r = rnd(dark ? 7 : 11);
  c.width = c.height = n;
  const d = g.createImageData(n, n);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = r(), k = dark || v > 0.5 ? 255 : 96;
    d.data.set([k, dark ? 250 : k * 0.86, dark ? 255 : k * 0.62, (dark ? 6 : 13) * Math.abs(v - 0.5) * 2], i);
  }
  g.putImageData(d, 0, 0);
  for (let i = 0; !dark && i < 26; i++) { // fibres: short hairs, some light and some dark
    const x = r() * n, y = r() * n, a = r() * 6.3, l = 5 + r() * 12;
    g.strokeStyle = r() < 0.55 ? 'rgba(120,92,44,.035)' : 'rgba(255,255,250,.13)';
    g.lineWidth = 0.5 + r() * 0.4;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + r() * 4 - 2, y + Math.sin(a) * l * 0.5 + r() * 4 - 2, x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
  return (tiles[dark] = c);
}

/** The height of the two hills of the night horizon at x: 0 the far one, 1 the near one. */
function hill(x, near, w, h) {
  const u = x / Math.max(w, 700), tall = Math.min(h, 900);
  return near ? h - 20 - tall * 0.085 * (0.5 + 0.5 * Math.cos((u - 0.16) * 4.4)) - 3 * Math.sin(u * 23)
    : h - 34 - tall * 0.12 * (0.5 + 0.5 * Math.cos((u - 0.74) * 5.2)) - 4 * Math.sin(u * 17 + 1);
}

/** Two hills against the last light, each with a fine line on its ridge. */
function hills(g, w, h) {
  for (const [near, top, low, line] of [[0, '#221D54', '#19163F', 0.2], [1, '#17143A', '#0E0C26', 0.1]]) {
    const ridge = () => { for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, hill(x, near, w, h)); };
    const fill = g.createLinearGradient(0, h - 130, 0, h);
    fill.addColorStop(0, top);
    fill.addColorStop(1, low);
    g.fillStyle = fill;
    g.beginPath();
    g.moveTo(0, h);
    ridge();
    g.lineTo(w, h);
    g.fill();
    g.strokeStyle = `rgba(170,158,255,${line})`;
    g.lineWidth = 1;
    g.beginPath();
    ridge();
    g.stroke();
  }
}

/** A soft round light, flattened by sy. */
function glow(g, x, y, r, sy, stops) {
  g.save();
  g.translate(x, y);
  g.scale(1, sy);
  const f = g.createRadialGradient(0, 0, 0, 0, 0, r);
  stops.forEach((s, i) => f.addColorStop(i / (stops.length - 1), s));
  g.fillStyle = f;
  g.fillRect(-r, -r, 2 * r, 2 * r);
  g.restore();
}

function paint(canvas, w, h, ratio, dark, excluded, horizon) {
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const g = canvas.getContext('2d'), big = Math.max(w, h);
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  const base = g.createLinearGradient(0, 0, 0, h);
  for (const [place, color] of SKY[dark ? 'dark' : 'light']) base.addColorStop(place, color);
  g.fillStyle = base;
  g.fillRect(0, 0, w, h);
  if (dark) {
    glow(g, w * 0.8, h * 0.02, big * 0.5, 0.7, ['rgba(92,70,178,.30)', 'rgba(76,60,160,.11)', 'rgba(70,56,150,0)']); // a far cloud of light
    glow(g, w * 0.12, h * 0.78, big * 0.46, 0.62, ['rgba(54,74,170,.24)', 'rgba(50,66,150,.08)', 'rgba(50,66,150,0)']);
    for (const { x, y, a, size, color } of starList(w, h, excluded)) {
      if (horizon && y > hill(x, 0, w, h) - 20) continue;
      if (size > 1) { // the few large stars have a halo
        const f = g.createRadialGradient(x, y, 0, x, y, 8);
        f.addColorStop(0, `rgba(${color},${a * 0.32})`);
        f.addColorStop(1, `rgba(${color},0)`);
        g.fillStyle = f;
        g.fillRect(x - 8, y - 8, 16, 16);
      }
      g.fillStyle = `rgba(${color},${a})`;
      g.beginPath();
      g.arc(x, y, size, 0, 7);
      g.fill();
    }
    if (horizon) hills(g, w, h);
  } else {
    glow(g, w * 0.1, -h * 0.05, big * 0.55, 0.62, ['rgba(255,226,158,.62)', 'rgba(255,232,180,.22)', 'rgba(255,236,190,0)']); // warm light from the top left
    glow(g, w * 1.02, h * 1.02, big * 0.5, 0.7, [`rgba(${SHADE})`, 'rgba(176,124,62,.045)', 'rgba(176,124,62,0)']); // the shade is warm too
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = g.createPattern(grain(dark), 'repeat');
  g.fillRect(0, 0, canvas.width, canvas.height);
}

/** night: the night sky with a horizon in both themes, for the sign-in and no access views. */
export function backdrop(host = document.body, { night = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'backdrop';
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  const header = host.querySelector(':scope > .top');
  const theme = matchMedia('(prefers-color-scheme: dark)');
  let drawn = '', draws = 0;

  /** Where no star may be. The whole strip of the header: its parts load late, so their places do not count. */
  const excluded = (w, h) => [
    ...(header?.offsetHeight ? [[0, 0, w, header.offsetHeight + CLEAR]] : []),
    ...keepOut(taken(host), h, document.documentElement.scrollHeight > innerHeight),
  ];

  function draw(force = true) {
    measureScrollbar();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return; // the page is still hidden: the observer calls again when it shows
    const ratio = Math.min(devicePixelRatio || 1, 2), dark = night || theme.matches, boxes = dark ? excluded(w, h) : [];
    const key = JSON.stringify([w, h, ratio, dark, boxes]);
    if (!force && key === drawn) return;
    drawn = key;
    paint(canvas, w, h, ratio, dark, boxes, night);
    canvas.dataset.draws = ++draws;
  }

  const changed = () => draw(false);
  const sizes = new ResizeObserver(changed);
  sizes.observe(canvas);
  theme.addEventListener('change', changed);
  // The page has its content, or content grows or shrinks later (another tab, new rows): look once it has settled.
  let later;
  const loaded = () => { clearTimeout(later); later = setTimeout(changed, 100); };
  addEventListener('tatl-loaded', loaded);
  const content = new ResizeObserver(loaded);
  for (const e of host.querySelectorAll(':scope > :not(.top, .backdrop, script, template), .set-sheet > *, #recordings')) content.observe(e);

  // The sticky bars are clear at rest, so that they draw no box on the ground. They fill when something scrolls under them.
  const mark = (e, top) => e.toggleAttribute('data-scrolled', top > 0);
  const scrolled = ({ target }) => (target === document ? mark(host, scrollY) : mark(target, target.scrollTop));
  addEventListener('scroll', scrolled, { capture: true, passive: true });
  mark(host, scrollY);

  return {
    draw: () => draw(),
    destroy() {
      sizes.disconnect();
      content.disconnect();
      clearTimeout(later);
      theme.removeEventListener('change', changed);
      removeEventListener('tatl-loaded', loaded);
      removeEventListener('scroll', scrolled, { capture: true });
      canvas.remove();
    },
  };
}
