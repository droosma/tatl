/**
 * How the fairy moves, as pure steps: the route, the crouch, the push of each beat, the bank, the brake, the landing and the fold of her wings.
 * Each part of her body hangs on its own spring, so parts start and stop at different times. No page access and no clock: step(dt) takes the time,
 * and the noise comes from the seed. Ported from docs/design/one-light/js/fairy.js. Pixels and seconds; angles are in degrees.
 */
import { GESTURE, POSE } from './light-moods.js';
import { DOWN, clamp, lerp, smooth } from './light-wing.js';

const { sin, cos, abs, max, min, exp, sqrt, sign, floor, ceil, round, hypot, atan2, imul, PI } = Math;
const TAU = PI * 2, DEG = PI / 180;

/** Spring per channel: [speed rad/s, damping]. Under 0.6 it overshoots. */
const SPRING = {
  fa0: [15, 0.55], fa1: [13.5, 0.55], fe0: [16, 0.55], fe1: [14.5, 0.55], ha0: [12, 0.55], ha1: [11, 0.55], he: [11, 0.6], ft: [11, 0.7], ht: [10, 0.7],
  fc: [8.5, 0.75], hc: [8, 0.75], veil: [7, 0.8], yaw: [10, 0.75], pit: [12, 0.6], roll: [9, 0.62], sit: [11, 0.65], glow: [8, 0.85], tip: [8, 0.55],
  lx: [17, 0.8], ly: [15, 0.8], sq: [19, 0.4], amp: [14, 0.9], mean: [12, 0.8],
};
const AIR_TIP = -10;
const PACE = 0.002; // seconds for each pixel of a long route: its time grows with its length
const TOP = 1250, TURN = 6000; // px/s and px/s²: her most speed, and how fast her speed changes in the air
const LOOK = 0.1, CROUCH = 0.24; // seconds from goTo to the look at the place, and to the leap
const ZERO = { fa: 0, fe: 0, ha: 0, he: 0, ft: 0, ht: 0, fc: 0, hc: 0, nfa: 0, nfe: 0, nha: 0, ffa: 0, ffe: 0, yaw: 0, pit: 0, roll: 0, sit: 0,
  glow: 0, tip: 0, lx: 0, ly: 0, sq: 0, veil: 0 };
const LOOP = { x: 14, y: 17 }; // half the width and half the height of her small loop, in pixels
const ANYWHERE = { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 };
const POINTS = 28;

const tempoOf = (pose) => (pose === POSE.trouble ? 1.25 : pose === POSE.sleep ? 1.3 : 1);
/** Force of a wing beat at this phase, mean 1: she is pushed on the downstroke. */
const push = (phase) => {
  const p = phase - floor(phase);
  return p < DOWN ? 0.3 + 3.42 * sin(PI * p / DOWN) ** 2 : 0.3;
};

/** The part of the box her core keeps to. */
function inside(box, size) {
  const m = 0.62 * size, x0 = box.x0 + m, y0 = box.y0 + m;
  const x1 = max(x0, box.x1 - m), y1 = max(y0, box.y1 - 0.3 * size);
  return { x: (v) => clamp(v, x0, x1), y: (v) => clamp(v, y0, y1) };
}

/**
 * The route of her core from one place to another: an arc that stays in the box { x0, y0, x1, y1 }.
 * velocity: how fast she moves now.
 * Returns { points, seconds, side }: side is 1 or -1, the way she faces on the way.
 */
