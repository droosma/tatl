import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMotion, plan } from './light-flight.js';
import { POSE } from './light-moods.js';

const BOX = { x0: 0, y0: 0, x1: 1280, y1: 800 };
const FRAME = 1 / 60;
const SIT = POSE.rest.sit * 64;

/** She sits at from, then goes to to. Returns every step until she rests, with the time of the leap and of the landing. */
function flight(from, to, { seed = 1, pose } = {}) {
  const motion = createMotion({ seed, box: BOX });
  if (pose) motion.setPose(pose);
  motion.goTo(from);
  run(motion, 2);
  const start = motion.step(0);
  motion.goTo(to);
  return { motion, start, ...follow(motion) };
}
function run(motion, seconds) {
  return Array.from({ length: Math.round(seconds / FRAME) }, () => motion.step(FRAME));
}
function follow(motion) {
  const steps = [];
  let leap, landed;
  for (let i = 1; i <= 600; i++) {
    const s = motion.step(FRAME);
    steps.push(s);
    if (leap === undefined && s.phase === 'fly') leap = i * FRAME;
    if (leap !== undefined && landed === undefined && s.phase === 'sit') landed = i * FRAME;
    if (landed !== undefined && s.resting) return { steps, leap, landed, rested: i * FRAME };
  }
  return assert.fail('she never came to rest');
}
const speedOf = (s) => Math.hypot(s.vx, s.vy);

test('a flight takes its time by the distance, after at most 0.25 s of look and crouch', () => {
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.8, 0.6], [-0.8, -0.6]];
  const bounds = [[100, 0.4, 0.6], [400, 0.5, 0.95], [1000, 1.7, 2.4]];
  for (const [distance, least, most] of bounds) {
    for (const [dx, dy] of directions) {
      if (Math.abs(dy * distance) > 600) continue; // taller than the box
      const from = { x: dx < 0 ? 1180 : dx > 0 ? 100 : 640, y: dy < 0 ? 740 : dy > 0 ? 120 : 400 };
      const { leap, landed } = flight(from, { x: from.x + dx * distance, y: from.y + dy * distance });
      const what = `${distance} px toward ${dx}, ${dy}`, took = landed - leap;
      assert.ok(leap <= 0.25 + 1e-9, `${what}: leaps after ${leap}`);
      assert.ok(took >= least - 1e-9 && took <= most + 1e-9, `${what}: takes ${took}`);
    }
  }
});

test('over ways of 20 to 1800 px, also with a new goal at each tenth, her speed has a limit and no jump, and she ends at the seat', () => {
  const box = { x0: 0, y0: 0, x1: 2200, y1: 1200 }, other = { x: 1100, y: 300 };
  const fly = (size, from, to, turnAt) => {
    const motion = createMotion({ seed: 1, box, size });
    motion.goTo(from);
    run(motion, 2);
    motion.goTo(to);
    let goal = to, last = motion.step(0), speed = { x: 0, y: 0 }, leap, landed;
    for (let i = 1; i <= 900; i++) {
      if (i === turnAt) motion.goTo(goal = other);
      const s = motion.step(FRAME), now = { x: (s.x - last.x) / FRAME, y: (s.y - last.y) / FRAME };
      const what = `size ${size}, from ${from.x}, ${from.y} to ${to.x}, ${to.y}, turn at ${turnAt}, frame ${i}`;
      const most = s.phase === 'fly' && last.phase === 'fly' ? 120 : 300; // the leap and the landing push harder than a turn
      assert.ok(Math.hypot(now.x, now.y) <= 1300, `${what}: ${Math.hypot(now.x, now.y)} px/s`);
      assert.ok(Math.hypot(now.x - speed.x, now.y - speed.y) <= most, `${what}: her speed jumps by ${Math.hypot(now.x - speed.x, now.y - speed.y)} px/s`);
      if (s.phase === 'fly') leap ??= i * FRAME;
      if (leap !== undefined && s.phase === 'sit') landed ??= i * FRAME;
      last = s;
      speed = now;
      if (s.resting && landed !== undefined && i > turnAt) break;
    }
    assert.ok(last.resting && Math.abs(last.x - goal.x) < 2 && Math.abs(last.y - (goal.y - POSE.rest.sit * size)) < 2, `ends at ${last.x}, ${last.y}`);
    return landed - leap;
  };
  for (const size of [30, 88]) {
    for (const distance of [20, 200, 820, 1800]) {
      for (const [dx, dy] of [[1, 0], [-0.8, -0.6], [0, 1]]) {
        if (Math.abs(dy * distance) > 1000) continue; // taller than the box
        const from = { x: dx < 0 ? 2000 : dx > 0 ? 150 : 1000, y: dy < 0 ? 1150 : dy > 0 ? 100 : 500 };
        const to = { x: from.x + dx * distance, y: from.y + dy * distance };
        const took = fly(size, from, to, 0);
        for (let tenth = 1; tenth <= 10; tenth++) fly(size, from, to, Math.round((took + 0.3) * tenth / 10 / FRAME));
      }
    }
  }
});

