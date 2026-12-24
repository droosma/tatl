/**
 * The Tatl fairy, the pure part: a small light with four wings. This module draws one state of her and gives out her moods (light-moods.js).
 * No page access and no clock: the caller owns the canvases and the time. Ported from docs/design/one-light/js/fairy.js.
 * Lengths are in units of S, her size in pixels. Angles are in degrees.
 */
import { css, mix } from './light-moods.js';
import { WING, clamp, lay, lerp, makeView, restOn, small, smooth, stroke, wingNow } from './light-wing.js';

export { GESTURE, HABITS, MOODS, POSE, css, lightAt, mixLight } from './light-moods.js';

const { sin, cos, abs, max, min, exp, hypot, floor, PI } = Math;
const TAU = PI * 2, DEG = PI / 180;

/* drawing */
/** tone -1 hot, 0 the mood, 1 where it runs out, 2 the fine line. */
const hue = (l, tone) => (tone > 1 ? l.edge : tone < 0 ? mix(l.halo, l.core, -tone) : mix(l.halo, l.wing, tone));
function radial(g, x, y, R, stops) {
  const gradient = g.createRadialGradient(x, y, 0, x, y, R);
  for (const [u, color, alpha] of stops) gradient.addColorStop(u, css(color, alpha));
  return gradient;
}
const steps = (n, make) => Array.from({ length: n + 1 }, (_, i) => make(i / n));
function curve(g, pts, go) {
  if (go) g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
  }
  g.lineTo(pts.at(-1)[0], pts.at(-1)[1]);
}
function outline(g, F, B) {
  g.beginPath();
  curve(g, F, true);
  curve(g, B);
  g.closePath();
}

/** How long a beating wing was at each angle in the last part of the beat: faint copies a few degrees apart. */
function drawBlur(ctx, d, w) {
  const M = 9, bins = new Float32Array(M), shape = WING[w.kind];
  let sum = 0;
  for (let k = 0; k < 44; k++) {
    const s = (stroke(w.ph - k * 0.0135) + 1) / 2 * (M - 1), j = min(M - 2, floor(s)), e = exp(-k * 0.0135 / 0.24);
    bins[j] += e * (1 - s + j);
    bins[j + 1] += e * (s - j);
    sum += e;
  }
  for (let j = 0; j < M; j++) {
    const v = bins[j] / sum;
    if (v < 0.006) continue;
    const still = { ...d.motion, air: 1, amp: 0, mean: (d.motion.mean ?? 0) + w.amp * (j / (M - 1) * 2 - 1) };
    const copy = wingNow(w.kind, w.i, { ...d, motion: still });
    const F = shape.front.map(([u, c]) => copy.at(u, c)), B = shape.back.map(([u, c]) => copy.at(u, c));
    outline(ctx, F, B);
    ctx.fillStyle = css(hue(d.light, 0.3), v * w.A * (d.dark ? 0.6 : 0.8));
    ctx.fill();
  }
}

