const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const TAU = Math.PI * 2;

/** One spring step toward target (unit mass, semi-implicit Euler). Pure: returns the next { x, y, vx, vy }. */
export function springStep(state, target, dt, k = 180, zeta = 0.62) {
  const c = 2 * zeta * Math.sqrt(k);
  const vx = state.vx + (k * (target.x - state.x) - c * state.vx) * dt;
  const vy = state.vy + (k * (target.y - state.y) - c * state.vy) * dt;
  return { x: state.x + vx * dt, y: state.y + vy * dt, vx, vy };
}

/** Bank angle in degrees: lean into the horizontal speed, at most 32 degrees. */
export const bank = (vx) => clamp(vx * 0.07, -32, 32);
/** Stretch along the flight: grows with speed, at most 1.22. */
export const stretch = (speed) => Math.min(1.22, 1 + speed / 700);

/** Offsets from the rest place that keep her over the card's fairy column and header, clear of the text. */
export function zoneOf(host, card) {
  return {
    x0: card.left + 2 - host.left,
    x1: 2, // the column is as wide as she is
    y0: card.top + 2 - host.top,
    y1: Math.max(card.bottom - host.bottom - 2, 0),
  };
}

/**
 * Flies fairyEl over the card `area` until stop(). Returns { stop, dartTo(x, y, wide) }, x and y being offsets from her rest place.
 * dartTo pauses the random darts for a second; wide lets her cross the whole card, not only her column.
 * Does nothing under reduced motion.
 */
export function startFlight(fairyEl, area, opts = {}) {
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  if (media.matches) return { stop() {}, dartTo() {} };
  const { k = 180, zeta = 0.62 } = opts;
  const host = fairyEl.parentElement;
  let zone = { x0: 0, x1: 0, y0: 0, y1: 0 }, wideX1 = 0;
  const measure = () => {
    const h = host.getBoundingClientRect(), a = area.getBoundingClientRect();
    zone = zoneOf(h, a);
    wideX1 = a.right - h.right - 2;
  };
  // The faint blur copy of the wings sits on top of the real pair.
  const ghosts = [...fairyEl.querySelectorAll('.wing-up, .wing-down')].map((w) => {
    const g = w.cloneNode(true);
    g.classList.add('ghost');
    w.insertAdjacentElement('afterend', g);
    return g;
  });
  const canvas = document.createElement('canvas');
  canvas.className = 'dust';
  area.prepend(canvas);
  const ctx = canvas.getContext('2d');
  const dpr = devicePixelRatio || 1;

  let s = { x: 0, y: 0, vx: 0, vy: 0 };
  let anchor = { x: 0, y: 0 };
  let motes = [];
  let raf = 0, last = 0, t = 0, nextDart = 0, stopped = false, hidden = document.hidden, visible = true;
  const rand = (a, b) => a + Math.random() * (b - a);
  const dartTo = (x, y, wide = false) => {
    anchor = { x: clamp(x, zone.x0, wide ? wideX1 : zone.x1), y: clamp(y, zone.y0, zone.y1) };
    nextDart = t + 1;
  };

  function frame(now) {
    raf = 0;
    if (stopped || hidden || !visible) return;
    const dt = last ? Math.min((now - last) / 1000, 0.033) : 0;
    last = now;
    t += dt;
    measure();
    if (t >= nextDart) {
      dartTo(rand(zone.x0, zone.x1), rand(zone.y0, zone.y1));
      nextDart = t + rand(1.6, 4.2);
    }
    s = springStep(s, anchor, dt, k, zeta);
    // Hover drift: sines with unrelated periods.
    const dx = 2.5 * Math.sin(t * TAU / 2.3) + 1.5 * Math.sin(t * TAU / 3.7);
    const dy = 3 * Math.sin(t * TAU / 1.9) + 2 * Math.sin(t * TAU / 3.1 + 1);
    const speed = Math.hypot(s.vx, s.vy);
    const pitch = clamp(s.vy * 0.02, -6, 6);
    const sy = stretch(speed);
    fairyEl.style.transform = `translate(${(s.x + dx).toFixed(2)}px, ${(s.y + dy).toFixed(2)}px) rotate(${(bank(s.vx) + pitch).toFixed(2)}deg) scale(${(1 / Math.sqrt(sy)).toFixed(3)}, ${sy.toFixed(3)})`;
    fairyEl.style.setProperty('--flap', (speed > 60 ? 0.06 : 0.1) + 's');
    drawDust(dt, speed);
    raf = requestAnimationFrame(frame);
  }

  function drawDust(dt, speed) {
    const a = area.getBoundingClientRect(), h = host.getBoundingClientRect();
    const w = Math.round(a.width), ht = Math.round(a.height);
    if (canvas.width !== w * dpr || canvas.height !== ht * dpr) {
      canvas.width = w * dpr; canvas.height = ht * dpr;
      canvas.style.width = w + 'px'; canvas.style.height = ht + 'px';
    }
    const cx = h.left - a.left + s.x + h.width / 2, cy = h.top - a.top + s.y + h.height / 2;
    const n = (dt * (14 + speed / 6)) + Math.random();
    for (let i = 0; i < Math.floor(n); i++) motes.push({ x: cx + rand(-12, 12), y: cy + rand(0, 12), vx: rand(-8, 8), vy: rand(0, 14), r: rand(0.8, 2.2), life: 0, ttl: rand(0.9, 1.7) });
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, ht);
    ctx.fillStyle = '#FFD66B';
    motes = motes.filter((m) => (m.life += dt) < m.ttl);
    for (const m of motes) {
      m.vy += 60 * dt; // dust falls
      m.x += m.vx * dt; m.y += m.vy * dt;
      ctx.globalAlpha = 1 - m.life / m.ttl;
      ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  const wake = () => { if (!raf && !stopped && !hidden && visible) { last = 0; raf = requestAnimationFrame(frame); } };
  const onVisibility = () => { hidden = document.hidden; if (hidden) { cancelAnimationFrame(raf); raf = 0; } else wake(); };
  const io = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting;
    if (!visible) { cancelAnimationFrame(raf); raf = 0; } else wake();
  });
  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(raf);
    document.removeEventListener('visibilitychange', onVisibility);
    media.removeEventListener('change', onMedia);
    io.disconnect();
    canvas.remove();
    for (const g of ghosts) g.remove();
    fairyEl.classList.remove('flying');
    fairyEl.style.removeProperty('transform');
    fairyEl.style.removeProperty('--flap');
  }
  const onMedia = () => { if (media.matches) stop(); };
  media.addEventListener('change', onMedia);
  document.addEventListener('visibilitychange', onVisibility);
  fairyEl.classList.add('flying');
  io.observe(area);
  measure();
  wake();
  return { stop, dartTo };
}