test('the time of a flight grows with its length, also over a long way', () => {
  const box = { x0: 0, y0: 0, x1: 2200, y1: 1200 };
  const seconds = [200, 400, 800, 1200, 1800].map((d) => plan({ x: 100, y: 500 }, { x: 100 + d, y: 500 }, box).seconds);
  seconds.slice(1).forEach((s, i) => assert.ok(s > seconds[i] * 1.15, `${seconds}`));
});

test('a flight straight up slows down into the seat, with no jump at the landing', () => {
  for (const climb of [100, 400, 600]) {
    for (const dx of [0, 100]) {
      const { start, steps } = flight({ x: 600, y: 740 }, { x: 600 + dx, y: 740 - climb });
      const all = [start, ...steps];
      const moved = all.slice(1).map((s, i) => Math.hypot(s.x - all[i].x, s.y - all[i].y));
      const landing = steps.findIndex((s, i) => i && s.phase === 'sit' && steps[i - 1].phase === 'fly');
      const before = Math.max(...moved.slice(landing - 3, landing)), after = Math.max(...moved.slice(landing, landing + 6));
      assert.ok(after <= before, `${climb} px up, ${dx} across: a step of ${after} after steps of ${before}`);
    }
  }
});

test('in trouble and in sleep she looks, crouches and flies more slowly', () => {
  const times = (pose) => {
    const { leap, landed } = flight({ x: 100, y: 500 }, { x: 700, y: 500 }, { pose });
    return { leap, took: landed - leap };
  };
  const rest = times(POSE.rest);
  for (const [name, tempo] of [['trouble', 1.25], ['sleep', 1.3]]) {
    const slow = times(POSE[name]);
    assert.ok(Math.abs(slow.leap - 0.24 * tempo) <= FRAME, `${name}: leaps after ${slow.leap}`);
    assert.ok(slow.leap > rest.leap, `${name}: leaps after ${slow.leap}, at rest after ${rest.leap}`);
    assert.ok(Math.abs(slow.took / rest.took - tempo) < 0.08, `${name}: takes ${slow.took}, at rest ${rest.took}`);
  }
});

test('plan gives the route, its time and the side she faces', () => {
  const from = { x: 200, y: 500 }, to = { x: 600, y: 500 };
  const way = plan(from, to, BOX);
  assert.deepEqual(way.points[0], from);
  assert.deepEqual(way.points.at(-1), to);
  assert.equal(way.side, 1);
  assert.equal(plan(to, from, BOX).side, -1);
  assert.ok(way.points.some((p) => p.y < 460), 'the arc goes up');
  assert.ok(plan(from, { x: 300, y: 500 }, BOX).seconds < way.seconds);
  const corner = plan({ x: 100, y: 60 }, { x: 5000, y: -50 }, BOX, { velocity: { x: 3000, y: -3000 } });
  for (const p of corner.points) assert.ok(p.x >= 0 && p.x <= BOX.x1 && p.y >= 0 && p.y <= BOX.y1, `${p.x}, ${p.y} is outside`);
});

test('200 flights between random points stay in the box, never jump and end at the point', () => {
  let state = 7;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const point = () => ({ x: random() * BOX.x1, y: random() * BOX.y1 });
  const motion = createMotion({ seed: 3, box: BOX });
  motion.goTo(point());
  let before = motion.step(0);
  for (let i = 0; i < 200; i++) {
    const to = point();
    motion.goTo(to);
    const frames = i % 2 ? 20 : 180; // every other one is cut short by the next: in the air or in the crouch
    for (const s of run(motion, frames * FRAME)) {
      assert.ok(s.x >= BOX.x0 && s.x <= BOX.x1 && s.y >= BOX.y0 && s.y <= BOX.y1, `flight ${i}: (${s.x}, ${s.y}) is outside`);
      assert.ok(Math.hypot(s.x - before.x, s.y - before.y) <= 60, `flight ${i}: a jump to (${s.x}, ${s.y})`);
      before = s;
    }
    if (frames !== 180) continue;
    assert.equal(before.phase, 'sit', `flight ${i}`);
    const x = Math.min(BOX.x1 - 40, Math.max(40, to.x));
    assert.ok(Math.abs(before.x - x) < 15, `flight ${i}: sits at ${before.x}, not at ${x}`);
  }
});