/** One sharp wing: the fill, the light on its front edge, and the fine line that keeps her shape at 24 px. */
function drawWing(ctx, d, w) {
  const { pose, face, size: S, dark } = d, shape = WING[w.kind], fore = w.kind === 'fore';
  const map = (u, v, k) => {
    const p = lay(w, w.at(u, v), u, k, pose, face);
    return [p[0], restOn(p[1], d.floor)];
  };
  const F = shape.front.map(([u, v]) => map(u, v, 0)), B = shape.back.map(([u, v]) => map(u, v, 1)), all = [...F, ...B];
  let area = 0;
  for (let k = 0; k < all.length; k++) {
    const next = all[(k + 1) % all.length];
    area += all[k][0] * next[1] - next[0] * all[k][1];
  }
  const facing = clamp(abs(area) / 2 / (0.27 * w.L * w.L)), fast = smooth(abs(w.vel) / 520) * w.A, nearer = smooth((w.z + 0.34) / 0.5);
  const asleep = clamp(pose.veil ?? 0);
  const alpha = lerp(1, fore ? 0.62 : 0.3, asleep) * lerp(1, 0.4, fast) * lerp(1.25, 0.92, facing) * lerp(0.62, 1, nearer);
  const strength = clamp((dark ? 0.42 : 0.62) + d.glow * 0.45), tip = F.at(-1);
  const fill = ctx.createLinearGradient(F[0][0], F[0][1], tip[0] + 1e-4, tip[1]);
  const along = dark ? [[0, 0.62], [0.35, 0.4], [0.8, 0.34], [1, 0.42]] : [[0, 0.85], [0.35, 0.6], [0.8, 0.46], [1, 0.52]];
  for (const [u, v] of along) {
    const far = u * w.L, tone = dark ? lerp(-0.6, 0.8, smooth(far / 0.6)) : lerp(-0.05, 0.95, smooth(far / 0.62));
    fill.addColorStop(u, css(hue(d.light, tone), v * alpha * strength));
  }
  ctx.save();
  if (dark && !d.over) ctx.globalCompositeOperation = 'lighter';
  outline(ctx, F, B);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.clip(); // the front edge holds the light: wide and faint, then narrow and clear
  for (const [width, v] of [[0.1, 0.16], [0.05, 0.22]]) {
    ctx.beginPath();
    curve(ctx, F, true);
    ctx.lineWidth = width * w.L / 0.6;
    ctx.strokeStyle = css(hue(d.light, dark ? -0.6 : 0), v * alpha);
    ctx.stroke();
  }
  if (S > 70) { // folds in the light, not veins
    for (const v of [0.02, 0.09]) {
      const fold = steps(6, (t) => map(t * 0.92, v * smooth(t * 0.92 * 1.6) * 1.2 - 0.01, v * 7));
      ctx.beginPath();
      curve(ctx, fold, true);
      ctx.lineWidth = 0.012;
      ctx.strokeStyle = css(d.light.core, 0.2 * alpha * (1 - fast));
      ctx.stroke();
    }
  }
  ctx.restore();
  const line = lerp(1, fore ? 0.7 : 0.25, asleep) * (1 - fast * 0.8) * lerp(0.5, 1, nearer), width = max(0.0085, 0.6 / S);
  ctx.save();
  ctx.strokeStyle = css(d.light.edge);
  ctx.globalAlpha = line * (dark ? 0.6 : 0.78) * lerp(0.75, 1, clamp(d.glow));
  ctx.lineWidth = width * 1.5;
  ctx.beginPath();
  curve(ctx, F, true);
  ctx.stroke();
  ctx.globalAlpha *= lerp(0.55, 0.8, small(S));
  ctx.lineWidth = width;
  ctx.beginPath();
  curve(ctx, B, true);
  ctx.stroke();
  ctx.restore();
}

/** over: asleep, the near wings lie over her like a leaf, so they are drawn after the core. */
function drawWings(ctx, d, over) {
  const veil = (d.pose.veil ?? 0) > 0.25 && d.air < 0.1, nearSide = d.face * (d.pose.yaw ?? 0) > 0 ? 0 : 1;
  const list = [];
  for (const kind of ['hind', 'fore']) for (const i of [0, 1]) if ((veil && i === nearSide) === over) list.push(wingNow(kind, i, d));
  list.sort((a, b) => a.z - b.z);
  ctx.save();
  ctx.translate(d.x, d.y);
  ctx.scale(d.size, d.size);
  ctx.lineCap = ctx.lineJoin = 'round';
  if (d.air > 0.03) for (const w of list) drawBlur(ctx, d, w);
  for (const w of list) drawWing(ctx, { ...d, over }, w);
  ctx.restore();
}

const coreRadius = (size) => size * lerp(0.112, 0.15, small(size));

