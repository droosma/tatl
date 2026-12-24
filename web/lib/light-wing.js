/**
 * The shape of the fairy's four wings, without any drawing. Ported from docs/design/one-light/js/fairy.js.
 * Lengths are in units of S, her size. Angles are in degrees. Body axes: X to her side, Y up, Z out of her front.
 */
const DEG = Math.PI / 180;
const { sin, cos, abs, min, max, exp, floor, tanh, PI } = Math;
export const clamp = (v, a = 0, b = 1) => min(b, max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => { const u = clamp(t); return u * u * (3 - 2 * u); };
/** 1 at 24 px, 0 from 56 px: a small fairy gets a larger core and broader wings. */
export const small = (size) => 1 - smooth((size - 26) / 30);

const bez = (p, n) => {
  const out = [];
  for (let i = 0; i + 3 < p.length; i += 3) {
    for (let k = 0; k < n; k++) {
      const t = k / n, q = 1 - t, [a, b, c, d] = p.slice(i, i + 4);
      out.push([0, 1].map((j) => q * q * q * a[j] + 3 * q * q * t * b[j] + 3 * q * t * t * c[j] + t * t * t * d[j]));
    }
  }
  out.push(p.at(-1));
  return out;
};

/** Outlines in (span, chord): chord 0 is on the hinge line, + goes to the rear edge. */
export const WING = {
  fore: {
    len: 0.6, hx: 0.036, hy: 0.035, lag: 0,
    front: bez([[0, -0.012], [0.28, -0.1], [0.72, -0.19], [1, 0.02]], 12),
    back: bez([[1, 0.02], [1, 0.12], [0.84, 0.21], [0.62, 0.2], [0.36, 0.185], [0.16, 0.06], [0, 0.016]], 8),
  },
  hind: {
    len: 0.42, hx: 0.03, hy: -0.03, lag: 0.17,
    front: bez([[0, -0.012], [0.3, -0.13], [0.76, -0.16], [1, 0.1]], 10),
    back: bez([[1, 0.1], [0.98, 0.21], [0.78, 0.27], [0.56, 0.24], [0.32, 0.2], [0.12, 0.08], [0, 0.016]], 7),
  },
};
/** The hinge while she flies. */
export const AIR = { fe: 33, ft: 46, fc: 0, he: -25, ht: 44, hc: 0 };

export const DOWN = 0.41; // the part of a beat that is downstroke: faster than the way back
/** +1 up and back, -1 down and forward. */
export const stroke = (phase) => {
  const p = phase - floor(phase);
  return p < DOWN ? cos(PI * p / DOWN) : -cos(PI * (p - DOWN) / (1 - DOWN));
};

/** A function from her body to the screen, in S from her core. z comes toward you. */
export function makeView(pitch, yaw, roll) {
  const sp = sin(pitch * DEG), cp = cos(pitch * DEG), sy = sin(yaw * DEG), cy = cos(yaw * DEG), sr = sin(roll * DEG), cr = cos(roll * DEG);
  return (X, Y, Z) => {
    let a = Y * cp - Z * sp, b = Y * sp + Z * cp;
    const c = X * cy + b * sy;
    b = b * cy - X * sy;
    const d = a * 0.98 - b * 0.2;
    b = a * 0.2 + b * 0.98;
    const k = 1 / (1 - b * 0.34);
    return [(c * cr + d * sr) * k, (c * sr - d * cr) * k, b];
  };
}

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Direction of span and chord for a wing at angle a, raised e, fold direction tau (radians). */
export function sheet(a, e, tau, twist) {
  const ce = cos(e), se = sin(e), ca = cos(a), sa = sin(a), ky = cos(tau), kz = sin(tau);
  const rot = (v) => {
    const d = (v[1] * ky + v[2] * kz) * (1 - ca);
    return [v[0] * ca + (ky * v[2] - kz * v[1]) * sa, v[1] * ca + kz * v[0] * sa + ky * d, v[2] * ca - ky * v[0] * sa + kz * d];
  };
  const s = rot([ce, se, 0]), c = rot([se, -ce, 0]), n = cross(s, c), ct = cos(twist), st = sin(twist);
  return [s, c.map((v, i) => v * ct + n[i] * st)];
}

const channel = (pose, name) => pose[name] ?? 0;

/**
 * One wing now: a flexible sheet. The tip comes after the root, and each pose gives it a curve.
 * side 0 and 1 are her two sides. motion: { air 0..1, beat, amp, mean, speed: { fa0, fa1, ha0, ha1 } in degrees a second }.
 * Returns at(u, v), a map from (span, chord) to the screen, with what the drawing needs to know.
 */
export function wingNow(kind, i, { pose, motion, face, size, view }) {
  const w = WING[kind], fore = kind === 'fore', side = i ? 1 : -1, near = i === (face > 0 ? 0 : 1);
  const A = clamp(motion.air ?? 0), ph = (motion.beat ?? 0) - w.lag + side * 0.012, amp = (motion.amp ?? 0) * (fore ? 1 : 0.8);
  const vel = (stroke(ph + 0.02) - stroke(ph - 0.02)) / 0.04 * amp * A;
  const key = fore ? 'fa' : 'ha', extra = channel(pose, (near ? 'n' : 'f') + key);
  const a = lerp(channel(pose, key) + extra, (motion.mean ?? 0) + amp * stroke(ph), A);
  const raise = fore ? channel(pose, 'fe') + channel(pose, near ? 'nfe' : 'ffe') : channel(pose, 'he');
  const e = lerp(raise, fore ? AIR.fe : AIR.he, A);
  const tau = lerp(channel(pose, fore ? 'ft' : 'ht'), fore ? AIR.ft : AIR.ht, A) * DEG;
  const arc = lerp(channel(pose, fore ? 'fc' : 'hc'), 0, A);
  const bend = clamp(-vel * 0.05 - (motion.speed?.[key + i] ?? 0) * 0.045 * (1 - A), -34, 34), twist = clamp(-vel * 0.0022, -0.7, 0.7) - 0.12;
  const L = w.len * lerp(1, 1.12, small(size)), N = 9, ribs = [], P = [w.hx, w.hy, -0.045];
  let turn = 0;
  if (A < 1) { // at rest she turns each wing a little to the light: never a needle
    const [ms, mc] = sheet((a + bend * 0.25) * DEG, (e + arc * 0.5) * DEG, tau, 0), n = cross(ms, mc);
    const nz = view(n[0] * side, n[1], n[2])[2], cz = view(mc[0] * side, mc[1], mc[2])[2];
    turn = -tanh(cz * 5) * tanh(nz * 7) * max(0, 0.62 - abs(nz)) * 1.5 * (1 - A);
  }
  for (let j = 0; j <= N; j++) {
    const u = j / N, [s, c] = sheet((a + bend * u * u) * DEG, (e + arc * u) * DEG, tau, twist * (0.4 + 0.6 * u) + turn * smooth(u * 3));
    ribs.push([P[0], P[1], P[2], c]);
    for (let m = 0; m < 3; m++) P[m] += s[m] * L / N;
  }
  const wide = L * lerp(1, 1.18, small(size));
  const at = (u, v) => {
    const f = clamp(u) * N, j = min(N - 1, floor(f)), k = f - j, B0 = ribs[j], B1 = ribs[j + 1];
    const o = [0, 1, 2].map((m) => lerp(B0[m], B1[m], k) + lerp(B0[3][m], B1[3][m], k) * v * wide);
    return view(o[0] * side, o[1], o[2]);
  };
  return { kind, i, side, at, amp, ph, vel, L, A, z: at(0.6, 0)[2] };
}

/** Her wings lie on the edge she sits on, they do not go through it. y and floor are in S below her core. */
export const restOn = (y, floorY, m = 0.05) => (y > floorY - m ? floorY - m * exp(-(y - floorY + m) / m) * 0.92 - 0.004 : y);

/** Asleep: her wings lie over her back like a blanket, from the crown down to the edge behind her. k 0 is the outer edge, 1 the inner. */
const LEAF = [[[-0.075, -0.075], [-0.02, -0.24], [0.24, -0.2], [0.45, 0.1]], [[-0.075, -0.075], [0.02, 0.0], [0.16, 0.095], [0.45, 0.1]]];
export function lay(wing, point, u, k, pose, face) {
  const v = clamp(pose.veil ?? 0, 0, 1.1);
  if (v < 0.01) return point;
  const r = 1 - u, weights = [r * r * r, 3 * r * r * u, 3 * r * u * u, u * u * u];
  const far = wing.i === (face > 0 ? 1 : 0), fore = wing.kind === 'fore';
  const big = (fore ? 1 : 0.72) * (far ? 1.1 : 1) * (1 + (pose.sq ?? 0) * 0.3);
  const to = [0, 1].map((m) => LEAF.map((curve) => curve.reduce((n, o, j) => n + o[m] * weights[j], 0)));
  return [
    lerp(point[0], -face * lerp(to[0][0], to[0][1], k) * big, v),
    lerp(point[1], lerp(to[1][0], to[1][1], k) * big * (far ? 1.08 : 1) + (fore ? 0 : 0.035), v),
  ];
}