test('a new target half way changes her speed without a jump', () => {
  for (const to of [{ x: 150, y: 150 }, { x: 640, y: 700 }, { x: 1200, y: 200 }]) {
    const motion = createMotion({ seed: 1, box: BOX });
    motion.goTo({ x: 100, y: 400 });
    motion.goTo({ x: 900, y: 400 });
    const half = run(motion, 0.65);
    assert.equal(half.at(-1).phase, 'fly');
    /** The most her speed changes in one step: a wing beat alone. */
    const beats = Math.max(...half.slice(-12).map((s, i, a) => (i ? Math.abs(speedOf(s) - speedOf(a[i - 1])) : 0)));
    motion.goTo(to);
    const next = motion.step(FRAME), last = half.at(-1);
    assert.ok(Math.hypot(next.vx - last.vx, next.vy - last.vy) <= Math.max(beats * 2, 200), `${to.x}, ${to.y}`);
    assert.equal(next.phase, 'fly');
    const { steps } = follow(motion);
    assert.ok(Math.abs(steps.at(-1).x - to.x) < 15 && Math.abs(steps.at(-1).y - (to.y - SIT)) < 6);
  }
});

test('after landing she rests within 2 s, on the point, with her wings folded', () => {
  for (const distance of [20, 100, 400, 1000]) {
    const { motion, steps, landed, rested } = flight({ x: 100, y: 500 }, { x: 100 + distance, y: 500 });
    const end = steps.at(-1);
    assert.ok(rested - landed <= 2, `${distance} px: rests ${rested - landed} s after landing`);
    assert.ok(motion.resting);
    assert.equal(end.wings.air, 0);
    assert.ok(Math.abs(end.x - 100 - distance) < 15 && Math.abs(end.y - (500 - SIT)) < 6);
    assert.ok(Math.abs(end.pose.nfa - POSE.rest.fa) < 2, `the near wing is at ${end.pose.nfa}`);
  }
});

test('the same seed gives the same flight, another seed another one', () => {
  const go = (seed) => flight({ x: 100, y: 500 }, { x: 700, y: 200 }, { seed }).steps;
  assert.deepEqual(go(5), go(5));
  assert.notDeepEqual(go(5), go(6));
});

test('she crouches, beats her wings, banks, brakes and lands', () => {
  const { start, steps, leap, landed } = flight({ x: 100, y: 500 }, { x: 700, y: 500 });
  const at = (seconds) => steps[Math.round(seconds / FRAME) - 1];
  const crouch = at(leap - FRAME);
  assert.equal(crouch.phase, 'gather');
  assert.ok(crouch.y > start.y + 1, 'she goes down before the leap');
  const air = steps.filter((s) => s.phase === 'fly');
  assert.ok(Math.max(...air.map((s) => s.wings.air)) > 0.99 && Math.max(...air.map((s) => s.wings.amp)) > 30);
  assert.ok(air.at(-1).wings.beat > 3, 'several beats');
  assert.ok(Math.max(...air.map((s) => s.roll)) > 15, 'she leans into the way');
  const top = Math.max(...air.map(speedOf));
  assert.ok(speedOf(air.at(-1)) < top / 3, 'she brakes');
  assert.ok(at(landed + 0.1).pose.sq < -0.02, 'the landing presses her down');
});

test('a gesture moves her on the seat, and in the air it waits for the landing', () => {
  const motion = createMotion({ seed: 1, box: BOX });
  motion.goTo({ x: 100, y: 500 });
  motion.step(FRAME);
  motion.gesture('nope');
  assert.ok(run(motion, 0.2).at(-1).resting);
  motion.gesture('greet');
  assert.ok(!motion.resting);
  const hop = run(motion, 0.5);
  assert.ok(Math.min(...hop.map((s) => s.y)) < 500 - SIT - 10, 'she hops');
  assert.ok(hop.some((s) => s.wings.air > 0.5 && s.wings.amp > 30), 'her wings beat on the seat');
  run(motion, 3);
  motion.goTo({ x: 700, y: 500 });
  run(motion, 0.5);
  motion.gesture('greet');
  const { steps, landed } = follow(motion);
  assert.ok(Math.min(...steps.slice(Math.round(landed / FRAME)).map((s) => s.y)) < 500 - SIT - 10, 'she hops after the landing');
});

