// The ground under every page: a night sky with a few quiet stars, or warm paper with a fine grain.
// One fixed canvas behind the page. It draws once, and again after a resize or a change of theme. It never moves.
// No star comes within 24 px of text in the header.

/** The gradient of the ground from top to bottom: [place, color]. tokens.test.js checks the contrast of the ink on it. */
export const SKY = {
  dark: [[0, '#0A0918'], [0.38, '#110F28'], [0.72, '#1A1741'], [1, '#262160']],
  light: [[0, '#F7F0E2'], [0.5, '#F2EADA'], [1, '#EBE1CE']],
};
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

function paint(canvas, w, h, ratio, dark, excluded) {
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
  } else {
    glow(g, w * 0.1, -h * 0.05, big * 0.55, 0.62, ['rgba(255,226,158,.62)', 'rgba(255,232,180,.22)', 'rgba(255,236,190,0)']); // warm light from the top left
    glow(g, w * 1.02, h * 1.02, big * 0.5, 0.7, ['rgba(176,124,62,.13)', 'rgba(176,124,62,.045)', 'rgba(176,124,62,0)']); // the shade is warm too
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = g.createPattern(grain(dark), 'repeat');
  g.fillRect(0, 0, canvas.width, canvas.height);
}

export function backdrop(host = document.body) {
  const canvas = document.createElement('canvas');
  canvas.className = 'backdrop';
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  const header = host.querySelector(':scope > .top');
  const parts = header ? [...header.children].filter((e) => !e.classList.contains('spacer')) : [];
  const theme = matchMedia('(prefers-color-scheme: dark)');
  let drawn = '', draws = 0;

  /** Where no star may be: around each part of the header that holds text, at the place it has before any scroll. */
  function excluded() {
    const scrolled = header && getComputedStyle(header).position !== 'fixed' ? scrollY : 0;
    return parts.map((e) => e.getBoundingClientRect()).filter((b) => b.width && b.height)
      .map((b) => [b.left - CLEAR, b.top + scrolled - CLEAR, b.right + CLEAR, b.bottom + scrolled + CLEAR].map(Math.round));
  }

  function draw(force = true) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return; // the page is still hidden: the observer calls again when it shows
    const ratio = Math.min(devicePixelRatio || 1, 2), boxes = theme.matches ? excluded() : [];
    const key = JSON.stringify([w, h, ratio, theme.matches, boxes]);
    if (!force && key === drawn) return;
    drawn = key;
    paint(canvas, w, h, ratio, theme.matches, boxes);
    canvas.dataset.draws = ++draws;
  }

  const changed = () => draw(false);
  const sizes = new ResizeObserver(changed);
  for (const e of [canvas, ...parts]) sizes.observe(e);
  theme.addEventListener('change', changed);

  // The sticky bars are clear at rest, so that they draw no box on the ground. They fill when something scrolls under them.
  const mark = (e, top) => e.toggleAttribute('data-scrolled', top > 0);
  const scrolled = ({ target }) => (target === document ? mark(host, scrollY) : mark(target, target.scrollTop));
  addEventListener('scroll', scrolled, { capture: true, passive: true });
  mark(host, scrollY);

  return {
    draw: () => draw(),
    destroy() {
      sizes.disconnect();
      theme.removeEventListener('change', changed);
      removeEventListener('scroll', scrolled, { capture: true });
      canvas.remove();
    },
  };
}
