import { test } from 'node:test';
import assert from 'node:assert/strict';
import { springStep, bank, stretch, zoneOf } from './flight.js';

const run = (dt, secs, from = { x: 0, y: 0, vx: 0, vy: 0 }, zeta = 0.62) => {
  let s = from, max = -Infinity;
  for (let i = 0; i < secs / dt; i++) { s = springStep(s, { x: 10, y: 0 }, dt, 180, zeta); max = Math.max(max, s.x); }
  return { s, max };
};

test('springStep converges to the target and overshoots a little with zeta 0.62', () => {
  const { s, max } = run(1 / 60, 3);
  assert.ok(Math.abs(s.x - 10) < 0.01 && Math.abs(s.vx) < 0.01);
  assert.ok(max > 10 && max < 11.5, `peak ${max}`);
});

test('springStep is stable for dt up to 0.033', () => {
  const { s, max } = run(0.033, 5);
  assert.ok(Math.abs(s.x - 10) < 0.05);
  assert.ok(max < 12);
});

test('springStep does not mutate its input', () => {
  const a = { x: 0, y: 0, vx: 0, vy: 0 };
  springStep(a, { x: 5, y: 5 }, 0.016);
  assert.deepEqual(a, { x: 0, y: 0, vx: 0, vy: 0 });
});

test('bank is clamped to 32 degrees and follows the sign of vx', () => {
  assert.ok(Math.abs(bank(100) - 7) < 1e-9);
  assert.ok(Math.abs(bank(-100) + 7) < 1e-9);
  assert.equal(bank(5000), 32);
  assert.equal(bank(-5000), -32);
});

test('stretch starts at 1 and stops at 1.22', () => {
  assert.equal(stretch(0), 1);
  assert.equal(stretch(1e6), 1.22);
});

test('zoneOf keeps her inside the card, from its top to the bottom of the rest place', () => {
  const z = zoneOf({ left: 20, top: 30, bottom: 94 }, { left: 10, top: 20, bottom: 200 });
  assert.deepEqual(z, { x0: -8, x1: 2, y0: -8, y1: 104 });
});
