import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { drawBody } from './light-body.js';
import { GESTURE, HABITS, IDLE, MOODS, POSE, createIdle, css, lightAt, mixLight } from './light-moods.js';

const SIZES = [24, 132];
const THEMES = [false, true];
const PARTS = ['core', 'halo', 'wing', 'edge'];

/** A 2D context that records what is drawn: every point in page pixels (through the transform), every fill and clip. */
function recorder() {
  const log = { points: [], fills: [], clips: 0, colors: [] };
  let m = [1, 0, 0, 1, 0, 0]; // [a, b, c, d, e, f] as in a canvas
  const stack = [];
  const times = ([a, b, c, d, e, f]) => {
    m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  };
  const point = (x, y) => {
    assert.ok(Number.isFinite(x) && Number.isFinite(y), `a point is not a number: ${x}, ${y}`);
    log.points.push([m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  };
  const gradient = (kind) => ({ kind, addColorStop: (u, color) => { assert.ok(u >= 0 && u <= 1); log.colors.push(color); } });
  let arcs = 0;
  const ctx = {
    log,
    save: () => stack.push([...m]), restore: () => { m = stack.pop(); },
    translate: (x, y) => times([1, 0, 0, 1, x, y]), scale: (x, y) => times([x, 0, 0, y, 0, 0]),
    rotate: (a) => times([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    beginPath: () => { arcs = 0; }, closePath: () => {}, stroke: () => {},
    moveTo: point, lineTo: point,
    quadraticCurveTo: (a, b, x, y) => { point(a, b); point(x, y); },
    arc: (x, y, r) => { arcs++; for (const [u, v] of [[r, 0], [-r, 0], [0, r], [0, -r]]) point(x + u, y + v); },
    fillRect: (x, y, w, h) => { point(x, y); point(x + w, y + h); log.fills.push({ rect: true, style: ctx.fillStyle }); },
    fill: () => log.fills.push({ arcs, style: ctx.fillStyle }),
    clip: () => { log.clips++; },
    createLinearGradient: () => gradient('linear'), createRadialGradient: () => gradient('radial'),
  };
  return ctx;
}

function drawn(mood, size, dark, extra = {}) {
  const ctx = recorder(), glow = recorder();
  drawBody(ctx, glow, { x: 500, y: 400, size, face: 1, pose: POSE[mood], light: lightAt(mood, dark), wings: {}, dark, ...extra });
  return { ctx, glow };
}
function assertInside({ ctx, glow }, size, what) {
  for (const [x, y] of [...ctx.log.points, ...glow.log.points]) {
    assert.ok(Math.abs(x - 500) <= 1.2 * size + 1e-6 && Math.abs(y - 400) <= 1.2 * size + 1e-6, `${what}: (${x}, ${y}) is outside`);
  }
}
/** Each wing is clipped once, to hold the light on its front edge. */
const wingsOf = ({ ctx }) => ctx.log.clips;
const coresOf = ({ ctx }) => ctx.log.fills.filter((f) => f.arcs === 1 && f.style.kind === 'radial').length;

test('there are seven moods, each with a pose, habits and a light in both themes', () => {
  assert.deepEqual(MOODS, ['rest', 'listen', 'think', 'ask', 'done', 'trouble', 'sleep']);
  assert.deepEqual(Object.keys(POSE), MOODS);
  assert.deepEqual(Object.keys(HABITS), MOODS);
  for (const dark of THEMES) {
    const seen = new Set();
    for (const mood of MOODS) {
      const light = lightAt(mood, dark);
      assert.deepEqual(Object.keys(light), PARTS);
      for (const part of PARTS) assert.ok(light[part].length === 3 && light[part].every(Number.isFinite), `${mood} ${part}`);
      seen.add(css(light.halo));
    }
    assert.equal(seen.size, MOODS.length);
  }
  for (const mood of MOODS) assert.notDeepEqual(lightAt(mood, true), lightAt(mood, false), mood);
  assert.deepEqual(lightAt('nope', true), lightAt('rest', true));
});

test('css gives the color back from Lab', () => {
  assert.equal(css(lightAt('rest', true).halo), 'rgba(255,208,113,1.0000)');
  assert.equal(css(lightAt('listen', false).edge, 0.5), 'rgba(18,63,156,0.5000)');
});

test('mixLight between each pair of moods never turns gray', () => {
  const saturation = (color) => {
    const rgb = css(color).match(/\d+/g).slice(0, 3).map(Number), high = Math.max(...rgb), low = Math.min(...rgb);
    return (high - low) / (255 - Math.abs(high + low - 255) || 1); // as in HSL
  };
  for (const dark of THEMES) for (const from of MOODS) for (const to of MOODS) {
    for (let step = 0; step <= 20; step++) {
      const light = mixLight(lightAt(from, dark), lightAt(to, dark), step / 20);
      for (const part of PARTS) assert.ok(saturation(light[part]) > 0.1, `${from} to ${to}, ${part}, step ${step}, dark ${dark}`);
    }
  }
});

test('mixLight starts at the first light and ends at the second', () => {
  const a = lightAt('rest', true), b = lightAt('listen', true);
  for (const part of PARTS) {
    assert.equal(css(mixLight(a, b, 0)[part]), css(a[part]));
    assert.equal(css(mixLight(a, b, 1)[part]), css(b[part]));
  }
});

test('every gesture ends at the pose of its mood, and every habit is a gesture', () => {
  for (const [name, keys] of Object.entries(GESTURE)) {
    assert.deepEqual(keys.at(-1)[1], {}, name);
    for (const [seconds] of keys) assert.ok(seconds >= 0, name);
  }
  for (const [mood, { enter, list = [] }] of Object.entries(HABITS)) {
    if (enter) assert.ok(GESTURE[enter], `${mood} enters with ${enter}`);
    for (const [name] of list) assert.ok(GESTURE[name], `${mood} has ${name}`);
  }
});

for (const dark of THEMES) {
  test(`drawBody draws four wings and one core for each mood ${dark ? 'at night' : 'on paper'}, inside 2.4 times her size`, () => {
    for (const mood of MOODS) for (const size of SIZES) for (const face of [1, -1]) {
      const d = drawn(mood, size, dark, { face }), what = `${mood} at ${size}, face ${face}`;
      assert.equal(wingsOf(d), 4, what);
      assert.equal(coresOf(d), 1, what);
      assert.equal(d.glow.log.fills.length, 1, `${what}: one halo`);
      assertInside(d, size, what);
      for (const color of [...d.ctx.log.colors, ...d.glow.log.colors]) assert.match(color, /^rgba\(\d+,\d+,\d+,[\d.]+\)$/);
    }
  });
}

test('each key pose of each gesture stays inside 2.4 times her size', () => {
  for (const mood of MOODS) for (const [name, keys] of Object.entries(GESTURE)) for (const [, off] of keys) {
    const pose = { ...POSE[mood] };
    for (const [channel, v] of Object.entries(off)) pose[channel] = (pose[channel] ?? 0) + v;
    for (const size of SIZES) assertInside(drawn(mood, size, true, { pose }), size, `${mood} ${name}`);
  }
});

test('beating wings stay four sharp wings, with a blur, inside the box', () => {
  for (const beat of [0, 0.25, 0.5, 0.75]) for (const size of SIZES) {
    const d = drawn('rest', size, false, { wings: { air: 1, beat, amp: 50, mean: 5 } });
    assert.equal(wingsOf(d), 4);
    assert.ok(d.ctx.log.fills.length > drawn('rest', size, false).ctx.log.fills.length);
    assertInside(d, size, `beat ${beat}`);
  }
});

test('the speed of each wing on a seat bends it', () => {
  const still = drawn('rest', 132, false).ctx.log.points;
  for (const wing of ['fa0', 'fa1', 'ha0', 'ha1']) {
    const bent = drawn('rest', 132, false, { wings: { speed: { [wing]: 400 } } });
    assert.equal(wingsOf(bent), 4, wing);
    assert.notDeepEqual(bent.ctx.log.points, still, wing);
  }
});

test('a gesture moves only what her motion reads', () => {
  const read = new Set([...Object.values(POSE).flatMap(Object.keys), 'hop', 'bounce', 'turn', 'loop', 'flap', 'lx', 'sq', 'nfa', 'nfe', 'nha', 'ffa', 'ffe']);
  for (const [name, keys] of Object.entries(GESTURE)) for (const [, off] of keys) {
    for (const channel of Object.keys(off)) assert.ok(read.has(channel), `${name} moves ${channel}`);
  }
});

test('no name of a removed part is left in her modules', () => {
  for (const file of readdirSync(new URL('.', import.meta.url)).filter((f) => /^light.*(?<!\.test)\.js$/.test(f))) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /drawInk|\bink\b|state\.tail|\barcs\b|\bdust\b|'write'|\bslow:/, file);
  }
});

test('the modules have no page access and no clock', () => {
  for (const file of ['./light-body.js', './light-moods.js', './light-wing.js']) {
    const code = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /\b(document|window|navigator|matchMedia|getComputedStyle|setTimeout|setInterval|requestAnimationFrame|performance|Date)\b/, file);
    for (const line of code.split('\n')) assert.ok(line.length <= 160, `${file}: ${line}`);
  }
});

test('drawBody banks her with the roll the caller gives, in the air too', () => {
  const wings = { air: 1, beat: 0.2, amp: 50 };
  const level = drawn('rest', 132, false, { wings }).ctx.log.points;
  assert.notDeepEqual(drawn('rest', 132, false, { wings, roll: 30 }).ctx.log.points, level);
  assert.deepEqual(drawn('rest', 132, false, { wings, roll: 0 }).ctx.log.points, level);
});

/** A random source with the same line each run. */
const line = (seed = 1) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const BIG = IDLE.list.map(([name]) => name);

test('the wait between two movements is 6 to 14 s', () => {
  assert.equal(createIdle(() => 0).wait(), 6);
  assert.ok(Math.abs(createIdle(() => 1).wait() - 14) < 1e-9);
});

test('no movement and no small habit comes twice in a row, and the loop at most once in 40 s', () => {
  const idle = createIdle(line()), seen = new Set();
  let last, lastSmall, loop = -Infinity;
  for (let now = 0; now < 20_000; now += 10) {
    const big = idle.next(now), small = idle.small();
    assert.ok(BIG.includes(big) && big !== last, `${big} after ${last}`);
    assert.ok(HABITS.rest.list.some(([name]) => name === small) && small !== lastSmall, `${small} after ${lastSmall}`);
    if (big === 'loop') {
      assert.ok(now - loop >= IDLE.loopEvery, `a loop ${now - loop} s after the last`);
      loop = now;
    }
    seen.add(big);
    [last, lastSmall] = [big, small];
  }
  assert.deepEqual([...seen].sort(), [...BIG].sort());
  const eager = createIdle(() => 0.999); // it takes the last of the list, the loop, when it may
  assert.deepEqual([0, 39].map((now) => [eager.next(now), eager.next(now)]).flat().filter((n) => n === 'loop').length, 1);
});

test('only a gesture with room is chosen; with no room she flutters on her seat, or else does a habit that stays in her resting box', () => {
  const idle = createIdle(line(3));
  for (let now = 0; now < 500; now += 10) assert.ok(['turn', 'shiver'].includes(idle.next(now, { fits: (n) => n === 'turn' || n === 'shiver' })));
  const onSeat = { fits: (n) => n === 'shiver' };
  assert.deepEqual([idle.next(600, onSeat), idle.next(610, onSeat)], ['shiver', 'shiver']);
  const none = { fits: () => false };
  for (let now = 620; now < 690; now += 1) assert.ok(IDLE.still.includes(idle.next(now, none)) && IDLE.still.includes(idle.small(() => false)));
  const small = HABITS.rest.list.map(([name]) => name);
  for (let now = 700; now < 1200; now += 10) assert.ok(small.includes(idle.next(now, { calm: true })));
});