export function plan(from, to, box = ANYWHERE, { size = 64, velocity = { x: 0, y: 0 } } = {}) {
  const keep = inside(box, size), a = from, b = { x: keep.x(to.x), y: keep.y(to.y) };
  const d = hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / d, uy = (b.y - a.y) / d, up = clamp(0.2 * d, 0.3 * size, 1.5 * size);
  const fast = hypot(velocity.x, velocity.y) > size; // she goes on a little the way she was going
  const p1 = {
    x: keep.x(a.x + ux * d * 0.26 + (fast ? velocity.x * 0.12 : 0)),
    y: keep.y(a.y + uy * d * 0.26 - up * (fast ? 0.4 : 1) + (fast ? velocity.y * 0.12 : 0)),
  };
  const p2 = { x: keep.x(b.x - ux * d * 0.2), y: keep.y(b.y - uy * d * 0.2 - up * 0.8 - 0.25 * size) };
  let length = 0;
  const points = Array.from({ length: POINTS + 1 }, (_, i) => {
    const e = i / POINTS, r = 1 - e, w = [r * r * r, 3 * r * r * e, 3 * r * e * e, e * e * e];
    return { x: w[0] * a.x + w[1] * p1.x + w[2] * p2.x + w[3] * b.x, y: w[0] * a.y + w[1] * p1.y + w[2] * p2.y + w[3] * b.y };
  });
  for (let i = 1; i <= POINTS; i++) length += hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  const seconds = max(clamp(0.33 + 0.0245 * sqrt(length * (64 / max(size, 40)) ** 0.3), 0.46, 1.12), PACE * length);
  return { points, seconds, side: sign(to.x - from.x) || 1 };
}

/** The place on the route at u, 0 to 1 of the time: she starts slow, is fast in the middle and slows down to arrive. */
function follower(points) {
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1] + hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const length = at.at(-1);
  const ease = (u) => 0.86 * (u ** 1.12 / (u ** 1.12 + (1 - u) ** 1.75 || 1)) + 0.14 * u;
  return {
    length,
    /** The end of the route moved by dx, dy: each point moves by its part of the way. */
    shift(dx, dy) {
      points.forEach((p, i) => {
        p.x += dx * i / (points.length - 1);
        p.y += dy * i / (points.length - 1);
      });
    },
    at(u) {
      const s = ease(u) * length;
      let i = 1;
      while (i < points.length - 1 && at[i] < s) i++;
      const A = points[i - 1], B = points[i], k = clamp((s - at[i - 1]) / (at[i] - at[i - 1] || 1));
      return { x: lerp(A.x, B.x, k), y: lerp(A.y, B.y, k) };
    },
  };
}

function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = a + 0x6D2B79F5 | 0;
    let t = imul(a ^ a >>> 15, 1 | a);
    t = t + imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/** Smooth noise with no period that you can count: the same seed gives the same line. */
function noiseOf(seed) {
  const random = mulberry(seed), table = Array.from({ length: 256 }, () => random() * 2 - 1);
  const one = (x) => {
    const i = floor(x), f = x - i;
    return lerp(table[i & 255], table[i + 1 & 255], f * f * f * (f * (f * 6 - 15) + 10));
  };
  return (x, channel = 0) => one(x + channel * 37.7) * 0.72 + one(x * 2.37 + channel * 91.3 + 11) * 0.36;
}

/**
 * Her motion. size: S in pixels. box: the part of the page she stays in, { x0, y0, x1, y1 }.
 *   goTo(point)   point is where she sits: her core comes to rest the sit of her pose above it. The first one places her there.
 *   gesture(name) a GESTURE; in the air she does it after she lands
 *   setPose(pose) a POSE entry: her parts move over to it
 *   step(dt)      moves dt seconds on and returns what drawBody takes: { x, y, size, face, pose, roll, wings }, with vx, vy, phase and resting
 *   resting       true when nothing moves
 */