test('setPose moves her parts over one after the other, and a new pose sits at its own height', () => {
  const motion = createMotion({ seed: 1, box: BOX });
  motion.goTo({ x: 100, y: 500 });
  motion.setPose(POSE.listen);
  const early = run(motion, 0.1).at(-1);
  const done = (s, from, to) => (s - from) / (to - from);
  assert.ok(Math.abs(done(early.pose.nfa, POSE.rest.fa, POSE.listen.fa) - done(early.pose.glow, POSE.rest.glow, POSE.listen.glow)) > 0.1);
  const late = run(motion, 2).at(-1);
  assert.ok(Math.abs(late.pose.nfa - POSE.listen.fa) < 1 && Math.abs(late.y - (500 - POSE.listen.sit * 64)) < 1);
  assert.ok(late.resting);
});

test('a seat that moves takes her with it at once, on the seat and on the way', () => {
  const sitting = createMotion({ seed: 1, box: BOX });
  sitting.goTo({ x: 200, y: 500 });
  const before = sitting.step(0);
  assert.equal(sitting.ride({ x: 200, y: 500 }), false);
  assert.equal(sitting.ride({ x: 240, y: 400 }), true);
  const after = sitting.step(0);
  assert.deepEqual([after.x - before.x, after.y - before.y, after.phase], [40, -100, 'sit']);

  const flying = createMotion({ seed: 1, box: BOX });
  flying.goTo({ x: 200, y: 500 });
  flying.goTo({ x: 700, y: 500 });
  run(flying, 0.4);
  flying.ride({ x: 700, y: 300 });
  const end = run(flying, 3).at(-1);
  assert.ok(Math.abs(end.x - 700) < 12 && Math.abs(end.y - (300 - SIT)) < 2, `${end.x}, ${end.y}`);
});

test('the module has no page access, no clock and no unseeded random', () => {
  const code = readFileSync(new URL('./light-flight.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /\b(document|window|navigator|matchMedia|getComputedStyle|setTimeout|setInterval|requestAnimationFrame|performance|Date)\b|Math\.random/);
  for (const line of code.split('\n')) assert.ok(line.length <= 160, line);
});

/** She rests on her seat, does a gesture and rests again: every step of it. */
function idles(name) {
  const motion = createMotion({ seed: 1, box: BOX, size: 30 });
  motion.goTo({ x: 300, y: 300 });
  run(motion, 2);
  const start = motion.step(0);
  motion.gesture(name);
  return { motion, start, steps: run(motion, 4) };
}
const backAt = ({ start, steps }) => {
  const end = steps.at(-1);
  assert.ok(end.resting && Math.hypot(end.x - start.x, end.y - start.y) <= 1, `ends at ${end.x}, ${end.y}`);
};

test('a flutter hops 4 to 10 px with the wings above the edge, and a flutter on the seat does not hop', () => {
  const hop = idles('flutter'), up = Math.max(...hop.steps.map((s) => hop.start.y - s.y));
  assert.ok(up >= 4 && up <= 10, `${up} px`);
  assert.ok(hop.steps.some((s) => s.wings.air > 0.5));
  for (const s of hop.steps) if (s.wings.floor !== undefined) assert.ok(Math.abs(s.y + s.wings.floor * 30 - 300) < 0.01);
  backAt(hop);
  const low = idles('shiver');
  assert.ok(Math.max(...low.steps.map((s) => low.start.y - s.y)) < 2);
  backAt(low);
});

test('a turn leaves her on the other side, without a jump of her yaw', () => {
  const turn = idles('turn'), end = turn.steps.at(-1);
  assert.equal(end.face, -turn.start.face);
  turn.steps.reduce((last, s) => {
    assert.ok(Math.abs(s.face * s.pose.yaw - last.face * last.pose.yaw) < 20);
    return s;
  }, turn.start);
  backAt(turn);
});

test('the loop goes at most 40 px, to both sides of the seat, and ends there; a new seat in it takes her there', () => {
  const loop = idles('loop'), away = loop.steps.map((s) => Math.hypot(s.x - loop.start.x, s.y - loop.start.y));
  const across = loop.steps.map((s) => s.x - loop.start.x);
  assert.ok(Math.max(...away) >= 30 && Math.max(...away) <= 40, `${Math.max(...away)} px`);
  assert.ok(Math.max(...across) > 10 && Math.min(...across) < -10, `from ${Math.min(...across)} to ${Math.max(...across)} px`);
  assert.ok(loop.steps.slice(0, 120).some((s) => loop.start.y - s.y > 25) && away.slice(150).every((d) => d < 3), 'back in 2.5 s');
  backAt(loop);
  const { motion } = idles('rest');
  motion.gesture('loop');
  run(motion, 0.5);
  motion.goTo({ x: 800, y: 300 });
  const end = run(motion, 4).at(-1);
  assert.ok(end.resting && Math.abs(end.x - 800) < 2, `${end.x}`);
});