/** The wisp at rest: 8 points in pixels. It lies along the edge she sits on, or goes around her when she is curled up. */
function restingTail({ x, y, size: S, face, pose, roll, air }) {
  const r = coreRadius(S), turn = roll * DEG, L = 0.056 * S, n = 8;
  const rx = x - sin(turn) * r * 0.55, ry = y + cos(turn) * r * 0.5;
  const ground = air < 0.1 ? y + ((pose.sit ?? 0) - 0.014) * S : 9e9, tipUp = lerp(pose.tip ?? 0, -10, air), curl = clamp(pose.veil ?? 0);
  let ax = rx, ay = ry;
  return Array.from({ length: n }, (_, i) => {
    if (!i) return { x: rx, y: ry };
    const u = i / (n - 1), angle = (lerp(88, 4, smooth(u * 2.1)) - tipUp * 2.1 * max(0, u - 0.5) ** 1.15 * 1.6) * DEG; // 90 is down, 0 is forward
    ax += face * cos(angle) * L;
    ay = min(ground, ay + sin(angle) * L);
    const f = u * 2.7, around = (0.178 + 0.012 * u) * S;
    return { x: lerp(ax, x + face * sin(f) * around, curl), y: min(ground, lerp(ay, y + cos(f) * around, curl)) };
  });
}

/** One tapered shape, twice: soft, then clear. */
function drawWisp(ctx, d, tail) {
  const n = tail.length - 1, r = coreRadius(d.size), { dark, size: S } = d;
  const floorY = d.air < 0.1 ? d.y + (d.pose.sit ?? 0) * S : 9e9;
  for (const [wide, alpha] of dark ? [[1.45, 0.24], [0.88, 0.8]] : [[1.4, 0.26], [0.9, 0.95]]) {
    const L = [], R = [];
    for (let i = 0; i <= n; i++) {
      const a = tail[max(0, i - 1)], b = tail[min(n, i + 1)], len = hypot(b.x - a.x, b.y - a.y) || 1, u = i / n;
      const w = r * 0.72 * wide * (1 - u) ** 0.8 + 0.006 * S, nx = -(b.y - a.y) / len * w, ny = (b.x - a.x) / len * w;
      L.push([tail[i].x + nx, min(floorY, tail[i].y + ny)]);
      R.unshift([tail[i].x - nx, min(floorY, tail[i].y - ny)]);
    }
    ctx.beginPath();
    curve(ctx, [...L, ...R], true);
    ctx.closePath();
    const fill = ctx.createLinearGradient(tail[0].x, tail[0].y, tail[n].x + 0.01, tail[n].y + 0.01);
    for (const u of steps(5, (t) => t)) {
      const color = hue(d.light, dark ? -0.55 + u * 1.1 : u * 0.7);
      fill.addColorStop(u, css(color, alpha * lerp(1, dark ? 0.4 : 0.7, u) * clamp(d.glow, 0.4, 1.1)));
    }
    ctx.fillStyle = fill;
    ctx.fill();
  }
}

/** What she writes: broad and bright where it is fresh. ink: points { x, y, t: age in seconds, cut: a new line starts here }. */
function drawInk(g, d, ink, soft) {
  if (!ink || ink.length < 2) return;
  g.save();
  g.lineCap = 'round';
  for (let i = 1; i < ink.length; i++) {
    const a = ink[i - 1], b = ink[i];
    if (b.cut) continue;
    const u = clamp(b.t / 1.7), alpha = (1 - u) ** 1.3 * smooth(b.t * 20 + 0.4);
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.lineWidth = soft ? d.size * 0.075 : max(0.9, d.size * lerp(0.03, 0.01, u));
    g.strokeStyle = css(hue(d.light, soft ? 0.2 : d.dark ? -0.55 : 0.12 + u * 0.8), alpha * (soft ? 0.16 : 0.95));
    g.stroke();
  }
  g.restore();
}

