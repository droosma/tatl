// The ground under everything: a night sky with a horizon, or a warm sheet of handmade paper. One canvas, drawn once per size, theme and layout. It never moves.
// No star comes within 24 px of text, a control or a scrolling column: draw() looks where they are.
const rnd = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const grain = {};
/** A tile of noise. On paper: soft clouds of fibre. At night: fine dither, so that the gradients do not band. */
function tile(dark) {
  if (grain[dark]) return grain[dark];
  const n = 256, c = document.createElement('canvas'), g = c.getContext('2d'), d = g.createImageData(n, n), r = rnd(dark ? 7 : 11); c.width = c.height = n;
  for (let i = 0; i < d.data.length; i += 4) { const v = r(), k = dark ? 255 : v > 0.5 ? 255 : 96; d.data[i] = k; d.data[i + 1] = dark ? 250 : k * 0.86; d.data[i + 2] = dark ? 255 : k * 0.62; d.data[i + 3] = (dark ? 6 : 13) * Math.abs(v - 0.5) * 2; }
  g.putImageData(d, 0, 0);
  if (!dark) for (let i = 0; i < 26; i++) { // fibres: short hairs, some light and some dark
    const x = r() * n, y = r() * n, a = r() * 6.3, l = 5 + r() * 12; g.strokeStyle = r() < 0.55 ? 'rgba(120,92,44,.035)' : 'rgba(255,255,250,.13)'; g.lineWidth = 0.5 + r() * 0.4;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + r() * 4 - 2, y + Math.sin(a) * l * 0.5 + r() * 4 - 2, x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
  return (grain[dark] = c);
}

export function createBackdrop(app) {
  const c = document.createElement('canvas'), g = c.getContext('2d'); c.className = 'backdrop'; c.setAttribute('aria-hidden', 'true'); app.prepend(c);
  let timer = 0;
  const glow = (x, y, r, sy, stops) => { g.save(); g.translate(x, y); g.scale(1, sy); const f = g.createRadialGradient(0, 0, 0, 0, 0, r); stops.forEach((s, i) => f.addColorStop(i / (stops.length - 1), s)); g.fillStyle = f; g.fillRect(-r, -r, 2 * r, 2 * r); g.restore(); };
  /** Places where no star may be. */
  function taken() {
    const o = app.getBoundingClientRect(), out = [], add = (b, m) => b.width && out.push([b.left - o.left - m, b.top - o.top - m, b.right - o.left + m, b.bottom - o.top + m]);
    const walk = document.createTreeWalker(app, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let n; (n = walk.nextNode());) if (n.data.trim() && !n.parentElement.closest('[data-scroll]')) { range.selectNodeContents(n); for (const b of range.getClientRects()) add(b, 24); }
    for (const e of app.querySelectorAll('button, a, input, .pane, [data-scroll]:not([data-sky])')) if (!e.parentElement.closest('[data-scroll]:not([data-sky])')) add(e.getBoundingClientRect(), 14);
    return out;
  }
  function draw() {
    const w = app.clientWidth, h = app.clientHeight, d = Math.min(devicePixelRatio || 1, 2), dark = app.dataset.theme === 'dark'; if (!w || !h) return;
    c.width = Math.round(w * d); c.height = Math.round(h * d); g.setTransform(d, 0, 0, d, 0, 0);
    const base = g.createLinearGradient(0, 0, 0, h), big = Math.max(w, h);
    if (dark) {
      for (const [s, k] of [[0, '#0A0918'], [0.38, '#110F28'], [0.72, '#1A1741'], [1, '#262160']]) base.addColorStop(s, k);
      g.fillStyle = base; g.fillRect(0, 0, w, h);
      glow(w * 0.8, h * 0.02, big * 0.5, 0.7, ['rgba(92,70,178,.30)', 'rgba(76,60,160,.11)', 'rgba(70,56,150,0)']); // a far cloud of light
      glow(w * 0.12, h * 0.78, big * 0.46, 0.62, ['rgba(54,74,170,.24)', 'rgba(50,66,150,.08)', 'rgba(50,66,150,0)']);
      glow(w * 0.5, h * 1.08, big * 0.7, 0.3, ['rgba(120,96,214,.26)', 'rgba(96,78,190,.09)', 'rgba(90,74,180,0)']); // the horizon
      const r = rnd(2026), no = taken(), n = Math.round(w * h / (app.dataset.layout === 'bare' ? 7500 : 4200));
      for (let i = 0; i < n; i++) {
        const x = r() * w, y = r() ** 1.6 * h, big = r(), size = big > 0.94 ? 1.35 : big > 0.7 ? 0.95 : 0.6, tone = r(), a = (0.4 + 0.6 * r()) * (1 - 0.5 * y / h);
        if (no.some((b) => x > b[0] && x < b[2] && y > b[1] && y < b[3])) continue;
        const k = tone > 0.86 ? '255,214,140' : tone > 0.5 ? '205,200,255' : '244,242,255';
        if (size > 1) { const f = g.createRadialGradient(x, y, 0, x, y, 8); f.addColorStop(0, `rgba(${k},${a * 0.32})`); f.addColorStop(1, `rgba(${k},0)`); g.fillStyle = f; g.fillRect(x - 8, y - 8, 16, 16); }
        g.fillStyle = `rgba(${k},${a})`; g.beginPath(); g.arc(x, y, size, 0, 7); g.fill();
      }
    } else {
      for (const [s, k] of [[0, '#F7F0E2'], [0.5, '#F2EADA'], [1, '#EBE1CE']]) base.addColorStop(s, k);
      g.fillStyle = base; g.fillRect(0, 0, w, h);
      glow(w * 0.1, -h * 0.05, big * 0.55, 0.62, ['rgba(255,226,158,.62)', 'rgba(255,232,180,.22)', 'rgba(255,236,190,0)']); // morning, from the window at the left
      glow(w * 1.02, h * 1.02, big * 0.5, 0.7, ['rgba(176,124,62,.13)', 'rgba(176,124,62,.045)', 'rgba(176,124,62,0)']); // the shade is warm too
    }
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = g.createPattern(tile(dark), 'repeat'); g.fillRect(0, 0, c.width, c.height);
  }
  const later = () => { cancelAnimationFrame(timer); timer = requestAnimationFrame(draw); };
  new ResizeObserver(later).observe(app);
  return { draw: later };
}