export function createMotion({ seed = 0, size = 64, box: within = ANYWHERE } = {}) {
  let S = size, box = within, keep = inside(box, S);
  const noise = noiseOf(seed);
  let pose = POSE.rest, placed = false, phase = 'sit', seat = { x: 0, y: 0 }, base = seat, path = null, gather = null;
  let x = 0, y = 0, vx = 0, vy = 0, face = 1, lean = 0, leanV = 0, beat = 0, air = 0, pull = 1, hop = 0, hopV = 0, live = 0, quiet = 0;
  let playing = null, offsets = {}, waiting = [], loop = null, turning = false, loopSide = 1;
  const q = Object.fromEntries(Object.keys(SPRING).map((k) => [k, { x: 0, v: 0, to: 0 }]));

  const coreOf = (edge) => ({ x: edge.x, y: edge.y - pose.sit * S });
  const near = () => (face > 0 ? 0 : 1); // which side of her is toward you

  /** The targets of the springs: the posture on the seat, the posture in the air, and the running gesture on top. */
  function aim() {
    const flying = phase === 'fly', p = pose, o = { ...ZERO, ...offsets };
    for (const k in q) q[k].to = 0;
    let ex = 0, ey = 0;
    if (gather) { // she looks where she will go
      const dx = seat.x - x, dy = seat.y - pose.sit * S - y, d = hypot(dx, dy) + S * 0.35;
      ex = dx / d;
      ey = dy / d;
    }
    const looking = gather ? 1 : 0;
    const yaw = flying ? clamp(32 + abs(vx) / S * 9, 32, 62) : lerp(p.yaw, 90 * abs(ex) * (sign(ex) === face ? 0.75 : -0.35), looking * 0.55) + o.yaw;
    q.yaw.to = face * yaw * (turning ? -1 : 1);
    q.pit.to = (flying ? 6 : p.pit) + o.pit;
    q.roll.to = face * ((flying ? 0 : p.roll) + o.roll);
    q.sit.to = p.sit + o.sit;
    q.glow.to = p.glow + o.glow + (flying ? 0.12 : 0);
    q.sq.to = o.sq;
    q.lx.to = clamp(sin(q.yaw.x * DEG) * 0.55 + ex * 0.7 + face * o.lx, -1.1, 1.1);
    q.ly.to = clamp((flying ? clamp(vy / S * 0.12, -0.6, 0.6) : p.ly) + ey * 0.7 + o.ly, -1.1, 1.1);
    for (const i of [0, 1]) {
      const n = i === near();
      q['fa' + i].to = p.fa + o.fa + (n ? (p.nfa ?? 0) + o.nfa : (p.ffa ?? 0) + o.ffa);
      q['fe' + i].to = p.fe + o.fe + (n ? (p.nfe ?? 0) + o.nfe : (p.ffe ?? 0) + o.ffe);
      q['ha' + i].to = p.ha + o.ha + (n ? o.nha : 0);
    }
    for (const k of ['he', 'ft', 'ht', 'fc', 'hc']) q[k].to = p[k] + o[k];
    q.veil.to = max(0, (flying ? 0 : p.veil ?? 0) + o.veil);
    q.tip.to = (flying ? AIR_TIP : p.tip) + o.tip;
    if (!flying && o.flap) { // a flap on the seat: fly() gives the beat its size in the air
      q.amp.to = 46;
      q.mean.to = 4;
    }
  }

  /** Her parts are in their place at once: only for the first place, where she is there and does not fly in. */
  function settle() {
    aim();
    for (const k of ['yaw', 'lx']) q[k].x = q[k].to; // lx follows yaw, so aim once more
    aim();
    for (const k in q) { q[k].x = q[k].to; q[k].v = 0; }
    x = seat.x + sin(q.roll.x * DEG) * 0.3 * S;
    y = seat.y - q.sit.x * S;
    vx = vy = 0;
  }

  function goTo(point) {
    const to = { x: keep.x(point.x), y: keep.y(point.y - pose.sit * S) + pose.sit * S };
    quiet = 0;
    if (!placed) {
      placed = true;
      seat = base = to;
      settle();
      return;
    }
    if (hypot(to.x - seat.x, to.y - seat.y) < 0.5) return;
    if (phase === 'sit') base = seat;
    seat = to;
    playing = null;
    offsets = {};
    loop = null;
    turning = false;
    if (abs(seat.x - x) > 0.3 * S) face = sign(seat.x - x);
    if (phase === 'fly') takeRoute(true); // from the present place and speed
    else if (!gather) {
      gather = { t: 0, look: LOOK * tempoOf(pose), T: CROUCH * tempoOf(pose) };
      phase = 'gather';
    }
  }

  /** turning: she is in the air already, so the new route takes hold bit by bit and her speed has no jump. */
  function takeRoute(turning = false) {
    const route = plan({ x, y }, coreOf(seat), box, { size: S, velocity: { x: vx, y: vy } }), way = follower(route.points);
    path = { t: 0, T: route.seconds * tempoOf(pose), turning, d: hypot(seat.x - x, seat.y - pose.sit * S - y), ...way };
    phase = 'fly';
  }

  /** The crouch: she looks, pulls in with the wings up, and leaps on a downstroke. */
  function crouch(dt) {
    const g = gather;
    g.t += dt;
    const c = smooth((g.t - g.look) / max(0.05, (g.T - g.look) * 0.8));
    q.sq.to -= 0.34 * c;
    q.sit.to -= 0.045 * c;
    q.pit.to += 12 * c;
    for (const i of [0, 1]) {
      q['fa' + i].to = lerp(q['fa' + i].to, 52, c);
      q['fe' + i].to = lerp(q['fe' + i].to, 34, c);
      q['ha' + i].to = lerp(q['ha' + i].to, 46, c);
    }
    q.fc.to *= 1 - c;
    q.ft.to = lerp(q.ft.to, 46, c);
    q.roll.to -= face * 6 * c;
    if (g.t < g.T) return;
    gather = null;
    beat = 0;
    q.sq.v += 5.5;
    air = max(air, 0.55);
    vy -= 2.3 * S;
    vx += sign(seat.x - x) * min(1, abs(seat.x - x) / S) * 0.7 * S;
    takeRoute();
  }

  function land() {
    const hit = clamp(vy / S, 0.8, 5);
    phase = 'sit';
    base = seat;
    path = null;
    face = sign(q.yaw.x) || face;
    vx *= 0.2;
    vy = 0;
    hop = hopV = 0;
    q.sq.v -= 1.7 + hit * 0.85;
    q.pit.v += 60;
    leanV += lean * -3;
    play('settle'); // the wings fold
  }

  /** On her seat: a small mass on a spring, with hops. */
  function sit(dt) {
    if (hopV || hop) {
      hopV -= 15 * S * dt;
      hop += hopV * dt;
      if (hop <= 0) { q.sq.v -= clamp(-hopV / S, 0, 5) * 1.05; hop = hopV = 0; }
    }
    const at = gather ? base : seat;
    if (loop) return circle(dt, at);
    if (turning && sign(q.yaw.x) === -face) { // she is past the middle of the turn: now the other side of her is near
      face = -face;
      turning = false;
    }
    const gx = at.x + sin(q.roll.x * DEG) * 0.3 * S; // the body leans from where she sits: the core goes with it
    const gy = at.y - q.sit.x * (1 + 0.55 * clamp(q.sq.x, -0.5, 0.4)) * S - hop;
    vx += (520 * (gx - x) - 36 * vx) * dt;
    x += vx * dt;
    const py = y;
    y = lerp(y, gy, 1 - exp(-dt * 60));
    vy = abs(y - py) < 0.002 ? 0 : (y - py) / dt * 0.5;
    leanV += (150 * -lean - 13 * leanV) * dt;
    lean += leanV * dt;
    lean -= TAU * round(lean / TAU);
  }

  /** The small loop: up and to one side, over the top and back to her seat. */
  function circle(dt, at) {
    loop.t += dt;
    const u = smooth(loop.t / loop.T), px = x, py = y;
    x = at.x + loop.side * LOOP.x * sin(TAU * u);
    y = at.y - q.sit.x * S - LOOP.y * (1 - cos(TAU * u));
    vx = (x - px) / dt;
    vy = (y - py) / dt;
    if (loop.t < loop.T) return;
    loop = null;
    vx = vy = 0;
  }

  /** In the air: the wish becomes a force, the force comes in beats along her axis. */
  function fly(dt) {
    const G = 15 * S;
    path.t += dt;
    const u = min(path.t / path.T, 1), to = path.at(u);
    let fx = 0, fy = 0;
    if (u < 0.98) {
      const next = path.at(u + 0.02);
      fx = (next.x - to.x) / (0.02 * path.T);
      fy = (next.y - to.y) / (0.02 * path.T);
    }
    const off = seat.y - q.sit.x * S - y; // + while she is above the seat
    const down = abs(off) < 0.02 * S || (off < 0 && path.off > 0); // there, or she has just come down through it: a climb is not enough
    path.off = off;
    const slow = hypot(vx, vy) < 8 * S; // a landing stops her at once: it must find her slow and at the seat
    const late = path.t > path.T + 0.14 && hypot(x - seat.x, off) < 0.5 * S;
    if (slow && ((u > 0.8 && down && abs(x - seat.x) < 0.2 * S) || late)) return land();
    const brake = smooth((path.t / path.T - 0.6) / 0.3), grip = path.turning ? lerp(0.1, 1, smooth(path.t / 0.25)) : 1;
    const k = lerp(210, 330, brake) * grip, c = lerp(24, 32, brake) * grip;
    const ax = k * (to.x - x) + c * (fx * 0.97 - vx), ay = -(k * (to.y - y) + c * (fy * 0.97 - vy)) + G; // ay up
    const lift = max(ay, 0.35 * abs(ax)), need = clamp(hypot(ax, lift), 0.25 * G, 4.6 * G);
    const tilt = lerp(0.45, 1.05, smooth(path.d / (3 * S)));
    let bank = clamp(atan2(ax, lift || 1), -tilt, tilt);
    bank += TAU * round((lean - bank) / TAU);
    leanV += (210 * (bank - lean) - 19 * leanV) * dt;
    lean += leanV * dt;
    pull = lerp(pull, need / G, 1 - exp(-dt * 18));
    const glide = path.length > 6 * S && u > 0.42 && u < 0.6; // a short glide in the middle of a long way, wings held up
    q.amp.to = glide ? 12 : lerp(38, 58, clamp(pull / 2.4));
    q.mean.to = glide ? 34 : lerp(7, 0, clamp(pull / 3)) + brake * 14;
    const f = need * lerp(1, push(beat), 0.85 * clamp(q.amp.x / 40)), wasX = vx, wasY = vy;
    // the wings give most of it; what the tilt cannot give fast enough, a light creature may cheat
    vx += (f * sin(lean) + (ax - need * sin(lean)) * 0.8) * dt;
    vy += (G - f * cos(lean) - (ay - need * cos(lean)) * 0.8) * dt;
    if (y < box.y0 + 0.5 * S) vy += (box.y0 + 0.5 * S - y) * 160 * dt; // the sides of the box push her back
    if (x < box.x0 + 0.45 * S && vx < 0) vx += (box.x0 + 0.45 * S - x) * 90 * dt;
    if (x > box.x1 - 0.45 * S && vx > 0) vx -= (x - box.x1 + 0.45 * S) * 90 * dt;
    const turn = min(1, TURN * dt / (hypot(vx - wasX, vy - wasY) || 1));
    vx = wasX + (vx - wasX) * turn;
    vy = wasY + (vy - wasY) * turn;
    const most = min(1, TOP / (hypot(vx, vy) || 1));
    vx *= most;
    vy *= most;
    x += vx * dt;
    y += vy * dt;
  }

  function play(name) {
    playing = { keys: GESTURE[name], i: -1, left: 0 };
    offsets = {};
  }

  /** The clock of the running gesture, and what waits for her arrival. */
  function mind(dt) {
    if (playing) {
      playing.left -= dt;
      while (playing && playing.left <= 0) {
        const key = playing.keys[++playing.i];
        if (!key) { playing = null; offsets = {}; break; }
        playing.left += key[0];
        offsets = key[1];
        const up = offsets.bounce ? sqrt(30 * S * offsets.bounce) : (offsets.hop ?? 0) * S; // sit() pulls her down with 15 * S
        if (up && phase === 'sit') { hopV = up; q.sq.v += 2.4; beat = 0; }
        if (offsets.turn && phase === 'sit') turning = true;
        if (offsets.loop && phase === 'sit') loop = { t: 0, T: key[0], side: loopSide };
      }
    }
    if (phase === 'sit' && !playing && !hop && waiting.length) play(waiting.shift());
  }

  function tick(dt) {
    mind(dt);
    aim();
    const flying = phase === 'fly';
    if (gather) crouch(dt);
    const airTo = phase === 'fly' ? 1 : offsets.flap ?? 0;
    air += (airTo - air) * (1 - exp(-dt * (airTo > air ? 26 : 9)));
    if (air < 0.004 && !airTo) air = 0;
    if (phase === 'fly') fly(dt);
    else sit(dt);
    if (flying) q.sq.to += clamp(hypot(vx, vy) / S * 0.02, 0, 0.24);
    live += dt * (flying ? 1 : 0.35);
    for (const k in q) {
      const s = q[k], [w, z] = SPRING[k];
      s.v += (w * w * (s.to - s.x) - 2 * z * w * s.v) * dt;
      s.x += s.v * dt;
    }
    beat += dt * (64 / max(S, 32)) ** 0.28 * (flying ? 8 * (0.74 + 0.28 * pull) : 9.5) * (1 + noise(live * 2.1, 11) * 0.08);
    // the last guard: she never leaves the box
    if (x < box.x0 || x > box.x1) { x = clamp(x, box.x0, box.x1); vx = 0; }
    if (y < box.y0 || y > box.y1) { y = clamp(y, box.y0, box.y1); vy = 0; }
    const small = (k) => (k === 'sit' || k === 'sq' || k === 'glow' || k === 'lx' || k === 'ly' ? 0.03 : 1.6);
    const calm = phase === 'sit' && !playing && !loop && !turning && !waiting.length && air === 0 && !hop && abs(vx) + abs(vy) < 0.4 && abs(leanV) < 0.02
      && Object.keys(q).every((k) => abs(q[k].v) < small(k));
    quiet = calm ? quiet + dt : 0;
  }

  /** A flap on her seat keeps the wings above the edge, also in a hop: it is so far below her core, in S. */
  const floorOf = () => (phase === 'sit' && offsets.flap !== undefined ? (seat.y - y) / S : undefined);

  /** What drawBody takes. The pose gives each side of her wings as its own angle. */
  function state() {
    const n = near(), f = 1 - n;
    const parts = Object.fromEntries(['he', 'ft', 'ht', 'fc', 'hc', 'veil', 'sq', 'sit', 'glow', 'tip', 'ly', 'pit'].map((k) => [k, q[k].x]));
    return {
      x, y, vx, vy, size: S, face, phase,
      roll: lean / DEG + q.roll.x,
      pose: {
        ...parts,
        fa: 0, nfa: q['fa' + n].x, ffa: q['fa' + f].x,
        fe: 0, nfe: q['fe' + n].x, ffe: q['fe' + f].x,
        ha: 0, nha: q['ha' + n].x, fha: q['ha' + f].x,
        yaw: face * q.yaw.x, roll: face * q.roll.x, lx: face * (q.lx.x - sin(q.yaw.x * DEG) * 0.55),
      },
      wings: { air: clamp(air), floor: floorOf(), beat, amp: q.amp.x, mean: q.mean.x, speed: { fa0: q.fa0.v, fa1: q.fa1.v, ha0: q.ha0.v, ha1: q.ha1.v } },
      resting: quiet > 0.08,
    };
  }

  return {
    goTo,
    /** The page moved under her seat: she rides along at once, without a flight. False when the seat did not move. */
    ride(point) {
      const dx = point.x - seat.x, dy = point.y - seat.y;
      if (abs(dx) < 0.05 && abs(dy) < 0.05) return false;
      const same = base === seat;
      seat = { x: point.x, y: point.y };
      if (same) base = seat;
      if (phase === 'fly') path?.shift(dx, dy); // on the way: the end of the route moves with the seat
      else if (same) {
        x += dx;
        y += dy;
      }
      return true;
    },
    /** A new size or a new box. */
    resize(next, px = S) {
      if (px !== S) quiet = 0;
      S = px;
      box = next;
      keep = inside(box, S);
    },
    /** side: 1 or -1, where her loop goes. */
    gesture(name, { side = 1 } = {}) {
      if (!GESTURE[name]) return;
      quiet = 0;
      loopSide = side;
      if (phase === 'sit') play(name);
      else waiting.push(name);
    },
    setPose(next) {
      pose = next;
      quiet = 0;
    },
    step(dt) {
      const time = clamp(dt, 0, 0.25), n = ceil(time * 120 - 1e-6);
      for (let i = 0; i < n; i++) tick(time / n);
      return state();
    },
    get resting() { return quiet > 0.08; },
  };
}