/** Her halo: light at night, pigment on paper. It turns warmer or deeper as it runs out. */
function drawHalo(g, d) {
  const { x, y, size: S, dark } = d;
  const R = min(1.2, (dark ? 1.12 : 0.92) * lerp(0.8, 1.1, clamp(d.glow / 1.2))) * S, strength = min(d.glow, 1.4);
  const stops = steps(10, (u) => {
    const alpha = dark ? (1 - u) ** 3 * 0.55 + exp(-u * u * 60) * 0.3 : (1 - u) ** 2.6 * 0.5 + exp(-u * u * 24) * 0.34;
    return [u, hue(d.light, dark ? u * 0.9 : -0.05 + u), alpha * strength];
  });
  g.save();
  g.fillStyle = radial(g, x, y, R, stops);
  g.fillRect(x - R, y - R, R * 2, R * 2);
  g.restore();
}

/** The core: a small sun, its hot middle turned to what she looks at. */
function drawCore(ctx, d) {
  const { x, y, pose, face, dark } = d, sq = clamp(pose.sq ?? 0, -0.42, 0.5), dir = PI / 2 + d.roll * DEG * 0.5;
  const rr = coreRadius(d.size) * lerp(0.92, 1.1, clamp(d.glow - 0.4));
  const lx = clamp(sin(face * (pose.yaw ?? 0) * DEG) * 0.55 + face * (pose.lx ?? 0), -1.1, 1.1);
  const hx = clamp(lx, -1, 1) * rr * 0.38, hy = clamp(pose.ly ?? 0, -1, 1) * rr * 0.38, dim = clamp(d.glow / 0.8, dark ? 0.5 : 0.7, 1);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(dir);
  ctx.scale(1 + sq, 1 / (1 + sq));
  ctx.rotate(-dir);
  const fill = ctx.createRadialGradient(hx, hy, 0, 0, 0, rr * 1.42);
  const stops = dark ? [[0, -1, 1], [0.32, -0.92, 1], [0.6, -0.35, 1], [0.76, 0.1, 0.85], [1, 0.5, 0]]
    : [[0, -1, 1], [0.16, -0.86, 1], [0.42, -0.42, 1], [0.6, -0.04, 1], [0.7, 0.5, 0.94], [0.8, 0.75, 0.36], [1, 0.9, 0]];
  for (const [u, tone, alpha] of stops) fill.addColorStop(u, css(hue(d.light, tone < 0 ? tone * dim : tone), alpha));
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(0, 0, rr * 1.44, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws one state of her. It clears nothing: the caller owns both canvases and their transforms.
 * ctx takes her body. glowCtx takes light only, for a layer that is blended (multiply on paper, screen at night). Nothing leaves a box of 2.4 * size.
 * state: {
 *   x, y    the middle of her core, in pixels
 *   size    S, in pixels
 *   face    1 or -1: the way she faces
 *   pose    a POSE entry, with the offsets of a gesture added
 *   light   from lightAt or mixLight
 *   wings   how they move; empty or absent on a seat. { air 0..1, beat, amp, mean, speed } as in wingNow
 *   dark    night or paper
 *   roll?   the lean on the screen when the caller moves her (light-flight.js): the bank in a turn. Without it, the roll of the pose
 *   tail?   the points of her wisp when the caller moves it, in pixels
 *   ink?    what she writes, as in drawInk
 * }
 */
export function drawBody(ctx, glowCtx, state) {
  const { x, y, size, pose, light: colors, dark, face = 1, wings = {}, ink } = state;
  const air = clamp(wings.air ?? 0), sit = pose.sit ?? 0;
  const roll = state.roll ?? face * lerp(pose.roll ?? 0, 0, air);
  const d = {
    x, y, size, face, pose, dark, air, roll, light: colors, motion: wings,
    glow: clamp(pose.glow ?? 0.8, 0.1, 1.4),
    floor: air < 0.1 ? max(0.06, sit) : 9,
    view: makeView(lerp(pose.pit ?? 0, 6, air), face * (pose.yaw ?? 0), roll),
  };
  drawHalo(glowCtx, d);
  drawInk(glowCtx, d, ink, true);
  drawInk(ctx, d, ink, false);
  drawWings(ctx, d, false);
  drawWisp(ctx, d, state.tail ?? restingTail(d));
  drawCore(ctx, d);
  drawWings(ctx, d, true);
}
