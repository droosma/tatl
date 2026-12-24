/**
 * The Tatl fairy: a small light with four wings. No face, no limbs: posture, timing and light say everything. Original art.
 *
 * Five layers, from slow to fast, add up to one pose per step:
 *   place      where she is and where she goes: sit, gather, fly, hover
 *   mood       a posture (POSE) and a light (HEX); a new light starts in her core and pours outward
 *   gesture    a short list of key poses, as data (GESTURE); habits are gestures she does by herself, ever more rarely (HABITS)
 *   attention  what she looks at
 *   body       every channel is a damped spring, so her parts start and stop at different times
 * She flies because her wings push: a controller asks for a force, the beat gives it in pulses along her body axis.
 *
 * Two canvases in the stage. The lower one holds light only and is blended (multiply on paper, screen at night), so light never fades a text.
 * Append both to the element that holds the page itself (not to an isolated overlay), otherwise the blend has nothing to work on.
 * Lengths are in units of S, her size in pixels. Angles are in degrees. Body axes: X to her side, Y up, Z out of her front.
 */
export const MOODS = ['rest', 'listen', 'think', 'ask', 'done', 'trouble', 'sleep'];

const TAU = Math.PI * 2, DEG = Math.PI / 180;
const { sin, cos, abs, min, max, hypot, atan2, exp, sqrt, sign, floor } = Math;
const clamp = (v, a = 0, b = 1) => min(b, max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const isEl = (o) => !!o && o.nodeType === 1;

/* ================================ color: OKLab, so that a mix keeps its light ================================ */
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => Math.round(255 * clamp(c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
function lab(hex) {
  const n = parseInt(hex.slice(1), 16), r = lin((n >> 16) / 255), g = lin((n >> 8 & 255) / 255), b = lin((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function css([L, A, B], a = 1) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return `rgba(${gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)},${gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)},${gam(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)},${clamp(a).toFixed(4)})`;
}
const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// [hot, main, edge, ink]: the white-hot middle, the mood, the hue it turns to where the light runs out, and the fine line that holds her shape.
const HEX = {
  dark: {
    rest: ['#FFF9E6', '#FFD071', '#FF9B52', '#FFE9BC'], listen: ['#F0FBFF', '#6CCBFF', '#5B7CFF', '#CDEBFF'], think: ['#FAF2FF', '#B795FF', '#F07BE0', '#E6D8FF'], ask: ['#FFFBE0', '#FFC02E', '#FF8420', '#FFE7A6'],
    done: ['#F2FFF6', '#6FEBB0', '#37C6D8', '#CFFBE3'], trouble: ['#FFE3D2', '#FF6A4D', '#B3205A', '#FFB6A0'], sleep: ['#FAFCFF', '#C4CEE8', '#7F8FC9', '#DCE4FA'],
  },
  // On paper the light is pigment: clear and saturated, never lighter than the sheet, never grey. The ink is a dark of the same hue.
  light: {
    rest: ['#FFFBE0', '#FFBE1F', '#F08A12', '#8A4E00'], listen: ['#F1FBFF', '#2FA9FF', '#4F60FF', '#123F9C'], think: ['#FBF5FF', '#9560FF', '#DD4FC6', '#4A1FA0'], ask: ['#FFFAD6', '#FFA200', '#FF6B0F', '#8E3A00'],
    done: ['#F2FFF8', '#16C686', '#0E9FC0', '#04604A'], trouble: ['#FFEFE7', '#F0492F', '#A81552', '#7A0F2C'], sleep: ['#FBFCFF', '#8F9FD6', '#6A6FC4', '#3E4688'],
  },
};
const PAL = {};
for (const th of ['dark', 'light']) { PAL[th] = {}; for (const m of MOODS) PAL[th][m] = HEX[th][m].map(lab); }

/* ================================ how each mood holds itself ================================
   A wing turns on its hinge around a stroke axis. fa/ha: angle of the front and hind pair, 0 spread to the side, 90 folded behind her. fe/he: raised in the plane of the wing.
   ft/ht: where the fold goes, + up and back, - down and back. fc/hc: how far the wing curves along its length, + up and over her.
   The prefix n is an extra for the front wing nearest to you, f for the one on the far side: that is the side she faces. yaw: turned away from you. pit: tipped forward. roll: leans the way she faces. sit: height of the core over the edge.
    veil: 1 lays the front wings over her like a leaf. tip: the end of her wisp, + up. ly: where the light in her core sits, + low, - high. */
const POSE = {
  rest: { fa: 68, fe: -2, ft: 20, fc: 42, ha: 66, he: -24, ht: 0, hc: 34, yaw: 48, pit: 4, roll: 0, sit: 0.205, glow: 0.8, tip: 44, ly: -0.1 },
  listen: { fa: 26, fe: 40, ft: 34, fc: 16, ha: 62, he: -20, ht: 0, hc: 30, yaw: 42, pit: 12, roll: 19, sit: 0.235, glow: 0.92, tip: 10, ly: 0 },
  think: { fa: 58, fe: 16, ft: 30, fc: 30, ha: 58, he: -16, ht: 6, hc: 30, yaw: 42, pit: -4, roll: -9, sit: 0.225, glow: 0.9, tip: 50, ly: -0.25 },
  ask: { fa: 70, fe: -8, ft: 14, fc: 40, ffa: -62, ffe: 76, ha: 62, he: -24, ht: 0, hc: 30, yaw: 30, pit: -6, roll: 7, sit: 0.245, glow: 1.1, tip: 46, ly: -0.3 },
  done: { fa: 26, fe: 34, ft: 40, fc: 20, ha: 24, he: -18, ht: 20, hc: 20, yaw: 36, pit: -6, roll: 0, sit: 0.24, glow: 1.1, tip: 54, ly: -0.25 },
  trouble: { fa: 66, fe: -14, ft: 10, fc: -60, ffa: -22, ffe: -14, ha: 62, he: -50, ht: 0, hc: -6, yaw: 44, pit: 10, roll: 5, sit: 0.25, glow: 0.5, tip: -10, ly: 0.65 },
  sleep: { fa: 84, fe: 14, ft: 4, fc: -20, ha: 82, he: -24, ht: 0, hc: 0, yaw: 70, pit: 0, roll: 0, sit: 0.17, glow: 0.36, tip: 84, ly: 0.3, veil: 1 },
};
const AIR = { fe: 33, ft: 46, fc: 0, he: -25, ht: 44, hc: 0, tip: -10 }; // the hinge while she flies
const ZERO = { fa: 0, fe: 0, ft: 0, fc: 0, ha: 0, he: 0, ht: 0, hc: 0, nfa: 0, nfe: 0, nha: 0, ffa: 0, ffe: 0, yaw: 0, pit: 0, roll: 0, sit: 0, glow: 0, tip: 0, lx: 0, ly: 0, sq: 0, veil: 0 };
/** Spring per channel: [speed rad/s, damping]. Under 0.6 it overshoots. */
const SPRING = {
  fa0: [15, 0.55], fa1: [13.5, 0.55], fe0: [16, 0.55], fe1: [14.5, 0.55], ha0: [12, 0.55], ha1: [11, 0.55], he: [11, 0.6], ft: [11, 0.7], ht: [10, 0.7], fc: [8.5, 0.75], hc: [8, 0.75], veil: [7, 0.8],
  yaw: [10, 0.75], pit: [12, 0.6], roll: [9, 0.62], sit: [11, 0.65], glow: [8, 0.85], tip: [8, 0.55], lx: [17, 0.8], ly: [15, 0.8], sq: [19, 0.4], amp: [14, 0.9], mean: [12, 0.8],
};
const TEMPO = { trouble: 1.25, sleep: 1.3 };

/* ================================ gestures: [seconds, { channel: offset }] ================================
   hop: jump, in S per second. flap: wings beat. dust: grains of light. yaw, roll and lx count the way she faces. */
const wave = (v) => [0.13, { ffa: -6, ffe: 8 + v, pit: -5, roll: -7, glow: 0.35, ly: -0.3 }];
const GESTURE = {
  settle: [[0.13, { fa: -46, fe: 26, ha: -40, sq: -0.12 }], [0.12, { fa: -18, fe: 10, ha: -20 }], [0.12, { fa: 7, ha: 6 }], [0.25, {}]],
  nod: [[0.12, { pit: -8, sq: 0.1, ly: -0.5, fa: -6 }], [0.15, { pit: 26, sq: -0.2, ly: 1, sit: -0.02, fa: 8, glow: 0.15 }], [0.14, { pit: -6, sq: 0.06, ly: -0.2 }], [0.13, { pit: 16, sq: -0.1, ly: 0.7 }], [0.3, {}]],
  shake: [[0.12, { yaw: -40, sq: -0.08, fa: -14 }], [0.14, { yaw: -88, lx: -0.8, roll: -12, fa: -14 }], [0.15, { yaw: 14, lx: 0.6, roll: 12, fa: -14 }], [0.15, { yaw: -78, lx: -0.7, roll: -10, fa: -10 }], [0.15, { yaw: -8, lx: 0.4, roll: 6 }], [0.3, { ly: 0.2 }]],
  greet: [[0.13, { sq: -0.24, sit: -0.03, yaw: -20 }], [0.22, { hop: 3.1, sq: 0.18, yaw: -20, ffa: -62, ffe: 70, flap: 0.7, dust: 5, glow: 0.4 }], ...[30, -8, 30, -6, 26].map((v) => [0.13, { yaw: -20, roll: -8, ffa: -64, ffe: 66 + v, fa: -4, pit: -6, glow: 0.35, ly: -0.3 }]), [0.3, { ffa: -20, ffe: 24 }]],
  bow: [[0.2, { fa: -30, fe: 14, ha: -20, sq: 0.12, pit: -10, ly: -0.6, yaw: -10 }], [0.42, { fa: 34, fe: -44, ha: 28, he: -14, sq: -0.16, pit: 30, roll: 30, sit: -0.07, ly: 1, glow: -0.1 }], [0.24, { pit: 24, roll: 26, sit: -0.06, ly: 0.9, fa: 32, fe: -40, ha: 26, he: -12 }], [0.3, { fa: -4, sq: 0.06, pit: -4 }]],
  startle: [[0.1, { hop: 4.4, flap: 1, sq: 0.24, fa: -60, fe: 30, ha: -50, roll: -22, glow: 0.7, dust: 9 }], [0.22, { flap: 0.9, fa: -50, fe: 26, ha: -40, roll: -20, glow: 0.45, lx: 0.8 }], [0.3, { fa: -36, fe: 18, ha: -26, roll: -12, glow: 0.15, lx: 0.8, sq: -0.05 }], [0.35, { fa: -14, roll: -5, lx: 0.5 }]],
  // habits at rest
  look: [[0.5, { yaw: -64, lx: -0.7, ly: -0.2, roll: -4, fa: -8 }], [0.45, { yaw: -84, lx: -0.8, ly: 0.1, roll: -5, fa: -8 }], [0.5, { lx: 0.4, ly: 0.2, roll: 3 }]],
  peek: [[0.2, { sq: 0.08, pit: -4 }], [0.8, { roll: 24, pit: 14, ly: 0.9, lx: 0.5, fa: -16, fe: 10, ha: -6, tip: 20 }], [0.25, { roll: -5, sq: 0.05 }], [0.25, {}]],
  stretch: [[0.35, { nfa: -20, roll: -4 }], [0.7, { nfa: -58, nfe: 34, fc: -14, roll: -12, pit: -8, glow: 0.14, ly: -0.4, sq: 0.08 }], [0.15, { nfa: 10, sq: -0.06 }], [0.3, {}]],
  flick: [[0.07, { fa: -26, ha: -20 }], [0.08, { fa: 10, ha: 6 }], [0.08, { fa: -16, ha: -14 }], [0.25, {}]],
  breath: [[0.9, { sq: 0.09, fa: -8, ha: -7, glow: 0.2, sit: 0.012 }], [0.9, { sq: -0.03, glow: -0.04 }]],
  curl: [[0.3, { tip: 60, ly: 0.4 }], [0.3, { tip: -30, ly: 0.6, roll: 5 }], [0.3, { tip: 40 }], [0.2, {}]],
  // listen
  perk: [[0.1, { sq: -0.12, roll: -10 }], [0.26, { sq: 0.16, fa: -20, fe: 20, roll: -14, pit: -14, glow: 0.2 }], [0.3, {}]],
  catch: [[0.5, { arcs: 3, roll: 3, fe: 5 }], [0.5, { roll: 6, fe: 9, glow: 0.12, pit: 4 }], [0.45, { fe: 3 }]],
  // ask: a raised wing is a raised hand
  hand: [[0.13, { sq: -0.24, sit: -0.03, ffa: 40, ffe: -50 }], [0.2, { hop: 2.7, sq: 0.18, ffa: -6, ffe: 14, glow: 0.4, flap: 0.5, ly: -0.4, dust: 2 }], wave(-26), wave(14), wave(-24), wave(12), [0.4, { ffe: 4, glow: 0.15 }], [0.2, {}]],
  // trouble
  sigh: [[0.7, { sit: 0.035, sq: 0.1, pit: -10, fa: -10, fe: 14, fc: 18, ly: -0.5, glow: 0.12 }], [0.2, { sit: 0.03, sq: 0.08, pit: -8, fe: 12, fc: 14, glow: 0.1 }], [0.9, { sit: -0.02, sq: -0.14, pit: 8, ly: 0.2, glow: -0.14, fe: -4 }], [0.5, {}]],
  drop: [[0.09, { sq: -0.2, fa: -30, fe: 40, fc: 40, glow: 0.4 }], [0.3, { sq: 0.05, fa: -20, fe: 26, fc: 30, sit: 0.03 }], [0.5, { sq: -0.12, sit: -0.01 }], [0.4, {}]],
  try: [[0.35, { nfa: -20, nfe: 26, fc: 24, ly: -0.7, glow: 0.12, sit: 0.02 }], [0.2, { nfa: -14, nfe: 18, fc: 20, ly: -0.6, glow: 0.08 }], [0.6, { ly: 0.1, glow: -0.04 }], [0.3, {}]],
  // sleep
  nestle: [[0.55, { fa: -40, fe: 18, fc: 44, veil: -1.4, sq: 0.18, pit: -14, ly: -0.8, sit: 0.07, glow: 0.34, yaw: -24, ha: -26, he: 10, hc: 20 }], [0.35, { fa: -6, fe: 6, fc: 20, veil: -1, sq: 0.04, ly: 0, sit: 0.03, glow: 0.14 }], [0.8, { sq: -0.1, veil: -0.1 }], [0.6, {}]],
  slumber: [[1.7, { sq: 0.12, glow: 0.24, sit: 0.012, ly: -0.12, veil: -0.06, he: 3 }], [2, { sq: -0.02, glow: -0.03 }], [0.3, {}]],
  twitch: [[0.08, { nfe: 9 }], [0.1, { nfe: -4 }], [0.08, { nfe: 6, tip: 20 }], [0.3, {}]],
};
/** enter: the gesture when the mood begins. every: pause between habits in seconds, it grows with `slow`. list: [gesture, weight]. */
const HABITS = {
  rest: { enter: 'flick', every: [10, 16], slow: 1.16, list: [['look', 3], ['breath', 3], ['flick', 2], ['peek', 2], ['stretch', 1.6], ['curl', 1.6]] },
  listen: { enter: 'perk', every: [2.6, 4.6], slow: 1.22, list: [['catch', 1]] },
  think: { enter: null, every: [3.4, 5.2], slow: 1.28, list: [['write', 1]] },
  ask: { enter: 'hand', every: [3, 4.2], slow: 1.55, list: [['hand', 3], ['peek', 1]] },
  done: { enter: null, every: [3, 4], slow: 1, list: [['flick', 1]] },
  trouble: { enter: 'drop', every: [16, 28], slow: 1.4, list: [['try', 2], ['sigh', 1]] },
  sleep: { enter: 'nestle', every: [5, 8], slow: 1.05, list: [['slumber', 8], ['twitch', 1]] },
};
const MOST = 60; // seconds: she never waits longer than this before a small sign of life

/* ================================ wings: outline in (span, chord), chord 0 on the hinge line, + to the rear edge ================================ */
const bez = (p, n) => { const o = []; for (let i = 0; i + 3 < p.length; i += 3) for (let k = 0; k < n; k++) { const t = k / n, q = 1 - t, [a, b, c, d] = p.slice(i, i + 4); o.push([0, 1].map((j) => q * q * q * a[j] + 3 * q * q * t * b[j] + 3 * q * t * t * c[j] + t * t * t * d[j])); } o.push(p.at(-1)); return o; };
const WING = {
  fore: { len: 0.6, hx: 0.036, hy: 0.035, lag: 0, front: bez([[0, -0.012], [0.28, -0.1], [0.72, -0.19], [1, 0.02]], 12), back: bez([[1, 0.02], [1, 0.12], [0.84, 0.21], [0.62, 0.2], [0.36, 0.185], [0.16, 0.06], [0, 0.016]], 8) },
  hind: { len: 0.42, hx: 0.03, hy: -0.03, lag: 0.17, front: bez([[0, -0.012], [0.3, -0.13], [0.76, -0.16], [1, 0.1]], 10), back: bez([[1, 0.1], [0.98, 0.21], [0.78, 0.27], [0.56, 0.24], [0.32, 0.2], [0.12, 0.08], [0, 0.016]], 7) },
};
/** A soft white print of a wing: the eye keeps it while the wing is gone. Drawn once, colored on the fly. */
function softPrint(w) {
  const K = 128, pad = 34, c = document.createElement('canvas'); c.width = K + pad * 2; c.height = Math.round(K * 0.5) + pad * 2;
  const g = c.getContext('2d'), oy = pad + K * 0.17, FAR = 4 * c.width; // the shape is outside, only its shadow falls on the canvas: works in every browser, ctx.filter does not
  g.shadowColor = 'rgba(255,255,255,.9)'; g.shadowBlur = K * 0.13; g.shadowOffsetX = FAR; g.fillStyle = '#fff'; g.beginPath();
  for (const [u, v] of [...w.front, ...w.back]) g.lineTo(pad + u * K - FAR, oy + v * K);
  g.fill();
  return { c, ox: pad / K, oy: oy / K, w: c.width / K, h: c.height / K };
}
const DOWN = 0.41; // the part of a beat that is downstroke: faster than the way back
const stroke = (p) => { p -= floor(p); return p < DOWN ? cos(Math.PI * p / DOWN) : -cos(Math.PI * (p - DOWN) / (1 - DOWN)); }; // +1 up and back, -1 down and forward
const push = (p) => { p -= floor(p); return p < DOWN ? 0.3 + 3.42 * sin(Math.PI * p / DOWN) ** 2 : 0.3; }; // force of a beat, mean 1

function mulberry(a) { return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

/**
 * @param {HTMLElement} stage  a positioned element that holds the page: her canvases are appended to it
 * @param {{size?:number, mood?:string, theme?:'auto'|'light'|'dark', still?:boolean, manual?:boolean, seed?:number}} opts
 */
export function createFairy(stage, opts = {}) {
  const manual = !!opts.manual, rnd = mulberry((opts.seed ?? Math.random() * 1e9) | 0), rand = (a, b) => a + rnd() * (b - a);
  const table = Array.from({ length: 256 }, () => rnd() * 2 - 1);
  const n1 = (x) => { const i = floor(x), f = x - i; return lerp(table[i & 255], table[i + 1 & 255], f * f * f * (f * (f * 6 - 15) + 10)); };
  const noise = (x, ch = 0) => n1(x + ch * 37.7) * 0.72 + n1(x * 2.37 + ch * 91.3 + 11) * 0.36; // two octaves with an odd ratio: no period that you can count

  const mqStill = matchMedia('(prefers-reduced-motion: reduce)'), mqDark = matchMedia('(prefers-color-scheme: dark)');
  let themeOpt = opts.theme ?? 'auto', stillOpt = !!opts.still;
  const isDark = () => { const t = themeOpt !== 'auto' ? themeOpt : stage.closest('[data-theme]')?.dataset.theme; return t === 'dark' || (t !== 'light' && mqDark.matches); };
  let still = stillOpt || mqStill.matches, dark = isDark();

  if (getComputedStyle(stage).position === 'static') stage.style.position = 'relative';
  const layer = (z) => { const c = document.createElement('canvas'); c.setAttribute('aria-hidden', 'true'); c.dataset.fairy = z ? 'body' : 'light'; c.style.cssText = `position:absolute;left:0;top:0;pointer-events:none;display:block;z-index:${z ? 6 : 5}`; stage.append(c); return c; };
  const glowCanvas = layer(0), canvas = layer(1), lx = glowCanvas.getContext('2d'), ctx = canvas.getContext('2d');
  const DPR = clamp(window.devicePixelRatio || 1, 1, 2), LQ = 0.5; // light is soft: it needs few pixels
  const print = { fore: softPrint(WING.fore), hind: softPrint(WING.hind) }, wc = document.createElement('canvas'), wg = wc.getContext('2d'), hc = document.createElement('canvas'), hg = hc.getContext('2d'), dabs = {};

  /* ---------------- state ---------------- */
  let S = clamp(opts.size ?? 64, 16, 400), goal = S; // goal: the size she is growing or shrinking to
  let mood = MOODS.includes(opts.mood) ? opts.mood : 'rest', fronts = [{ mood, r: 99 }], shown = mood; // fronts: moods from old to new, r is how far the new light has come. shown: the mood her body has taken up
  let W = 0, H = 0, winX = 0, winY = 0, cw = 0, ch = 0, dirty = null, dirtyL = null, drawnX = 0, drawnY = 0, wipe = true;
  let t = 0, mode = 'sit', x = 0, y = 0, vx = 0, vy = 0, lean = 0, leanV = 0, beat = 0, air = 0, pull = 1, face = 1, hop = 0, hopV = 0, spin = 0, spinV = 0;
  let seat = null, base = null, back = null, path = null, gather = null, after = [], gesture = null, off = {}, look = null, pointer = null, interest = 0, bored = -9;
  let level = 0, heard = 0, heardAt = -9, arcs = [], ink = [], pen = null, motes = [], trail = [], lits = [], litAge = 9, hoverAge = 0, moodAt = 0, habits = 0, nextHabit = 2, entering = false, quiet = 0, live = 0, flash = 0, seenAlpha = 1, written = 0, placed = false;
  const q = {}; for (const k in SPRING) q[k] = { x: 0, v: 0, to: 0 };
  const tail = Array.from({ length: 8 }, () => ({ x: 0, y: 0, vx: 0, vy: 0 }));
  const small = () => 1 - smooth((S - 26) / 30); // 1 at 24 px: a larger core, broader wings, fewer lines
  const coreR = () => S * lerp(0.112, 0.15, small());

  /* ================================ places ================================ */
  const stageBox = () => stage.getBoundingClientRect();
  function rectOf(el, s = stageBox()) { const r = el.getBoundingClientRect(); return { x: r.left - s.left - stage.clientLeft, y: r.top - s.top - stage.clientTop, w: r.width, h: r.height }; }
  /** The part of the stage that you can see, in stage pixels. */
  function windowBox(s = stageBox()) { const x0 = clamp(-s.left, 0, W), y0 = clamp(-s.top, 0, H); if (min(H, innerHeight - s.top) - y0 < goal || min(W, innerWidth - s.left) - x0 < goal) return { x0: 0, y0: 0, x1: max(W, 1), y1: max(H, 1) }; /* the whole stage is out of sight */ return { x0, y0, x1: max(x0 + 1, min(W, innerWidth - s.left)), y1: max(y0 + 1, min(H, innerHeight - s.top)) }; }
  /** The part of el that its scrolling parents let through. */
  function clipOf(el) { const s = stageBox(), c = { x0: 0, y0: 0, x1: W, y1: H }; for (let p = el.parentElement; p && p !== stage; p = p.parentElement) { const o = getComputedStyle(p); if (o.overflowY !== 'visible' || o.overflowX !== 'visible') { const r = rectOf(p, s); c.x0 = max(c.x0, r.x); c.y0 = max(c.y0, r.y); c.x1 = min(c.x1, r.x + r.w); c.y1 = min(c.y1, r.y + r.h); } } return c; }
  /** Everything she must not cover: lines of text and things you can press, in the visible part of the stage. */
  function obstacles(except) {
    const s = stageBox(), win = windowBox(s), out = [], range = document.createRange();
    const add = (r, w) => { const o = { x: r.left - s.left, y: r.top - s.top, w: r.width, h: r.height, k: w }; if (o.w > 1 && o.h > 1 && o.x < win.x1 && o.y < win.y1 && o.x + o.w > win.x0 && o.y + o.h > win.y0) out.push(o); };
    const walk = document.createTreeWalker(stage, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) => {
      if (n.nodeType === 3) return n.data.trim() ? 1 : 2;
      if (n === canvas || n === glowCanvas || n.dataset?.air !== undefined) return 2; // data-air: she may fly through it (a page with only strokes)
      const r = n.getBoundingClientRect(); if (r.height && (r.bottom < s.top + win.y0 - S || r.top > s.top + win.y1 + S) && getComputedStyle(n).overflow !== 'visible') return 2; // out of sight, with all that is in it
      if (n !== except && /^(BUTTON|A|INPUT|SELECT|TEXTAREA|IMG|svg)$/.test(n.nodeName) && !(except && n.contains(except))) { add(r, 0.8); }
      return 1;
    });
    for (let n = walk.nextNode(), i = 0; n && i < 4000; n = walk.nextNode(), i++) if (n.nodeType === 3) { range.selectNodeContents(n); for (const r of range.getClientRects()) add(r, 1); }
    return out;
  }
  const cover = (a, list) => { let c = 0; for (const o of list) { const w = min(o.x + o.w, a.x1) - max(o.x, a.x0), h = min(o.y + o.h, a.y1) - max(o.y, a.y0); if (w > 0 && h > 0) c += o.k * w * h; } return c / (goal * goal); };
  /** A place on el. A small empty element is a slot: she sits on its bottom line. Else the spot on the top edge where she covers the least, wings to the free side. */
  function seatOn(el, want) {
    const r = rectOf(el), G = goal, win = windowBox(), cs = getComputedStyle(el), radius = min(parseFloat(cs.borderTopLeftRadius) || 0, r.w / 2, r.h / 2);
    if (el.dataset.perch === 'slot' || (!el.textContent.trim() && !el.children.length && r.w <= 2.4 * G && r.h <= 2.4 * G)) { const f = want || (r.x + r.w / 2 < W * 0.5 ? 1 : -1); return { el, slot: true, x: r.x + r.w / 2, y: r.y + r.h - 1, dx: r.w / 2, dy: r.h - 1, face: f, x0: r.x - G, x1: r.x + r.w + G }; }
    const obs = obstacles(el), pad = min(r.w / 2, max(radius * 0.8, 0.24 * G)); let best = null;
    const attempt = (px, py, dy, extra) => { for (const f of [-1, 1]) {
      const inward = f === (px > r.x + r.w / 2 ? -1 : 1), body = { x0: px - (f > 0 ? 0.6 : 0.36) * G, x1: px + (f > 0 ? 0.36 : 0.6) * G, y0: py - 0.72 * G, y1: py - 1 };
      let cost = extra + 8 * cover(body, obs) + (inward ? 0 : 0.12) + (want && f !== want ? 0.4 : 0); cost += 3 * (max(0, win.x0 - body.x0) + max(0, body.x1 - win.x1) + max(0, win.y0 - body.y0)) / G;
      if (!best || cost < best.cost - 1e-6) best = { el, x: px, y: py, dx: px - r.x, dy, face: f, cost, x0: dy ? px - G : r.x, x1: dy ? px + G : r.x + r.w };
    } };
    for (let i = 0; i <= 28; i++) attempt(lerp(r.x + r.w - pad, r.x + pad, i / 28), r.y, 0, i * 0.006);
    if (best.cost > 0.5) { attempt(r.x + r.w + 0.42 * G, r.y + r.h, r.h, 0.45); attempt(r.x - 0.42 * G, r.y + r.h, r.h, 0.5); } // no room on top: next to it, on its base line
    return best;
  }
  /** The page moved under her: she rides along at once. */
  function follow() { const a = mode === 'gather' && base !== seat ? ride(base, true) : false; return ride(seat, mode === 'sit' || (mode === 'gather' && base === seat)) || a; }
  function ride(seat, carry) {
    if (!seat?.el) return false;
    if (!seat.el.isConnected) { seat.el = null; seat.free = true; if (mode === 'sit') { seat.y -= 0.4 * S; mode = 'hover'; hoverAge = 0; back = null; } return true; } // her seat is gone: she is in the air
    const r = rectOf(seat.el), nx = r.x + clamp(seat.dx, seat.dy ? -9e9 : 0, seat.dy ? 9e9 : r.w), ny = r.y + (seat.slot ? r.h - 1 : seat.dy ? r.h : 0), dx = nx - seat.x, dy = ny - seat.y;
    if (abs(dx) < 0.05 && abs(dy) < 0.05) return false;
    seat.x = nx; seat.y = ny; seat.x0 += dx; seat.x1 += dx; litAge = 9;
    if (carry) { x += dx; y += dy; for (const l of [tail, ink, motes]) for (const o of l) { o.x += dx; o.y += dy; } }
    else if (path && !path.loop) path.shift(dx, dy);
    return true;
  }
  function measureLit() {
    litAge = 0; lits = []; const s = stageBox(), own = seat?.el && !seat.slot && !seat.dy ? seat.el : null, els = new Set(stage.querySelectorAll('[data-lit]')); if (own) els.add(own);
    for (const el of els) { const r = rectOf(el, s); if (r.w && hypot(max(r.x - x, 0, x - r.x - r.w), max(r.y - y, 0, y - r.y - r.h)) < 3 * S) { const cs = getComputedStyle(el), bare = /, 0\)$|^transparent$/.test(cs.backgroundColor) && cs.backgroundImage === 'none' && !parseFloat(cs.borderTopWidth) && cs.boxShadow === 'none'; lits.push({ ...r, bare, own: el === own, holds: el !== own && !!own && el.contains(own), r: min(parseFloat(cs.borderTopLeftRadius) || 0, r.w / 2, r.h / 2) }); } } // bare: no face of its own, so no edge to light
  }

  /* ================================ the way through the page ================================ */
  /** Of many arcs from a to b, the one that crosses the least text. Every control point is inside the window, so the whole arc is. */
  function route(a, b, v, land) {
    const win = windowBox(), M = 0.62 * goal, cell = 12, gw = Math.ceil((win.x1 - win.x0) / cell) + 1, gh = Math.ceil((win.y1 - win.y0) / cell) + 1, map = new Float32Array(gw * gh), grow = 0.26 * goal;
    for (const o of obstacles()) { const x0 = max(0, floor((o.x - grow - win.x0) / cell)), x1 = min(gw - 1, floor((o.x + o.w + grow - win.x0) / cell)), y0 = max(0, floor((o.y - grow - win.y0) / cell)), y1 = min(gh - 1, floor((o.y + o.h + grow - win.y0) / cell)); for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) map[j * gw + i] = max(map[j * gw + i], o.k); }
    const inX = (n) => clamp(n, win.x0 + M, max(win.x0 + M, win.x1 - M)), inY = (n) => clamp(n, win.y0 + M, max(win.y0 + M, win.y1 - 0.3 * goal));
    const d = hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / d, uy = (b.y - a.y) / d, up = clamp(0.2 * d, 0.3 * goal, 1.5 * goal), far = hypot(v.x, v.y) > goal; let best = null;
    const bows = [0, 0.12, -0.12, 0.25, -0.25, 0.4, -0.4, 0.6, -0.6, 0.85, -0.85, 1.15, -1.15];
    for (const m of bows) for (const n of d < 1.6 * goal ? [m] : [m, m * 0.35, m * 1.5]) {
      const p1 = { x: inX(a.x + ux * d * 0.26 - uy * m * d + (far ? v.x * 0.12 : 0)), y: inY(a.y + uy * d * 0.26 + ux * m * d - up * (far ? 0.4 : 1) + (far ? v.y * 0.12 : 0)) };
      const p2 = { x: inX(b.x - ux * d * 0.2 - uy * n * d), y: inY(b.y - uy * d * 0.2 + ux * n * d - (land ? up * 0.8 + 0.25 * goal : 0)) }, pts = []; let len = 0, cost = 0;
      for (let i = 0; i <= 28; i++) {
        const e = i / 28, r = 1 - e, w = [r * r * r, 3 * r * r * e, 3 * r * e * e, e * e * e], P = { x: w[0] * a.x + w[1] * p1.x + w[2] * p2.x + w[3] * b.x, y: w[0] * a.y + w[1] * p1.y + w[2] * p2.y + w[3] * b.y, s: 0 };
        if (i) { const L = pts[i - 1], ds = hypot(P.x - L.x, P.y - L.y); len += ds; cost += ds * (1 + 2.6 * (map[clamp(floor((P.y - win.y0) / cell), 0, gh - 1) * gw + clamp(floor((P.x - win.x0) / cell), 0, gw - 1)] || 0)); } P.s = len; pts.push(P);
      }
      cost *= 1 + rnd() * 0.05; if (!best || cost < best.cost) best = { pts, len, cost, d };
    }
    return best;
  }
  function flyTo(b, land) {
    const r = route({ x, y }, b, { x: vx, y: vy }, land), T = clamp(0.33 + 0.0245 * sqrt(r.len * (64 / max(goal, 40)) ** 0.3), 0.46, 1.12) * (TEMPO[mood] ?? 1);
    let i = 1; const ease = (u) => 0.86 * (u ** 1.12 / (u ** 1.12 + (1 - u) ** 1.75 || 1)) + 0.14 * u;
    path = { t: 0, T, land, d: r.d, len: r.len, end: b, at: (u) => { const s = ease(u) * r.len; if (r.pts[i - 1].s > s) i = 1; while (i < r.pts.length - 1 && r.pts[i].s < s) i++; const A = r.pts[i - 1], B = r.pts[i], k = clamp((s - A.s) / (B.s - A.s || 1)); return { x: lerp(A.x, B.x, k), y: lerp(A.y, B.y, k) }; },
      shift: (dx, dy) => { r.pts.forEach((p, j) => { const k = j / 28; p.x += dx * k; p.y += dy * k; }); b.x += dx; b.y += dy; } };
    mode = 'fly';
  }
  const seatPoint = () => ({ x: seat.x, y: seat.y - (seat.free ? 0 : POSE[mood].sit * goal) });

  /* ================================ what the page calls ================================ */
  function setMood(name) {
    if (!MOODS.includes(name) || name === mood) return;
    const was = mood; mood = name; moodAt = t; habits = 0; pen = null; gesture = null; off = {}; after = after.filter((f) => f.keep);
    if (still) { shown = mood; fronts = [{ mood, r: 99 }]; return redrawStill(); }
    fronts.push({ mood, r: -0.16 }); if (fronts.length > 4) fronts.shift();
    flash = mood === 'trouble' || mood === 'sleep' ? 0 : 0.9; q.sq.v += was === 'sleep' ? 2.6 : 1.5; // the new light goes through her like a breath
    if (seat?.el?.isConnected && mode === 'sit' && !seat.slot) { const s = seatOn(seat.el, seat.face); if (s && s.cost < (seat.cost ?? 0) - 0.4) moveTo(seat.el, { force: true }); }
    entering = true; wake();
  }
  /** target: an element (she sits on it) or a point { x, y } in the stage. perch false: she stays in the air there for a while. size: grows or shrinks on the way. face: -1 or 1. */
  function moveTo(target, { perch = true, size, face: want, force = false } = {}) {
    if (!target) return; if (size) setSize(size); fit();
    const el = isEl(target) ? target : null;
    if (el && el === seat?.el && perch && !force) { if (still) return redrawStill(); follow(); return wake(); }
    const from = mode === 'gather' && base ? base : seat; if (from?.el) back = from.el;
    if (el && perch) seat = seatOn(el, want);
    else { const r = el && rectOf(el), win = windowBox(); seat = { el: null, free: true, x: clamp(r ? r.x + r.w / 2 : target.x, win.x0 + 0.55 * goal, win.x1 - 0.55 * goal), y: clamp(r ? r.y + r.h / 2 : target.y, win.y0 + 0.6 * goal, win.y1 - 0.4 * goal), face: want || face }; }
    if (still) { mode = 'sit'; return redrawStill(); }
    if (!placed && t < 0.1) { placed = true; base = seat; face = seat.face; pose(); arcs = []; ink = []; motes = []; nextHabit = t + 2.5; litAge = 9; measureLit(); draw(); if (!manual && canvas.animate) for (const c of [canvas, glowCanvas]) c.animate({ opacity: [0, 1] }, 260); return wake(); } // her first place: she is there, she does not fly in
    placed = true; litAge = 9; const win = windowBox(); if (x < win.x0 || x > win.x1 || y < win.y0 || y > win.y1) { const nx = clamp(x, win.x0 - 0.4 * S, win.x1 + 0.4 * S), ny = clamp(y, win.y0 - 0.4 * S, win.y1 + 0.4 * S); for (const n of tail) { n.x += nx - x; n.y += ny - y; } x = nx; y = ny; seenAlpha = 1; mode = 'fly'; } // she was out of sight: she comes in over the edge
    pen = null; gesture = null; off = {}; quiet = 0; const b = seatPoint(), dx = b.x - x;
    if (mode === 'gather' || mode === 'sit') base = from ?? seat;
    if (mode === 'fly' || mode === 'hover') { mode = 'fly'; flyTo(seatPoint(), !seat.free); }
    else { gather = { t: 0, look: 0.1 * (TEMPO[mood] ?? 1), T: 0.24 * (TEMPO[mood] ?? 1), dx: b.x - x, dy: b.y - y, go: () => { vy -= 2.3 * S; vx += sign(b.x - x) * min(1, abs(b.x - x) / S) * 0.7 * S; flyTo(seatPoint(), !seat.free); } }; mode = 'gather'; }
    if (abs(dx) > 0.3 * S) face = sign(dx);
    wake();
  }
  function play(name) { if (name === 'write') return write(); if (GESTURE[name]) { gesture = { name, keys: GESTURE[name], i: -1, left: 0 }; off = {}; } }
  function act(name) {
    if (still || !(GESTURE[name] || name === 'celebrate') || (name === 'celebrate' && mood === 'done' && entering)) return; /* done celebrates by itself */ const run = () => { pen = null; if (name === 'celebrate') celebrate(); else play(name); nextHabit = max(nextHabit, t + 3); }; run.keep = true;
    if (mode === 'sit' && !entering) run(); else after.push(run); // she arrives first
    wake();
  }
  function lookAt(to) { look = to || null; if (!still) wake(); else redrawStill(); }
  function hear(v) { heard = clamp(+v || 0); if (heard > 0.01) { heardAt = t; if (mood === 'listen') wake(); } }
  function setSize(px) { px = clamp(+px || goal, 16, 400); if (px === goal) return; goal = px; if (seat?.el?.isConnected && mode === 'sit') { const s = seatOn(seat.el, seat.face); if (abs(s.x - seat.x) < 0.3 * goal) seat = { ...s, x: s.x }; } if (still) { S = goal; redrawStill(); } else wake(); }
  function refresh() { if (dead) return; const d = isDark(), s = stillOpt || mqStill.matches; if (d !== dark) { dark = d; blend(); } if (s !== still) { still = s; halt(); faded = false; if (!still) { shown = mood; nextHabit = t + 2; } } litAge = 9; if (still) redrawStill(); else { draw(); wake(); } }

  /* ================================ acts that take the whole body ================================ */
  /** Up and once around with a spray of light, down, a bow. Without room above her: a turn on the spot. */
  function celebrate() {
    const o = { x, y }, win = windowBox(), room = o.y - win.y0 - 0.62 * S, r = min(0.62 * S, (room - 0.12 * S) / 2), left = o.x - win.x0, right = win.x1 - o.x;
    after.unshift(() => play('bow'));
    base = seat; gather = { t: 0, look: 0, T: 0.2, dx: 0, dy: -1, go: null }; mode = 'gather';
    if (r < 0.3 * S) { gather.go = () => { mode = 'sit'; hopV = 3.6 * S; spinV = 1; q.sq.v += 3; shed(10, 2.2); after.unshift(() => {}); }; return; }
    const d = right > left ? 1 : -1, cx = clamp(o.x + d * 0.12 * S, win.x0 + r + 0.6 * S, max(win.x0 + r + 0.6 * S, win.x1 - r - 0.6 * S));
    gather.go = () => {
      face = d; vy -= 2.6 * S; shed(5, 1.2); let sprayed = 0;
      path = { t: 0, T: 1.12, loop: true, land: !seat?.free, d: 3 * S, len: TAU * r, end: o, shift() {}, at: (u) => {
        const th = TAU * 1.0 * smooth(clamp((u - 0.03) / 0.9)), k = sin(Math.PI * clamp(u)); if (u > 0.46 && !sprayed) { sprayed = 1; spray(); }
        return { x: lerp(o.x, cx, k) + d * r * sin(th), y: o.y - r * (1 - cos(th)) - 0.14 * S * k };
      } }; mode = 'fly';
    };
  }
  function spray() { const n = S < 40 ? 9 : 18; for (let i = 0; i < n; i++) { const a = i / n * TAU + rand(-0.15, 0.15), v = S * rand(1.8, 3.4); motes.push({ x: x + cos(a) * 0.14 * S, y: y + sin(a) * 0.14 * S, vx: cos(a) * v + vx * 0.2, vy: sin(a) * v + vy * 0.2 - 0.4 * S, r: rand(0.013, 0.027) * S + 0.35, life: 0, ttl: rand(0.8, 1.5), ph: rand(0, 99), mood, ray: 1 }); } flash = 0.8; }
  function shed(n, speed) { if (S < 40) n = Math.ceil(n / 2); for (let i = 0; i < n && motes.length < 70; i++) { const a = rand(0, TAU), v = speed * rand(0.15, 1.1) * S; motes.push({ x: x + cos(a) * coreR(), y: y + sin(a) * coreR(), vx: vx * 0.35 + cos(a) * v, vy: vy * 0.35 + sin(a) * v - S * 0.2, r: rand(0.009, 0.02) * S + 0.3, life: 0, ttl: rand(0.6, 1.4), ph: rand(0, 99), mood }); } }
  /** Thinking aloud: the end of her wisp writes a line of loops in the air in front of her. The line fades while she writes. */
  function write() { pen = { t: 0, T: rand(2.3, 3.4), n: rand(3.4, 5.2), h: rand(0.85, 1.15), f: rand(0, 9), y: rand(-0.04, 0.04) }; written++; }
  function penAt(p, tt) { // cursive: a line that goes on, with loops of uneven size
    const u = tt / p.T, th = TAU * p.n * u * 1.0, big = p.h * (1 + 0.3 * noise(u * p.n * 0.9, 40 + p.f)), e = smooth(u * 7) * smooth((1 - u) * 6), R = 0.098 * S * big * e;
    return { x: face * (0.27 + 0.4 * u) * S + face * R * 0.95 * sin(th), y: (-0.02 + p.y - 0.05 * sin(u * 3)) * S - R * 1.3 * (1 - cos(th)) + 0.05 * S };
  }

  /* ================================ one step of her life ================================ */
  function land() {
    const hit = clamp(vy / S, 0.8, 5); mode = 'sit'; base = seat; path = null; hoverAge = 0; { const nx = abs(seat.x - x) > S ? seat.x : lerp(x, seat.x, 0.5); if (nx !== x && abs(nx - x) > 0.3 * S) for (const n of tail) n.x += nx - x; x = nx; } vx *= 0.2; vy = 0; hop = hopV = 0; face = seat.face; q.sq.v -= 1.7 + hit * 0.85; q.pit.v += 60; leanV += lean * -3; shed(3, 0.6); if (!entering) play('settle'); nextHabit = max(nextHabit, t + 2.6);
  }
  function step(dt) {
    t += dt; litAge += dt; S += (goal - S) * (1 - exp(-dt * 7)); if (abs(goal - S) < 0.2) S = goal;
    const sitting = mode === 'sit', flying = mode === 'fly' || mode === 'hover';
    if (sitting || (mode === 'gather' && gather)) shown = mood;
    for (const f of fronts) if (f.r < 99) f.r += dt * (2 + max(0, f.r) * 3.2); // the light runs outward, faster the farther it is
    while (fronts.length > 1 && fronts[1].r > 3.2) fronts.shift(); if (fronts.length === 1) fronts[0].r = 99;
    flash *= exp(-dt * 3.4);
    const want = t - heardAt < 0.3 ? heard : 0; level += (want - level) * (1 - exp(-dt * (want > level ? 28 : 9)));

    mind(dt);
    for (const k in q) q[k].to = 0;
    const p = POSE[shown], o = { ...ZERO, ...off }, near = face > 0 ? 0 : 1; // which side of her is toward you
    /* posture on the edge, posture in the air, one blend */
    let airTo = flying ? 1 : max(off.flap ?? 0, spinV ? 0.8 : 0), ex = 0, ey = 0, exw = 0; const lookEl = isEl(look) ? (look.isConnected ? (() => { const r = rectOf(look); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; })() : null) : look;
    interest = max(0, interest - dt * 0.5);
    const toward = (pt, w) => { const dx = pt.x - x, dy = pt.y - y, d = hypot(dx, dy) + S * 0.35; ex = dx / d * w; ey = dy / d * w; exw = w; };
    if (mode === 'gather') toward({ x: x + gather.dx, y: y + gather.dy }, 1); else if (lookEl) toward(lookEl, 1); else if (interest > 0.03 && pointer && shown !== 'sleep') toward(pointer, smooth(interest * 2.4) * (shown === 'trouble' ? 0.7 : 0.9));
    if (sitting && lookEl && !gesture && abs(ex) > 0.45 && sign(ex) !== face && !pen) face = sign(ex); // she turns to what matters
    const yawTo = flying ? clamp(32 + abs(vx) / S * 9, 32, 62) : lerp(p.yaw, 90 * abs(ex) * (sign(ex) === face ? 0.75 : -0.35), exw * 0.55) + o.yaw;
    q.yaw.to = face * yawTo; q.pit.to = (flying ? 6 : p.pit) + o.pit; q.roll.to = face * ((flying ? 0 : p.roll) + o.roll); q.sit.to = p.sit + o.sit; q.glow.to = p.glow + o.glow + (flying ? 0.12 : 0); q.sq.to = o.sq;
    q.lx.to = clamp(sin(q.yaw.x * DEG) * 0.55 + ex * 0.7 + face * o.lx, -1.1, 1.1); q.ly.to = clamp((flying ? clamp(vy / S * 0.12, -0.6, 0.6) : p.ly) + ey * 0.7 + o.ly, -1.1, 1.1);
    for (const i of [0, 1]) { const n = i === near; q['fa' + i].to = p.fa + o.fa + (n ? (p.nfa ?? 0) + o.nfa : (p.ffa ?? 0) + o.ffa); q['fe' + i].to = p.fe + o.fe + (n ? (p.nfe ?? 0) + o.nfe : (p.ffe ?? 0) + o.ffe); q['ha' + i].to = p.ha + o.ha + (n ? o.nha : 0); }
    q.he.to = p.he + o.he; q.ft.to = p.ft + o.ft; q.ht.to = p.ht + o.ht; q.fc.to = p.fc + o.fc; q.hc.to = p.hc + o.hc; q.veil.to = max(0, (flying ? 0 : p.veil ?? 0) + o.veil); q.tip.to = (flying ? AIR.tip : p.tip) + o.tip;
    if (shown === 'listen' && !flying) { // each sound moves her: wings open like ears, a tremble, the core swells
      q.fa0.to -= level * 26; q.fa1.to -= level * 26; for (const k of ['fe0', 'fe1']) q[k].to += level * (15 + 13 * noise(t * 9, k === 'fe0' ? 6 : 7)); q.glow.to += level * 0.55; q.roll.to += face * level * 9; q.sq.to += level * 0.16; q.sit.to += level * 0.025; q.ha0.to -= level * 12; q.ha1.to -= level * 12;
      const l = arcs.at(-1); if (level > 0.14 && (!l || l.u > 0.34 - level * 0.12)) arcs.push({ u: 0, a: 0.4 + level * 0.6 });
    }
    if (sitting && seat?.slot) { q.roll.to *= 0.3; if (shown === 'listen') { q.fa0.to = max(q.fa0.to, 34); q.fa1.to = max(q.fa1.to, 34); q.fe0.to += 14; q.fe1.to += 14; } } // a slot is narrow: she keeps to it
    if (mode === 'gather') { // look, then crouch with the wings up, then leap on a downstroke
      const g = gather; g.t += dt; const c = smooth((g.t - g.look) / max(0.05, (g.T - g.look) * 0.8)); q.sq.to -= 0.34 * c; q.sit.to -= 0.045 * c; q.pit.to += 12 * c; for (const i of [0, 1]) { q['fa' + i].to = lerp(q['fa' + i].to, 52, c); q['fe' + i].to = lerp(q['fe' + i].to, 34, c); q['ha' + i].to = lerp(q['ha' + i].to, 46, c); } q.fc.to *= 1 - c; q.ft.to = lerp(q.ft.to, 46, c); q.roll.to -= face * 6 * c;
      if (g.t >= g.T) { gather = null; beat = 0; q.sq.v += 5.5; shed(4, 0.9); air = max(air, 0.55); g.go(); }
    }
    air += (airTo - air) * (1 - exp(-dt * (airTo > air ? 26 : 9))); if (air < 0.004 && !airTo) air = 0;

    if (mode === 'fly' || mode === 'hover') fly(dt); else sit(dt);
    const speed = hypot(vx, vy) / S; if (flying) q.sq.to += clamp(speed * 0.02, 0, 0.24);
    live += dt * (flying || pen || level > 0.05 ? 1 : 0.35);
    for (const k in q) { const s = q[k], [w, z] = SPRING[k]; s.v += (w * w * (s.to - s.x) - 2 * z * w * s.v) * dt; s.x += s.v * dt; }
    beat += dt * (64 / max(S, 32)) ** 0.28 * (flying ? 8 * (0.74 + 0.28 * pull) : 9.5) * (1 + noise(live * 2.1, 11) * 0.08);
    if (spinV) { spin += dt * 360 / 0.62; if (spin >= 360) { spin = spinV = 0; } }
    wisp(dt); light(dt, speed);
    const calm = sitting && !gesture && !pen && !after.length && !entering && !motes.length && !trail.length && !ink.length && !arcs.length && fronts.length === 1 && flash < 0.01 && air === 0 && !hop && S === goal && level < 0.01 && interest < 0.03 && !spinV
      && abs(vx) + abs(vy) < 0.4 && abs(leanV) < 0.02 && Object.keys(q).every((k) => abs(q[k].v) < (k === 'sit' || k === 'sq' || k === 'glow' || k === 'lx' || k === 'ly' ? 0.03 : 1.6)) && tail.every((n) => abs(n.vx) + abs(n.vy) < 0.03 * S);
    quiet = calm ? quiet + dt : 0;
  }

  /** The clocks: the running gesture, what waits for her arrival, the mood that begins, the next habit. */
  function mind(dt) {
    if (gesture) { gesture.left -= dt; while (gesture && gesture.left <= 0) { const key = gesture.keys[++gesture.i]; if (!key) { gesture = null; off = {}; break; } gesture.left += key[0]; off = key[1];
      if (off.hop && mode === 'sit') { hopV = off.hop * S; q.sq.v += 2.4; beat = 0; } if (off.dust) shed(off.dust, 1.3); if (off.arcs) for (let i = 0; i < off.arcs; i++) arcs.push({ u: -i * 0.24, a: 0.85 - i * 0.1 }); } }
    if (pen) { pen.t += dt; if (pen.t > pen.T) pen = null; }
    if (mode === 'hover' && path === null) { hoverAge += dt; if (hoverAge > 6 && !look) { if (back?.isConnected) { moveTo(back); return; } mode = 'sit'; seat = { ...seat, x, y: y + POSE[mood].sit * S, free: true, el: null }; } }
    if (mode !== 'sit' || gesture || hop) return;
    if (after.length) { after.shift()(); return; }
    if (entering) { entering = false; habits = 0; const h = HABITS[mood]; if (mood === 'done') celebrate(); else if (h.enter) play(h.enter); nextHabit = t + (mood === 'think' ? 0.35 : rand(...h.every) + (h.enter ? 1.6 : 0)); if (mood === 'trouble') after.push(() => play('sigh')); return; }
    if (mood === 'done' && t - moodAt > 4.4) return setMood('rest');
    if (t < nextHabit || pen || (mood === 'listen' && t - heardAt < 1.5)) return;
    const { list, every, slow } = HABITS[mood]; let pick = rnd() * list.reduce((n, [, w]) => n + w, 0); const [name] = list.find(([, w]) => (pick -= w) <= 0) ?? list[0];
    play(name); const long = name === 'write' ? pen.T : GESTURE[name].reduce((n, [s]) => n + s, 0); nextHabit = t + long + min(MOST, rand(...every) * slow ** habits++);
  }

  /** On her seat: a small mass on a spring, with hops. */
  function sit(dt) {
    if (hopV || hop) { hopV -= 15 * S * dt; hop += hopV * dt; if (hop <= 0) { q.sq.v -= clamp(-hopV / S, 0, 5) * 1.05; hop = hopV = 0; } }
    const at = mode === 'gather' && base ? base : seat, gx = (at ? at.x : x) + sin(q.roll.x * DEG) * 0.3 * S, // the body leans from where she sits: the core goes with it
      gy = (at ? at.y : y) - (q.sit.x * (1 + 0.55 * clamp(q.sq.x, -0.5, 0.4))) * S - hop;
    vx += (520 * (gx - x) - 36 * vx) * dt; x += vx * dt; const py = y; y = lerp(y, gy, 1 - exp(-dt * 60)); vy = abs(y - py) < 0.002 ? 0 : (y - py) / dt * 0.5;
    leanV += (150 * -lean - 13 * leanV) * dt; lean += leanV * dt; lean -= TAU * Math.round(lean / TAU);
  }

  /** In the air: the wish becomes a force, the force comes in beats along her axis. */
  function fly(dt) {
    const G = 15 * S; let to, fx0 = 0, fy0 = 0;
    if (path) {
      path.t += dt; const u = min(path.t / path.T, 1), a = path.at(u), b = path.at(min(u + 0.02, 1)); to = a; if (u < 0.98) { fx0 = (b.x - a.x) / (0.02 * path.T); fy0 = (b.y - a.y) / (0.02 * path.T); }
      if (path.land && !path.loop) { const d = seat.y - q.sit.x * S - y; if ((u > 0.8 && d < 0.02 * S && abs(x - seat.x) < 0.2 * S) || path.t > path.T + 0.14) return land(); }
      if (path.loop && u >= 1) { if (path.land) return land(); path = null; mode = 'hover'; }
      else if (u >= 1 && !path.land && hypot(to.x - x, to.y - y) < 0.2 * S) { path = null; mode = 'hover'; hoverAge = 0; if (seat) { seat.x = to.x; seat.y = to.y; } while (after.length && after[0].keep) after.shift(); }
    }
    if (!to) to = { x: seat.x + noise(live * 0.55, 1) * 0.17 * S, y: seat.y + noise(live * 0.75, 2) * 0.13 * S };
    const loop = path?.loop, endk = path?.land ? smooth((path.t / path.T - 0.6) / 0.3) : 0, k = loop ? 420 : lerp(210, 330, endk), c = loop ? 34 : lerp(24, 32, endk);
    const ax = k * (to.x - x) + c * (fx0 * 0.97 - vx), ay = -(k * (to.y - y) + c * (fy0 * 0.97 - vy)) + G; // ay up
    const need = clamp(hypot(ax, loop ? ay : max(ay, 0.35 * abs(ax))), 0.25 * G, (loop ? 7 : 4.6) * G);
    let dir = atan2(ax, (loop ? ay : max(ay, 0.35 * abs(ax))) || 1); const most = path ? lerp(0.45, 1.05, smooth(path.d / (3 * S))) : 0.4; if (!loop) dir = clamp(dir, -most, most); dir += TAU * Math.round((lean - dir) / TAU);
    leanV += ((loop ? 420 : 210) * (dir - lean) - (loop ? 30 : 19) * leanV) * dt; lean += leanV * dt;
    pull = lerp(pull, need / G, 1 - exp(-dt * 18));
    const glide = path && !loop && path.len > 6 * S && path.t / path.T > 0.42 && path.t / path.T < 0.6; q.amp.to = glide ? 12 : lerp(38, 58, clamp(pull / 2.4)); q.mean.to = glide ? 34 : lerp(7, 0, clamp(pull / 3)) + endk * 14; // a short glide in the middle of a long way, wings held up
    const f = need * lerp(1, push(beat), 0.85 * clamp(q.amp.x / 40)), mx = f * sin(lean), my = f * cos(lean);
    vx += (mx + (ax - need * sin(lean)) * 0.8) * dt; vy += (G - my - (ay - need * cos(lean)) * 0.8) * dt; // the wings give most of it; what the tilt cannot give fast enough, a light creature may cheat
    const win = windowBoxLazy(); if (y < win.y0 + 0.5 * S) vy += (win.y0 + 0.5 * S - y) * 160 * dt; if (x < win.x0 + 0.45 * S && vx < 0) vx += (win.x0 + 0.45 * S - x) * 90 * dt; if (x > win.x1 - 0.45 * S && vx > 0) vx -= (x - win.x1 + 0.45 * S) * 90 * dt;
    x += vx * dt; y += vy * dt;
    if (rnd() < dt * clamp((abs(ax) + abs(ay - G)) / G - 0.5, 0, 3) * 8) shed(1, 0.4);
  }
  let winMemo = null, winAt = -1; const windowBoxLazy = () => { if (t - winAt > 0.1 || !winMemo) { winMemo = windowBox(); winAt = t; } return winMemo; };

  /** The wisp under her: in the air it hangs and streams, on a seat it lies along the edge, while she thinks it is her pen. */
  function wisp(dt) {
    const L = 0.056 * S, n = tail.length, r = coreR(), roll = lean + q.roll.x * DEG, rx = x - sin(roll) * r * 0.55, ry = y + cos(roll) * r * 0.5, sits = mode === 'sit' || mode === 'gather', on = mode === 'gather' && base ? base : seat, ground = on && !on.free && sits && !hop ? on.y - 0.014 * S : 9e9, hold = sits && !hop ? 1 : 0;
    const dir = face, tipUp = q.tip.x; let ax = rx, ay = ry; tail[0].x = rx; tail[0].y = ry; tail[0].vx = tail[0].vy = 0;
    const P = pen ? penAt(pen, pen.t) : null; if (P) { P.x += x; P.y += y; }
    for (let i = 1; i < n; i++) {
      const u = i / (n - 1), a = tail[i - 1], b = tail[i], ang = (lerp(88, 4, smooth(u * 2.1)) - tipUp * 2.1 * max(0, u - 0.5) ** 1.15 * 1.6) * DEG; // 90 is down, 0 is forward
      ax += dir * cos(ang) * L; ay += sin(ang) * L; if (ay > ground) ay = ground;
      let tx = ax, ty = ay, k = lerp(420, 170, u), z = 0.5; if (q.veil.x > 0.02) { const f = u * 2.7, d = (0.178 + 0.012 * u) * S, v = min(1, q.veil.x); tx = lerp(tx, x + dir * sin(f) * d, v); ty = min(ground, lerp(ty, y + cos(f) * d, v)); } // curled up, the wisp goes around her
      if (P) { const m = { x: x + dir * 0.17 * S, y: y + 0.17 * S }, v = 1 - u; tx = v * v * rx + 2 * v * u * m.x + u * u * P.x; ty = v * v * ry + 2 * v * u * m.y + u * u * P.y; k = 2200; z = 0.8; }
      if (hold) { b.vx += (k * (tx - b.x) - 2 * z * sqrt(k) * b.vx) * dt; b.vy += (k * (ty - b.y) - 2 * z * sqrt(k) * b.vy) * dt; b.x += b.vx * dt; b.y += b.vy * dt; if (b.y > ground) { b.y = ground; b.vy = min(0, b.vy); } const ex = b.x - a.x, ey = b.y - a.y, far = hypot(ex, ey), most = (P ? 0.2 : 0.12) * S; if (far > most) { b.x = a.x + ex / far * most; b.y = a.y + ey / far * most; } }
      else { // a chain with weight and drag; the beat of the wings shakes it a little
        const drag = exp(-dt * 6); b.vx = b.vx * drag + noise(live * 1.6 + i * 0.4, 12) * S * 3 * dt; b.vy = b.vy * drag + S * 9 * dt; let nx = b.x + b.vx * dt, ny = b.y + b.vy * dt; const dx = nx - a.x, dy = ny - a.y, d = hypot(dx, dy) || 1, len = L * (1 + 0.35 * clamp(hypot(vx, vy) / S / 9)); nx = a.x + dx / d * len; ny = a.y + dy / d * len;
        b.vx = clamp((nx - b.x) / dt, -26 * S, 26 * S); b.vy = clamp((ny - b.y) / dt, -26 * S, 26 * S); b.x = nx; b.y = ny;
      }
    }
    const e = tail[n - 1]; if (pen && pen.t > 0.12) { const l = ink.at(-1); if (!l || hypot(l.x - e.x, l.y - e.y) > 0.011 * S) ink.push({ x: e.x, y: e.y, t: 0, cut: !l || l.t > 0.09 }); }
    for (const i of ink) { i.t += dt; i.y -= 0.022 * S * dt; } while (ink.length && ink[0].t > 1.7) ink.shift();
  }
  function light(dt, speed) {
    if (speed > 2.4 && mode === 'fly') { const l = trail.at(-1), far = l && l.life < 0.06 ? hypot(l.x - x, l.y0 - y) : 0, n = far ? floor(far / (S * 0.05)) : 1; for (let i = 1; i <= n; i++) { const u = i / n, X = far ? lerp(l.x, x, u) : x, Y = far ? lerp(l.y0, y, u) : y; trail.push({ x: X, y0: Y, y: Y + S * 0.03, life: 0, w: clamp((speed - 2.4) / 10), mood: fronts.at(-1).mood }); } }
    for (const m of trail) { m.life += dt; m.y += dt * S * 0.05; } while (trail.length && (trail[0].life > 0.6 || trail.length > 200)) trail.shift();
    for (const m of motes) { m.life += dt; if (m.lies) continue; const dr = exp(-dt * (m.ray ? 3.4 : 2.6)); m.vx = m.vx * dr + noise(t * 1.4 + m.ph, 13) * S * 2.4 * dt; m.vy = m.vy * dr + S * 1.2 * dt; const py = m.y; m.x += m.vx * dt; m.y += m.vy * dt; if (seat && !seat.free && py <= seat.y && m.y > seat.y && m.x > seat.x0 && m.x < seat.x1) { m.y = seat.y - 0.6; m.lies = true; } } // grains come to lie on what she sits on
    motes = motes.filter((m) => m.life < m.ttl);
    for (const r of arcs) r.u += dt * 1.05; arcs = arcs.filter((r) => r.u < 1);
  }

  /* ================================ drawing ================================ */
  /** Her light at a distance (in S) from the core. tone -1 hot, 0 the mood, 1 where it runs out, 2 ink. A new mood meets the old one in white heat, never in a grey mix. */
  function hue(d, tone) {
    const pal = PAL[dark ? 'dark' : 'light'], of = (p) => (tone > 1 ? p[3] : tone < 0 ? mix(p[1], p[0], -tone) : mix(p[1], p[2], tone)); let c = null, old = null;
    for (const f of fronts) {
      const p = pal[f.mood], own = of(p); if (!c) { c = own; old = p; continue; } const w = clamp((f.r - d) / 0.3 + 0.5); if (w <= 0) continue; if (w >= 1) { c = own; old = p; continue; }
      const heat = smooth(hypot(old[1][1] - p[1][1], old[1][2] - p[1][2]) / 0.16) * (tone > 1 && !dark ? 0.35 : 0.94), h0 = mix(c, old[0], heat), h1 = mix(own, p[0], heat); // near hues melt into each other; far hues meet where both are white
      c = w < 0.4 ? mix(c, h0, smooth(w / 0.4)) : w < 0.55 ? mix(h0, h1, (w - 0.4) / 0.15) : mix(h1, own, smooth((w - 0.55) / 0.45)); old = p;
    }
    return c;
  }
  function radial(g, cx, cy, R, alpha, tone, n = 10) { const o = g.createRadialGradient(cx, cy, 0, cx, cy, R); for (let i = 0; i <= n; i++) { const u = i / n; o.addColorStop(u, css(hue(u * R / S, tone(u)), alpha(u))); } return o; }
  const grow = (d, a, b, c, e) => (d ? { x0: min(d.x0, a), y0: min(d.y0, b), x1: max(d.x1, c), y1: max(d.y1, e) } : { x0: a, y0: b, x1: c, y1: e });
  const reach = (a, b, c, e) => { dirty = grow(dirty, a, b, c, e); }, reachL = (a, b, c, e) => { dirtyL = grow(dirtyL, a, b, c, e); };
  function dab(m) { const key = m + dark; if (dabs[key]) return dabs[key]; const c = document.createElement('canvas'), R = 32, g = (c.width = c.height = R * 2, c.getContext('2d')), o = g.createRadialGradient(R, R, 0, R, R, R), p = PAL[dark ? 'dark' : 'light'][m]; for (let i = 0; i <= 8; i++) { const u = i / 8; o.addColorStop(u, css(mix(p[1], p[2], u), (1 - u * u) ** 2)); } g.fillStyle = o; g.fillRect(0, 0, R * 2, R * 2); return dabs[key] = c; }

  let V = null; // the view of this frame
  function setView() { const pt = q.pit.x * DEG, yw = (q.yaw.x + spin * face) * DEG, rl = lean + q.roll.x * DEG; V = { sp: sin(pt), cp: cos(pt), sy: sin(yw), cy: cos(yw), sr: sin(rl), cr: cos(rl) }; }
  /** From her body to the screen, in S from her core. z comes toward you. */
  function view(X, Y, Z) { let a = Y * V.cp - Z * V.sp, b = Y * V.sp + Z * V.cp; const c = X * V.cy + b * V.sy; b = b * V.cy - X * V.sy; const d = a * 0.98 - b * 0.2; b = a * 0.2 + b * 0.98; const k = 1 / (1 - b * 0.34); return [(c * V.cr + d * V.sr) * k, (c * V.sr - d * V.cr) * k, b]; }
  /** Direction of span and chord for a wing at angle a, raised e, fold direction tau. */
  function sheet(a, e, tau, twist) {
    const ce = cos(e), se = sin(e), ca = cos(a), sa = sin(a), ky = cos(tau), kz = sin(tau), rot = (v) => { const d = (v[1] * ky + v[2] * kz) * (1 - ca); return [v[0] * ca + (ky * v[2] - kz * v[1]) * sa, v[1] * ca + kz * v[0] * sa + ky * d, v[2] * ca - ky * v[0] * sa + kz * d]; };
    const s = rot([ce, se, 0]), c = rot([se, -ce, 0]), n = [s[1] * c[2] - s[2] * c[1], s[2] * c[0] - s[0] * c[2], s[0] * c[1] - s[1] * c[0]], ct = cos(twist), st = sin(twist); return [s, [c[0] * ct + n[0] * st, c[1] * ct + n[1] * st, c[2] * ct + n[2] * st]];
  }
  /** One wing now: a flexible sheet. The tip comes after the root, and each mood gives it a curve. Returns a map from (span, chord) to the screen. */
  function wingNow(kind, i) {
    const w = WING[kind], fore = kind === 'fore', side = i ? 1 : -1, A = clamp(air), ph = beat - w.lag + side * 0.012, lead = fore ? 1 : 0.8, amp = q.amp.x * lead, st = stroke(ph), vel = (stroke(ph + 0.02) - stroke(ph - 0.02)) / 0.04 * amp * A;
    const sa = q[(fore ? 'fa' : 'ha') + i], a = lerp(sa.x, q.mean.x + amp * st, A), e = lerp(fore ? q['fe' + i].x : q.he.x, fore ? AIR.fe : AIR.he, A), tau = lerp(fore ? q.ft.x : q.ht.x, fore ? AIR.ft : AIR.ht, A) * DEG, arc = lerp(fore ? q.fc.x : q.hc.x, 0, A), bend = clamp(-vel * 0.05 - sa.v * 0.045 * (1 - A), -34, 34), twist = clamp(-vel * 0.0022, -0.7, 0.7) - 0.12;
    const L = w.len * lerp(1, 1.12, small()), N = 9, st9 = [], P = [w.hx, w.hy, -0.045];
    let turn = 0; if (A < 1) { const [ms, mc] = sheet((a + bend * 0.25) * DEG, (e + arc * 0.5) * DEG, tau, 0), n = [ms[1] * mc[2] - ms[2] * mc[1], ms[2] * mc[0] - ms[0] * mc[2], ms[0] * mc[1] - ms[1] * mc[0]], nz = view(n[0] * side, n[1], n[2])[2], cz = view(mc[0] * side, mc[1], mc[2])[2]; turn = -Math.tanh(cz * 5) * Math.tanh(nz * 7) * max(0, 0.62 - abs(nz)) * 1.5 * (1 - A); } // at rest she turns each wing a little to the light: never a needle
    for (let j = 0; j <= N; j++) { const u = j / N, [s, c] = sheet((a + bend * u * u) * DEG, (e + arc * u) * DEG, tau, twist * (0.4 + 0.6 * u) + turn * smooth(u * 3)); st9.push([P[0], P[1], P[2], c]); for (let m = 0; m < 3; m++) P[m] += s[m] * L / N; }
    const wide = L * lerp(1, 1.18, small()), at = (u, v) => { const f = clamp(u) * N, j = min(N - 1, floor(f)), k = f - j, B0 = st9[j], B1 = st9[j + 1], o = [0, 1, 2].map((m) => lerp(B0[m], B1[m], k) + lerp(B0[3][m], B1[3][m], k) * v * wide); return view(o[0] * side, o[1], o[2]); };
    return { kind, i, side, at, a, e, tau, amp, ph, vel, L, A, z: at(0.6, 0)[2] };
  }
  /** Her wings lie on the edge she sits on, they do not go through it. */
  const floorOf = () => { const b = mode === 'gather' && base ? base : seat; return b && !b.free && (mode !== 'fly' || (path?.land && !path.loop && path.t > 0.7 * path.T)) && x > b.x0 - S * 0.4 && x < b.x1 + S * 0.4 ? max(0.06, (b.y - y) / S) : 9; };
  const rest = (py, fl, m = 0.05) => { const lim = fl - m; return py > lim ? fl - m * exp(-(py - lim) / m) * 0.92 - 0.004 : py; };
  function curve(g, pts, go) { if (go) g.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length - 1; i++) g.quadraticCurveTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2); g.lineTo(pts.at(-1)[0], pts.at(-1)[1]); }

  /** Asleep: her wings lie over her back like a blanket, from the crown down to the edge behind her. k 0 is the outer edge, 1 the inner. */
  const LEAF = [[[-0.075, -0.075], [-0.02, -0.24], [0.24, -0.2], [0.45, 0.1]], [[-0.075, -0.075], [0.02, 0.0], [0.16, 0.095], [0.45, 0.1]]];
  function lay(w, p, u, k) {
    const v = clamp(q.veil.x, 0, 1.1); if (v < 0.01) return p; const r = 1 - u, W4 = [r * r * r, 3 * r * r * u, 3 * r * u * u, u * u * u], far = w.i === (face > 0 ? 1 : 0), fore = w.kind === 'fore', big = (fore ? 1 : 0.72) * (far ? 1.1 : 1) * (1 + q.sq.x * 0.3), to = [0, 1].map((m) => LEAF.map((c) => c.reduce((n, o, j) => n + o[m] * W4[j], 0)));
    return [lerp(p[0], -face * lerp(to[0][0], to[0][1], k) * big, v), lerp(p[1], lerp(to[1][0], to[1][1], k) * big * (far ? 1.08 : 1) + (fore ? 0 : 0.035), v)];
  }
  function drawWings(glow, over, front) { // front: asleep, the near wing lies over her like a leaf
    const px = S * DPR, need = Math.ceil(px * 1.72); if (wc.height !== wc.width || wc.width < need || wc.width > need * 1.6) wc.width = wc.height = need;
    const m = wc.width / 2, fl = floorOf(), sm = small(), A = clamp(air), list = []; for (const kind of ['hind', 'fore']) for (const i of [0, 1]) list.push(wingNow(kind, i)); list.sort((a, b) => a.z - b.z);
    const veil = q.veil.x > 0.25 && A < 0.1, nearSide = q.yaw.x > 0 ? 0 : 1, isVeil = (w) => veil && w.i === nearSide; if (front && !veil) return; for (let k = list.length; k--;) if (isVeil(list[k]) !== !!front) list.splice(k, 1);
    wg.setTransform(1, 0, 0, 1, 0, 0); wg.globalAlpha = 1; wg.globalCompositeOperation = 'source-over'; wg.clearRect(0, 0, wc.width, wc.height); wg.globalCompositeOperation = 'lighter';
    /* the blur: how long the wing was at each angle in the last part of the beat, as soft prints a few degrees apart */
    if (A > 0.03) { const hp = min(px, 88), hm = Math.ceil(hp * 0.86), n = hm * 2; if (hc.width !== n) hc.width = hc.height = n; hg.setTransform(1, 0, 0, 1, 0, 0); hg.globalCompositeOperation = 'source-over'; hg.globalAlpha = 1; hg.clearRect(0, 0, n, n); hg.globalCompositeOperation = 'lighter'; // a blur needs few pixels
    for (const w of list) {
      const M = 15, bins = new Float32Array(M), d = WING[w.kind], sp = print[w.kind]; let sum = 0;
      for (let k = 0; k < 44; k++) { const s = (stroke(w.ph - k * 0.0135) + 1) / 2 * (M - 1), j = min(M - 2, floor(s)), f = s - j, e = exp(-k * 0.0135 / 0.24); bins[j] += e * (1 - f); bins[j + 1] += e * f; sum += e; }
      for (let j = 0; j < M; j++) { const v = bins[j] / sum; if (v < 0.006) continue; const [s, c] = sheet((q.mean.x + w.amp * (j / (M - 1) * 2 - 1)) * DEG, w.e * DEG, w.tau, -0.12), a = view(s[0] * w.side, s[1], s[2]), b = view(c[0] * w.side, c[1], c[2]), h = view(d.hx * w.side, d.hy, -0.045), l = w.L * hp, thin = abs(a[0] * b[1] - a[1] * b[0]);
        hg.setTransform(a[0] * l, a[1] * l, b[0] * l, b[1] * l, hm + h[0] * hp, hm + h[1] * hp); hg.globalAlpha = clamp(v * A * (dark ? 1.5 : 1.75) * lerp(1.3, 0.9, thin) * smooth(thin / 0.32)); hg.drawImage(sp.c, -sp.ox, -sp.oy, sp.w, sp.h); }
    }
    const w2 = n * px / hp; wg.drawImage(hc, m - w2 / 2, m - w2 / 2, w2, w2); }
    /* the wing itself, sharp when it is slow */
    wg.setTransform(px, 0, 0, px, m, m); wg.lineCap = wg.lineJoin = 'round'; const lines = [];
    for (const w of list) {
      const d = WING[w.kind], map = (o, k) => o.map(([u, v]) => { const r = lay(w, w.at(u, v), u, k); return [r[0], rest(r[1], fl)]; }), F = map(d.front, 0), B = map(d.back, 1), all = [...F, ...B]; let area = 0; for (let k = 0; k < all.length; k++) { const n = all[(k + 1) % all.length]; area += all[k][0] * n[1] - n[0] * all[k][1]; }
      const facing = clamp(abs(area) / 2 / (0.27 * w.L * w.L)), fast = smooth(abs(w.vel) / 520) * A, nearer = smooth((w.z + 0.34) / 0.5), asleep = clamp(q.veil.x), alpha = lerp(1, w.kind === 'fore' ? 0.62 : 0.3, asleep) * lerp(1, 0.4, fast) * lerp(1.25, 0.92, facing) * lerp(0.62, 1, nearer), tip = F.at(-1);
      const g = wg.createLinearGradient(F[0][0], F[0][1], tip[0] + 1e-4, tip[1]); for (const [u, v] of dark ? [[0, 0.62], [0.35, 0.4], [0.8, 0.34], [1, 0.42]] : [[0, 0.85], [0.35, 0.6], [0.8, 0.46], [1, 0.52]]) g.addColorStop(u, `rgba(255,255,255,${clamp(v * alpha)})`);
      wg.globalAlpha = 1; wg.beginPath(); curve(wg, F, true); curve(wg, B); wg.closePath(); wg.fillStyle = g; wg.fill();
      wg.save(); wg.clip(); // the front edge holds the light: wide and faint, then narrow and clear
      for (const [lw, v] of [[0.1, 0.16], [0.05, 0.22]]) { wg.beginPath(); curve(wg, F, true); wg.lineWidth = lw * w.L / 0.6; wg.strokeStyle = `rgba(255,255,255,${v * alpha})`; wg.stroke(); }
      if (S > 70) for (const v of [0.02, 0.09]) { const f = Array.from({ length: 7 }, (_, k) => { const u = k / 6 * 0.92, r = lay(w, w.at(u, v * smooth(u * 1.6) * 1.2 - 0.01), u, v * 7); return [r[0], rest(r[1], fl)]; }); wg.beginPath(); curve(wg, f, true); wg.lineWidth = 0.012; wg.strokeStyle = `rgba(255,255,255,${0.2 * alpha * (1 - fast)})`; wg.stroke(); } // folds in the light, not veins
      wg.restore();
      lines.push({ F, B, a: lerp(1, w.kind === 'fore' ? 0.7 : 0.25, asleep) * (1 - fast * 0.8) * lerp(0.5, 1, nearer) });
    }
    const R = m, g = wg.createRadialGradient(m, m, 0, m, m, R); for (let i = 0; i <= 9; i++) { const u = i / 9, dd = u * R / px; g.addColorStop(u, css(hue(dd, dark ? lerp(-0.6, 0.8, smooth(dd / 0.6)) : lerp(-0.05, 0.95, smooth(dd / 0.62))))); }
    wg.setTransform(1, 0, 0, 1, 0, 0); wg.globalAlpha = 1; wg.globalCompositeOperation = 'source-in'; wg.fillStyle = g; wg.fillRect(0, 0, wc.width, wc.height);
    const s = wc.width / DPR; over.globalAlpha = clamp((dark ? 0.42 : 0.62) + glow * 0.45); over.globalCompositeOperation = dark && !front ? 'lighter' : 'source-over'; over.drawImage(wc, x - s / 2, y - s / 2, s, s); over.globalAlpha = 1; over.globalCompositeOperation = 'source-over';
    /* one fine line on the sharp wing: at 24 px it is what keeps her shape */
    over.save(); over.translate(x, y); over.scale(S, S); over.lineCap = over.lineJoin = 'round';
    const ig = over.createRadialGradient(0, 0, 0, 0, 0, 0.75); for (let i = 0; i <= 5; i++) ig.addColorStop(i / 5, css(hue(i / 5 * 0.75, 2), 1));
    over.strokeStyle = ig; for (const l of lines) { const lw = max(0.0085, 0.6 / S); over.globalAlpha = l.a * (dark ? 0.6 : 0.78) * lerp(0.75, 1, clamp(glow)); over.lineWidth = lw * 1.5; over.beginPath(); curve(over, l.F, true); over.stroke(); over.globalAlpha *= lerp(0.55, 0.8, sm); over.lineWidth = lw; over.beginPath(); curve(over, l.B, true); over.stroke(); }
    over.restore(); over.globalAlpha = 1;
  }

  function drawWisp(glow) {
    const n = tail.length - 1, r = coreR(); // one tapered shape, twice: soft, then clear
    for (const [wide, al] of dark ? [[1.45, 0.24], [0.88, 0.8]] : [[1.4, 0.26], [0.9, 0.95]]) {
      const L = [], R = []; for (let i = 0; i <= n; i++) { const a = tail[max(0, i - 1)], b = tail[min(n, i + 1)], d = hypot(b.x - a.x, b.y - a.y) || 1, u = i / n, w = r * 0.72 * wide * (1 - u) ** 0.8 + 0.006 * S, nx = -(b.y - a.y) / d * w, ny = (b.x - a.x) / d * w, fl = seat && !seat.free && mode === 'sit' && !hop ? seat.y : 9e9; L.push([tail[i].x + nx, min(fl, tail[i].y + ny)]); R.unshift([tail[i].x - nx, min(fl, tail[i].y - ny)]); }
      ctx.beginPath(); curve(ctx, [...L, ...R], true); ctx.closePath(); const g = ctx.createLinearGradient(tail[0].x, tail[0].y, tail[n].x + 0.01, tail[n].y + 0.01); for (let i = 0; i <= 5; i++) { const u = i / 5; g.addColorStop(u, css(hue(u * 0.35, dark ? -0.55 + u * 1.1 : u * 0.7), al * lerp(1, dark ? 0.4 : 0.7, u) * clamp(glow, 0.4, 1.1))); } ctx.fillStyle = g; ctx.fill();
    }
    if (pen || ink.length) { const e = tail[n]; if (pen) { ctx.fillStyle = css(hue(0.3, dark ? -0.9 : 0.2)); ctx.beginPath(); ctx.arc(e.x, e.y, max(1, 0.02 * S), 0, TAU); ctx.fill(); } }
  }
  function drawInk(g, soft) { // what she writes: broad and bright where it is fresh
    if (ink.length < 2) return; g.lineCap = 'round'; for (let i = 1; i < ink.length; i++) { const a = ink[i - 1], b = ink[i]; if (b.cut) continue; const u = b.t / 1.7, al = (1 - u) ** 1.3 * smooth(b.t * 20 + 0.4); g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineWidth = soft ? S * 0.075 : max(0.9, S * lerp(0.03, 0.01, u)); g.strokeStyle = css(hue(0.45, soft ? 0.2 : dark ? -0.55 : 0.12 + u * 0.8), al * (soft ? 0.16 : 0.95)); g.stroke(); }
  }

  function draw() {
    fit(); setView(); const O = ctx, G = lx; if (hypot(x - drawnX, y - drawnY) > 1.5 * S) wipe = true; drawnX = x; drawnY = y; // a jump: clear everything, not only the last frame
    O.setTransform(DPR, 0, 0, DPR, 0, 0); G.setTransform(LQ, 0, 0, LQ, 0, 0); for (const [g, d] of [[O, dirty], [G, dirtyL]]) { g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; if (wipe) g.clearRect(0, 0, cw, ch); else if (d) g.clearRect(floor(d.x0 - winX) - 4, floor(d.y0 - winY) - 4, d.x1 - d.x0 + 10, d.y1 - d.y0 + 10); g.translate(-winX, -winY); } dirty = dirtyL = null; wipe = false;
    if (seat?.el?.isConnected && mode === 'sit') { const c = clipOf(seat.el); seenAlpha = smooth(1 + min(seat.y - c.y0 + 2, c.y1 - seat.y + 2, 0) / (0.35 * S)) * (seat.x > c.x0 - S && seat.x < c.x1 + S ? 1 : 0); } else seenAlpha = 1; // her row scrolled away under a header: she goes with it
    canvas.style.opacity = glowCanvas.style.opacity = seenAlpha === 1 ? '' : seenAlpha.toFixed(3); if (!seenAlpha) return;
    const glow = clamp(q.glow.x + flash * 0.4, 0.1, 1.9), g1 = min(glow, 1.4), r = coreR(), R = S * (dark ? 1.12 : 0.92) * lerp(0.8, 1.1, clamp(glow / 1.2)), RL = S * 1.75;
    reach(x - S * 1.2, y - S * 1.2, x + S * 1.2, y + S * 1.2); for (const n of tail) reach(n.x - S * 0.2, n.y - S * 0.2, n.x + S * 0.2, n.y + S * 0.2); reachL(x - R - 2, y - R - 2, x + R + 2, y + R + 2);

    /* 1. her light on the things around her: a breath of it on the face, a bright line on the edge */
    for (const b of lits) {
      const d = hypot(max(b.x - x, 0, x - b.x - b.w), max(b.y - y, 0, y - b.y - b.h)); if (d > RL) continue;
      G.beginPath(); G.roundRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1, max(0, b.r - 0.5)); G.fillStyle = radial(G, x, y, RL, (u) => (1 - u) ** 2.2 * (dark ? 0.24 : 0.2) * g1 * (b.h < S * 1.1 && !b.own ? 0.4 : 1), (u) => u * 0.7); G.fill();
      if (!b.bare) { O.beginPath(); O.roundRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1, max(0, b.r - 0.5)); O.lineWidth = b.own ? 1.6 : 1.2; O.strokeStyle = radial(O, x, y, RL, (u) => (1 - u) ** 1.6 * (b.own ? 1.1 : b.holds ? 0.28 : 0.7) * g1, (u) => (dark ? -0.25 : 0.15) + u * 0.4); O.stroke(); }
      for (const f of [reach, reachL]) f(max(b.x, x - RL) - 1, max(b.y, y - RL) - 1, min(b.x + b.w, x + RL) + 1, min(b.y + b.h, y + RL) + 1);
    }
    /* 2. the way she came */
    for (const m of trail) { const u = m.life / 0.6, w = S * (0.05 + m.w * 0.07) * (1 + u * 1.2); G.globalAlpha = (1 - u) ** 2 * (0.05 + m.w * 0.12); G.drawImage(dab(m.mood), m.x - w, m.y - w, w * 2, w * 2); reachL(m.x - w, m.y - w, m.x + w, m.y + w); } G.globalAlpha = 1;
    /* 3. halo: light at night, pigment on paper. It turns warmer or deeper as it runs out. */
    G.fillStyle = radial(G, x, y, R, dark ? (u) => ((1 - u) ** 3 * 0.55 + exp(-u * u * 60) * 0.3) * g1 : (u) => ((1 - u) ** 2.6 * 0.5 + exp(-u * u * 24) * 0.34) * g1, (u) => (dark ? u * 0.9 : -0.05 + u)); G.fillRect(x - R, y - R, R * 2, R * 2);
    drawInk(G, true);
    /* 4. sound comes in: arcs that close on her from the side she leans to */
    for (const a of arcs) if (a.u > 0) { const rr = S * lerp(seat?.slot ? 0.4 : 0.92, 0.3, a.u ** 0.85), al = sin(Math.PI * min(1, a.u)) ** 0.8 * a.a, c = look ? atan2(q.ly.x, q.lx.x || 0.01) : face > 0 ? -0.12 : Math.PI + 0.12; O.lineCap = 'round'; for (const [w, v] of [[0.44, 0.4], [0.28, 0.6]]) { O.lineWidth = max(1, S * lerp(0.014, 0.03, a.u)); O.strokeStyle = css(hue(rr / S, dark ? -0.15 : 0.3), al * v * 1.2); O.beginPath(); O.arc(x, y, rr, c - w, c + w); O.stroke(); } }

    drawInk(O, false); for (const i of ink) reach(i.x - 3, i.y - 3, i.x + 3, i.y + 3);
    drawWings(g1, O); drawWisp(g1);

    /* 5. the core: a small sun, its hot middle turned to what she looks at */
    const sq = clamp(q.sq.x, -0.42, 0.5), sp = hypot(vx, vy), fast = mode === 'fly' && sp > S * 2, dir = fast ? atan2(vy, vx) : Math.PI / 2 + q.roll.x * DEG * 0.5, rr = r * lerp(0.92, 1.1, clamp(glow - 0.4)), hx = clamp(q.lx.x, -1, 1) * rr * 0.38, hy = clamp(q.ly.x, -1, 1) * rr * 0.38, dim = clamp(glow / 0.8, dark ? 0.5 : 0.7, 1);
    O.save(); O.translate(x, y); O.rotate(dir); O.scale(1 + sq, 1 / (1 + sq)); O.rotate(-dir); const cg = O.createRadialGradient(hx, hy, 0, 0, 0, rr * 1.42);
    for (const [u, tone, a] of dark ? [[0, -1, 1], [0.32, -0.92, 1], [0.6, -0.35, 1], [0.76, 0.1, 0.85], [1, 0.5, 0]] : [[0, -1, 1], [0.16, -0.86, 1], [0.42, -0.42, 1], [0.6, -0.04, 1], [0.7, 0.5, 0.94], [0.8, 0.75, 0.36], [1, 0.9, 0]]) cg.addColorStop(u, css(hue(u * 0.12, tone < 0 ? tone * dim : tone), a));
    O.fillStyle = cg; O.beginPath(); O.arc(0, 0, rr * 1.44, 0, TAU); O.fill(); O.restore();
    drawWings(g1, O, true);

    /* 6. grains */
    O.globalCompositeOperation = dark ? 'lighter' : 'source-over'; O.lineCap = 'round';
    for (const m of motes) {
      const u = m.life / m.ttl, a = (1 - u) ** 1.2 * (0.7 + 0.3 * noise(t * 5 + m.ph, 16)) * smooth(m.life * 9), w = m.r * (1 - u * 0.4), p = PAL[dark ? 'dark' : 'light'][m.mood], D = w * 4, v = hypot(m.vx, m.vy) || 1, l = m.ray ? min(0.13 * S, v * 0.045) : 0; O.globalAlpha = clamp(a * (dark ? 0.5 : 0.35)); O.drawImage(dab(m.mood), m.x - D, m.y - D, D * 2, D * 2); O.globalAlpha = clamp(a); O.strokeStyle = css(dark ? mix(p[1], p[0], 0.55) : mix(p[1], p[2], 0.35)); O.lineWidth = w * 2; O.beginPath(); O.moveTo(m.x - m.vx / v * l, m.y - m.vy / v * l); O.lineTo(m.x + 0.01, m.y); O.stroke(); reach(m.x - D - l, m.y - D - l, m.x + D + l, m.y + D + l);
    }
    O.globalAlpha = 1; O.globalCompositeOperation = 'source-over';
  }

  const blend = () => { glowCanvas.style.mixBlendMode = dark ? 'screen' : 'multiply'; }; blend();
  /** The canvases cover the visible part of the stage and a margin. They scroll with the page, so she does not lag behind it. */
  function fit() {
    const w = stage.clientWidth, h = stage.clientHeight, mw = min(w, Math.ceil(innerWidth)), mh = min(h, Math.ceil(innerHeight * 1.25));
    if (w !== W || h !== H || mw !== cw || mh !== ch) { W = w; H = h; cw = mw; ch = mh; canvas.width = max(1, cw * DPR); canvas.height = max(1, ch * DPR); glowCanvas.width = max(1, Math.ceil(cw * LQ)); glowCanvas.height = max(1, Math.ceil(ch * LQ)); for (const c of [canvas, glowCanvas]) { c.style.width = cw + 'px'; c.style.height = ch + 'px'; c.style.transform = ''; } winX = winY = 0; dirty = dirtyL = null; }
    if (ch < H || cw < W) { const b = windowBox(); if (b.y0 < winY || b.y1 > winY + ch || b.x0 < winX || b.x1 > winX + cw + 1) { winY = Math.round(clamp((b.y0 + b.y1 - ch) / 2, 0, H - ch)); winX = Math.round(clamp((b.x0 + b.x1 - cw) / 2, 0, W - cw)); for (const [c, g] of [[canvas, ctx], [glowCanvas, lx]]) { c.style.transform = `translate(${winX}px,${winY}px)`; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); } dirty = dirtyL = null; } }
  }

  /* ================================ the still version: one drawing per mood, equally clear ================================ */
  function pose() {
    shown = mood; const p = POSE[mood], near = (face = seat?.face ?? face) > 0 ? 0 : 1; mode = 'sit'; path = gather = gesture = pen = null; off = {}; after = []; entering = false; air = lean = leanV = hop = hopV = spin = spinV = level = flash = 0; vx = vy = 0; trail = []; motes = []; arcs = []; ink = []; fronts = [{ mood, r: 99 }]; S = goal;
    for (const i of [0, 1]) { q['fa' + i].x = p.fa + ((i === near ? p.nfa : p.ffa) ?? 0); q['fe' + i].x = p.fe + ((i === near ? p.nfe : p.ffe) ?? 0); q['ha' + i].x = p.ha; } for (const k of ['he', 'ft', 'ht', 'fc', 'hc', 'pit', 'sit', 'glow', 'tip', 'ly']) q[k].x = p[k]; q.yaw.x = face * p.yaw; q.roll.x = face * p.roll * (seat?.slot ? 0.3 : 1); q.veil.x = p.veil ?? 0; q.sq.x = 0; for (const k in q) q[k].v = 0; q.lx.x = sin(q.yaw.x * DEG) * 0.55;
    if (look) { const o = isEl(look) ? (() => { const r = rectOf(look); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; })() : look; q.lx.x = clamp((o.x - x) / S, -0.9, 0.9); q.ly.x = clamp((o.y - y) / S, -0.9, 0.9); }
    if (seat) { x = seat.x + sin(q.roll.x * DEG) * 0.3 * S; y = seat.y - p.sit * S; }
    for (const n of tail) { n.x = x; n.y = y; n.vx = n.vy = 0; } for (let i = 0; i < 160; i++) wisp(1 / 120);
    if (mood === 'think') { pen = { t: 0, T: 2.6, n: 4.2, h: 1, f: 3, y: 0 }; for (let i = 0; i < 300; i++) { pen.t += 1 / 120; wisp(1 / 120); if (i > 60) for (const o of ink) o.t -= 1 / 240; } pen = null; }
    if (mood === 'listen') arcs = [{ u: 0.18, a: 1.1 }, { u: 0.5, a: 1 }, { u: 0.8, a: 1 }];
    if (mood === 'done') for (let i = 0; i < 9; i++) { const a = -Math.PI * (0.02 + 0.96 * i / 8), d = (0.66 + 0.1 * (i % 2)) * S; motes.push({ x: x + cos(a) * d, y: y + sin(a) * d + 0.05 * S, vx: cos(a), vy: sin(a), r: (i % 2 ? 0.014 : 0.022) * S + 0.3, life: 0.25, ttl: 1, ph: i, mood, ray: 0 }); }
  }
  let faded = false;
  function redrawStill() {
    if (dead) return; fit(); const ghosts = faded && !manual && canvas.animate ? [glowCanvas, canvas].map((c) => { const o = c.cloneNode(); if (c.width) o.getContext('2d').drawImage(c, 0, 0); stage.append(o); return o; }) : []; if (seat?.el?.isConnected) follow();
    pose(); measureLit(); draw(); ghosts.forEach((o) => o.animate({ opacity: [1, 0] }, 180).finished.catch(() => {}).then(() => o.remove())); if (ghosts.length) for (const c of [canvas, glowCanvas]) c.animate({ opacity: [0, 1] }, 180); faded = true;
  }

  /* ================================ the loop: runs only while something moves ================================ */
  let raf = 0, timer = 0, last = 0, dead = false, seen = true, watching = 0, frames = 0;
  function advance(dt) { follow(); const n = max(1, Math.ceil(dt * 120 - 1e-6)); for (let i = 0; i < n; i++) step(dt / n); if (litAge > 0.4) measureLit(); draw(); frames++; }
  function frame(now) {
    raf = 0; if (dead) return; const dt = last ? clamp((now - last) / 1000, 0.001, 0.05) : 1 / 60; last = now; advance(dt);
    if (quiet > 0.08) { last = 0; clearTimeout(timer); timer = setTimeout(() => { t = max(t, nextHabit); wake(); }, max(0.15, nextHabit - t) * 1000); return; }
    raf = requestAnimationFrame(frame);
  }
  function wake() { quiet = 0; if (dead || manual || still || raf || document.hidden || !seen) return; clearTimeout(timer); last = 0; raf = requestAnimationFrame(frame); }
  function halt() { cancelAnimationFrame(raf); clearTimeout(timer); raf = 0; last = 0; }
  /** The page changed: for a short time she checks if her seat moves (one rect per frame, no drawing unless it does). */
  function watch(ms = 450) { if (manual || dead) return; const until = performance.now() + ms, on = watching > 0; watching = max(watching, until); if (on) return; const look1 = () => { if (dead || performance.now() > watching) { watching = 0; return; } if (!raf && follow()) { if (still) { pose(); measureLit(); draw(); } else if (mode === 'sit') { measureLit(); draw(); } else wake(); } requestAnimationFrame(look1); }; requestAnimationFrame(look1); }
  function onMove() { if (dead) return; if (seat?.el && follow()) { if (still) pose(); measureLit(); draw(); } else if (ch < H || cw < W) { const a = winY, b = winX; fit(); if (a !== winY || b !== winX) draw(); } }

  const undo = [], listen = (el, ev, fn, o) => { el.addEventListener(ev, fn, o); undo.push(() => el.removeEventListener(ev, fn, o)); };
  listen(window, 'scroll', onMove, { passive: true, capture: true }); listen(window, 'resize', onMove, { passive: true });
  listen(mqStill, 'change', refresh); listen(mqDark, 'change', refresh);
  if (!manual) {
    listen(document, 'visibilitychange', () => (document.hidden ? halt() : wake()));
    for (const ev of ['transitionrun', 'animationstart', 'toggle', 'input']) listen(stage, ev, () => watch(600), { passive: true, capture: true });
    listen(window, 'pointermove', (e) => { if (still || e.pointerType === 'touch') return; const s = stageBox(), p = { x: e.clientX - s.left, y: e.clientY - s.top }, d = hypot(p.x - x, p.y - y), moved = pointer ? hypot(p.x - pointer.x, p.y - pointer.y) : 0; pointer = p; if (d < S * 3.4 && d > S * 0.3 && moved > 1 && mode === 'sit' && !gesture && !pen && performance.now() - bored > 3200) { interest = 1; bored = performance.now(); wake(); } }, { passive: true }); // one look, then she has seen it
  }
  const ro = new ResizeObserver(() => { if (dead) return; const had = W; fit(); if (seat?.el?.isConnected && had && mode === 'sit') { follow(); } if (still) { pose(); measureLit(); draw(); } else { measureLit(); draw(); if (had) watch(); } }); ro.observe(stage);
  const mo = new MutationObserver((list) => { if (list.every((m) => m.target === canvas || m.target === glowCanvas)) return; if (themeOpt === 'auto' && isDark() !== dark) refresh(); watch(); }); mo.observe(stage, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'data-theme'], characterData: true }); const themed = stage.closest('[data-theme]'); if (themed && themed !== stage) mo.observe(themed, { attributes: true, attributeFilter: ['data-theme'] });
  const io = new IntersectionObserver((e) => { seen = e.at(-1).isIntersecting; if (seen) wake(); else halt(); }); if (!manual) io.observe(stage);

  W = 0; fit(); seat = { el: null, free: true, x: W / 2, y: min(H * 0.4, innerHeight * 0.4), face: 1 }; pose(); arcs = []; ink = []; motes = []; nextHabit = 2; if (still) { draw(); faded = false; } else { draw(); wake(); }
  return {
    setMood, moveTo, act, lookAt, hear, setSize, tick: (dt) => { if (!dead && !still) advance(clamp(+dt || 0, 0, 0.25)); },
    setTheme: (th) => { themeOpt = th; refresh(); }, setStill: (v) => { stillOpt = !!v; refresh(); },
    state: () => ({ x, y, mood, size: S, perched: mode === 'sit' && !seat?.free, mode, doing: pen ? 'write' : gesture?.name ?? null, resting: still || (manual ? quiet > 0.08 : !raf), frames }),
    destroy() { dead = true; halt(); ro.disconnect(); io.disconnect(); mo.disconnect(); undo.forEach((f) => f()); canvas.remove(); glowCanvas.remove(); },
  };
}
