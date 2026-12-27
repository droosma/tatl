/**
 * The fairy's seven moods: their light, their poses, her gestures and habits. Data, color and
 * the choice of her habits at rest. Ported from docs/design/one-light/js/fairy.js.
 * Angles are in degrees, seconds are seconds.
 */
import { clamp, lerp } from './light-wing.js';

const { sin, cos, hypot, atan2, cbrt, PI } = Math;
const TAU = PI * 2;

export const MOODS = ['rest', 'listen', 'think', 'ask', 'done', 'trouble', 'sleep'];

/* color: OKLab, so that a mix keeps its light */
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => Math.round(255 * clamp(c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
function lab(hex) {
  const n = parseInt(hex.slice(1), 16), r = lin((n >> 16) / 255), g = lin((n >> 8 & 255) / 255), b = lin((n & 255) / 255);
  const l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}
/** A Lab color as a CSS rgba() string. */
export function css([L, A, B], a = 1) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const r = gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const b = gam(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return `rgba(${r},${g},${b},${clamp(a).toFixed(4)})`;
}
export const mix = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// [core, halo, wing, edge]: the white-hot middle, the mood, the hue it turns to where the light runs out, and the fine line that holds her shape.
// On paper the light is pigment: clear and saturated, never lighter than the sheet, never grey. The edge is a dark of the same hue.
const HEX = {
  dark: {
    rest: ['#FFF9E6', '#FFD071', '#FF9B52', '#FFE9BC'], listen: ['#F0FBFF', '#6CCBFF', '#5B7CFF', '#CDEBFF'],
    think: ['#FAF2FF', '#B795FF', '#F07BE0', '#E6D8FF'], ask: ['#FFFBE0', '#FFC02E', '#FF8420', '#FFE7A6'],
    done: ['#F2FFF6', '#6FEBB0', '#37C6D8', '#CFFBE3'], trouble: ['#FFE3D2', '#FF6A4D', '#B3205A', '#FFB6A0'],
    sleep: ['#FAFCFF', '#C4CEE8', '#7F8FC9', '#DCE4FA'],
  },
  light: {
    rest: ['#FFFBE0', '#FFBE1F', '#F08A12', '#8A4E00'], listen: ['#F1FBFF', '#2FA9FF', '#4F60FF', '#123F9C'],
    think: ['#FBF5FF', '#9560FF', '#DD4FC6', '#4A1FA0'], ask: ['#FFFAD6', '#FFA200', '#FF6B0F', '#8E3A00'],
    done: ['#F2FFF8', '#16C686', '#0E9FC0', '#04604A'], trouble: ['#FFEFE7', '#F0492F', '#A81552', '#7A0F2C'],
    sleep: ['#FBFCFF', '#8F9FD6', '#6A6FC4', '#3E4688'],
  },
};
const PARTS = ['core', 'halo', 'wing', 'edge'];
const light = (colors) => Object.fromEntries(PARTS.map((part, i) => [part, colors[i]]));

/** The light of a mood, on night (dark) or on paper, as Lab colors. An unknown mood gives the light of rest. */
export function lightAt(mood, dark) {
  const theme = HEX[dark ? 'dark' : 'light'];
  return light((theme[mood] ?? theme.rest).map(lab));
}

/** Lab in its round form: the hue turns the short way and the strength of the color stays, so two far hues never meet in gray. */
function mixRound(a, b, t) {
  const ca = hypot(a[1], a[2]), cb = hypot(b[1], b[2]), ha = atan2(a[2], a[1]);
  let turn = atan2(b[2], b[1]) - ha;
  turn -= TAU * Math.round(turn / TAU);
  const c = lerp(ca, cb, t), h = ha + turn * t;
  return [lerp(a[0], b[0], t), c * cos(h), c * sin(h)];
}
/** The light on the way from a to b, t from 0 to 1. */
export const mixLight = (a, b, t) => light(PARTS.map((part) => mixRound(a[part], b[part], clamp(t))));

/* How each mood holds itself.
   A wing turns on its hinge around a stroke axis. fa/ha: angle of the front and hind pair, 0 spread to the side, 90 folded behind her.
   fe/he: raised in the plane of the wing. ft/ht: where the fold goes, + up and back, - down and back. fc/hc: how far the wing curves, + up and over her.
   The prefix n is an extra for the front wing nearest to you, f for the one on the far side: that is the side she faces.
   yaw: turned away from you. pit: tipped forward. roll: leans the way she faces. sit: height of the core over the edge.
   veil: 1 lays the front wings over her like a leaf. tip: the end of her wisp, + up. ly: where the light in her core sits, + low, - high. */
export const POSE = {
  rest: { fa: 68, fe: -2, ft: 20, fc: 42, ha: 66, he: -24, ht: 0, hc: 34, yaw: 48, pit: 4, roll: 0, sit: 0.205, glow: 0.8, tip: 44, ly: -0.1 },
  listen: { fa: 26, fe: 40, ft: 34, fc: 16, ha: 62, he: -20, ht: 0, hc: 30, yaw: 42, pit: 12, roll: 19, sit: 0.235, glow: 0.92, tip: 10, ly: 0 },
  think: { fa: 58, fe: 16, ft: 30, fc: 30, ha: 58, he: -16, ht: 6, hc: 30, yaw: 42, pit: -4, roll: -9, sit: 0.225, glow: 0.9, tip: 50, ly: -0.25 },
  ask: {
    fa: 70, fe: -8, ft: 14, fc: 40, ffa: -62, ffe: 76, ha: 62, he: -24, ht: 0, hc: 30, yaw: 30, pit: -6, roll: 7, sit: 0.245, glow: 1.1, tip: 46, ly: -0.3,
  },
  done: { fa: 26, fe: 34, ft: 40, fc: 20, ha: 24, he: -18, ht: 20, hc: 20, yaw: 36, pit: -6, roll: 0, sit: 0.24, glow: 1.1, tip: 54, ly: -0.25 },
  trouble: {
    fa: 66, fe: -14, ft: 10, fc: -60, ffa: -22, ffe: -14, ha: 62, he: -50, ht: 0, hc: -6, yaw: 44, pit: 10, roll: 5, sit: 0.25, glow: 0.5, tip: -10, ly: 0.65,
  },
  sleep: { fa: 84, fe: 14, ft: 4, fc: -20, ha: 82, he: -24, ht: 0, hc: 0, yaw: 70, pit: 0, roll: 0, sit: 0.17, glow: 0.36, tip: 84, ly: 0.3, veil: 1 },
};

/* Gestures: [seconds, { channel: offset on the pose }]. The last key has no offset: she ends at the pose of her mood.
   hop: jump, in S per second. flap: wings beat. yaw, roll and lx count the way she faces. */
const wave = (v) => [0.13, { ffa: -6, ffe: 8 + v, pit: -5, roll: -7, glow: 0.35, ly: -0.3 }];
const hello = (v) => [0.13, { yaw: -20, roll: -8, ffa: -64, ffe: 66 + v, fa: -4, pit: -6, glow: 0.35, ly: -0.3 }];
const END = [0, {}];
export const GESTURE = {
  settle: [[0.13, { fa: -46, fe: 26, ha: -40, sq: -0.12 }], [0.12, { fa: -18, fe: 10, ha: -20 }], [0.12, { fa: 7, ha: 6 }], [0.25, {}]],
  nod: [
    [0.12, { pit: -8, sq: 0.1, ly: -0.5, fa: -6 }], [0.15, { pit: 26, sq: -0.2, ly: 1, sit: -0.02, fa: 8, glow: 0.15 }],
    [0.14, { pit: -6, sq: 0.06, ly: -0.2 }], [0.13, { pit: 16, sq: -0.1, ly: 0.7 }], [0.3, {}],
  ],
  shake: [
    [0.12, { yaw: -40, sq: -0.08, fa: -14 }], [0.14, { yaw: -88, lx: -0.8, roll: -12, fa: -14 }], [0.15, { yaw: 14, lx: 0.6, roll: 12, fa: -14 }],
    [0.15, { yaw: -78, lx: -0.7, roll: -10, fa: -10 }], [0.15, { yaw: -8, lx: 0.4, roll: 6 }], [0.3, { ly: 0.2 }], END,
  ],
  greet: [
    [0.13, { sq: -0.24, sit: -0.03, yaw: -20 }], [0.22, { hop: 3.1, sq: 0.18, yaw: -20, ffa: -62, ffe: 70, flap: 0.7, glow: 0.4 }],
    ...[30, -8, 30, -6, 26].map(hello), [0.3, { ffa: -20, ffe: 24 }], END,
  ],
  bow: [
    [0.2, { fa: -30, fe: 14, ha: -20, sq: 0.12, pit: -10, ly: -0.6, yaw: -10 }],
    [0.42, { fa: 34, fe: -44, ha: 28, he: -14, sq: -0.16, pit: 30, roll: 30, sit: -0.07, ly: 1, glow: -0.1 }],
    [0.24, { pit: 24, roll: 26, sit: -0.06, ly: 0.9, fa: 32, fe: -40, ha: 26, he: -12 }], [0.3, { fa: -4, sq: 0.06, pit: -4 }], END,
  ],
  startle: [
    [0.1, { hop: 4.4, flap: 1, sq: 0.24, fa: -60, fe: 30, ha: -50, roll: -22, glow: 0.7 }],
    [0.22, { flap: 0.9, fa: -50, fe: 26, ha: -40, roll: -20, glow: 0.45, lx: 0.8 }],
    [0.3, { fa: -36, fe: 18, ha: -26, roll: -12, glow: 0.15, lx: 0.8, sq: -0.05 }], [0.35, { fa: -14, roll: -5, lx: 0.5 }], END,
  ],
  // habits at rest
  look: [[0.5, { yaw: -64, lx: -0.7, ly: -0.2, roll: -4, fa: -8 }], [0.45, { yaw: -84, lx: -0.8, ly: 0.1, roll: -5, fa: -8 }],
    [0.5, { lx: 0.4, ly: 0.2, roll: 3 }], END],
  peek: [[0.2, { sq: 0.08, pit: -4 }], [0.8, { roll: 24, pit: 14, ly: 0.9, lx: 0.5, fa: -16, fe: 10, ha: -6, tip: 20 }], [0.25, { roll: -5, sq: 0.05 }],
    [0.25, {}]],
  stretch: [[0.35, { nfa: -20, roll: -4 }], [0.7, { nfa: -58, nfe: 34, fc: -14, roll: -12, pit: -8, glow: 0.14, ly: -0.4, sq: 0.08 }],
    [0.15, { nfa: 10, sq: -0.06 }], [0.3, {}]],
  flick: [[0.07, { fa: -26, ha: -20 }], [0.08, { fa: 10, ha: 6 }], [0.08, { fa: -16, ha: -14 }], [0.25, {}]],
  breath: [[0.9, { sq: 0.09, fa: -8, ha: -7, glow: 0.2, sit: 0.012 }], [0.9, { sq: -0.03, glow: -0.04 }], END],
  curl: [[0.3, { tip: 60, ly: 0.4 }], [0.3, { tip: -30, ly: 0.6, roll: 5 }], [0.3, { tip: 40 }], [0.2, {}]],
  // movements at rest that one sees across the room (IDLE). bounce: a hop in pixels. turn: she turns to the other side and stays so.
  // loop: she flies a small round from her seat and back, in the time of the keys that carry it.
  flutter: [[0.08, { sq: -0.14 }], [0.2, { bounce: 7, flap: 1, sq: 0.12, glow: 0.2 }], [0.36, { flap: 1, glow: 0.2 }], [0.2, {}]],
  shiver: [[0.45, { flap: 0.6, glow: 0.2 }], [0.2, {}]],
  spread: [[0.22, { fa: -40, fe: 20, ha: -30, yaw: -24, sq: -0.08 }],
    [0.55, { fa: -62, fe: 46, fc: -34, ha: -70, he: 2, yaw: -46, sit: 0.035, pit: -8, sq: 0.14, glow: 0.3, ly: -0.4 }],
    [0.2, { fa: -20, fe: 8, ha: -14 }], [0.25, {}]],
  turn: [[0.12, { sq: -0.1 }], [0.3, { turn: 1, flap: 0.7, sq: 0.08 }], [0.25, {}]],
  loop: [[1.6, { loop: 1, flap: 1, glow: 0.2 }], [0.2, {}]],
  // listen
  perk: [[0.1, { sq: -0.12, roll: -10 }], [0.26, { sq: 0.16, fa: -20, fe: 20, roll: -14, pit: -14, glow: 0.2 }], [0.3, {}]],
  catch: [[0.5, { roll: 3, fe: 5 }], [0.5, { roll: 6, fe: 9, glow: 0.12, pit: 4 }], [0.45, { fe: 3 }], END],
  // ask: a raised wing is a raised hand
  hand: [
    [0.13, { sq: -0.24, sit: -0.03, ffa: 40, ffe: -50 }], [0.2, { hop: 2.7, sq: 0.18, ffa: -6, ffe: 14, glow: 0.4, flap: 0.5, ly: -0.4 }],
    wave(-26), wave(14), wave(-24), wave(12), [0.4, { ffe: 4, glow: 0.15 }], [0.2, {}],
  ],
  // trouble
  sigh: [
    [0.7, { sit: 0.035, sq: 0.1, pit: -10, fa: -10, fe: 14, fc: 18, ly: -0.5, glow: 0.12 }], [0.2, { sit: 0.03, sq: 0.08, pit: -8, fe: 12, fc: 14, glow: 0.1 }],
    [0.9, { sit: -0.02, sq: -0.14, pit: 8, ly: 0.2, glow: -0.14, fe: -4 }], [0.5, {}],
  ],
  drop: [[0.09, { sq: -0.2, fa: -30, fe: 40, fc: 40, glow: 0.4 }], [0.3, { sq: 0.05, fa: -20, fe: 26, fc: 30, sit: 0.03 }], [0.5, { sq: -0.12, sit: -0.01 }],
    [0.4, {}]],
  try: [[0.35, { nfa: -20, nfe: 26, fc: 24, ly: -0.7, glow: 0.12, sit: 0.02 }], [0.2, { nfa: -14, nfe: 18, fc: 20, ly: -0.6, glow: 0.08 }],
    [0.6, { ly: 0.1, glow: -0.04 }], [0.3, {}]],
  // sleep
  nestle: [
    [0.55, { fa: -40, fe: 18, fc: 44, veil: -1.4, sq: 0.18, pit: -14, ly: -0.8, sit: 0.07, glow: 0.34, yaw: -24, ha: -26, he: 10, hc: 20 }],
    [0.35, { fa: -6, fe: 6, fc: 20, veil: -1, sq: 0.04, ly: 0, sit: 0.03, glow: 0.14 }], [0.8, { sq: -0.1, veil: -0.1 }], [0.6, {}],
  ],
  slumber: [[1.7, { sq: 0.12, glow: 0.24, sit: 0.012, ly: -0.12, veil: -0.06, he: 3 }], [2, { sq: -0.02, glow: -0.03 }], [0.3, {}]],
  twitch: [[0.08, { nfe: 9 }], [0.1, { nfe: -4 }], [0.08, { nfe: 6, tip: 20 }], [0.3, {}]],
};

/** She is glad: the hop of her greeting, then a bow. */
GESTURE.celebrate = [...GESTURE.greet.slice(0, 2), ...GESTURE.bow];

/** enter: the gesture when the mood begins. list: [habit, weight], a habit is a gesture. every: pause between habits in seconds.
 *  A mood without a list has no habits. */
export const HABITS = {
  rest: { enter: 'flick', list: [['look', 3], ['breath', 3], ['flick', 2], ['peek', 2], ['stretch', 1.6], ['curl', 1.6]] },
  listen: { enter: 'perk', every: [2.6, 4.6], list: [['catch', 1]] },
  think: { enter: null },
  ask: { enter: 'hand', every: [3, 4.2], list: [['hand', 3], ['peek', 1]] },
  done: { enter: null, every: [3, 4], list: [['flick', 1]] },
  trouble: { enter: 'drop', every: [16, 28], list: [['try', 2], ['sigh', 1]] },
  sleep: { enter: 'nestle', every: [5, 8], list: [['slumber', 8], ['twitch', 1]] },
};

/** What she does at rest so that one sees she lives. wait: seconds between two movements. A small habit goes in the middle of a wait
 *  of `between` seconds or more, so that she mostly sits still. loopEvery: the least seconds between two loops.
 *  still: the small habits that stay in her resting box. Each other gesture needs room. */
export const IDLE = {
  wait: [6, 14], between: 12, loopEvery: 40, list: [['flutter', 3], ['spread', 2], ['turn', 2], ['loop', 0.6]],
  still: ['look', 'breath', 'flick', 'curl'],
};

const draw = (list, random) => {
  let pick = random() * list.reduce((n, [, w]) => n + w, 0);
  return (list.find(([, w]) => (pick -= w) < 0) ?? list[0])[0];
};

/** The choice of her habits at rest. random gives 0 to 1, as Math.random. */
export function createIdle(random = Math.random) {
  let last = null, lastSmall = null, looped = -Infinity;
  const small = (fits = () => true) => (lastSmall = draw(
    HABITS.rest.list.filter(([name]) => name !== lastSmall && (IDLE.still.includes(name) || fits(name))), random,
  ));
  return {
    /** Seconds to the next movement. */
    wait: () => lerp(IDLE.wait[0], IDLE.wait[1], random()),
    small,
    /** The next movement, never the one before. now: seconds. fits(name): is there room for it? calm: only a small habit.
     *  Where no movement has room, she only flutters on her seat; where that has no room either, a small habit. */
    next(now, { fits = () => true, calm = false } = {}) {
      if (calm) return small(fits);
      const open = IDLE.list.filter(([name]) => name !== last && (name !== 'loop' || now - looped >= IDLE.loopEvery) && fits(name));
      if (!open.length) return fits('shiver') ? (last = 'shiver') : small(fits);
      last = draw(open, random);
      if (last === 'loop') looped = now;
      return last;
    },
  };
}
