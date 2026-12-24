import { test } from 'node:test';
import assert from 'node:assert/strict';
import { starList } from './backdrop.js';

test('the same size and seed give the same stars', () => {
  assert.deepEqual(starList(390, 844), starList(390, 844));
  assert.notDeepEqual(starList(390, 844, [], 1), starList(390, 844, [], 2));
});

test('no star lies in an excluded box', () => {
  const boxes = [[0, 0, 1440, 100], [200, 300, 900, 600]];
  const inside = (s) => boxes.some(([l, t, r, b]) => s.x >= l && s.x <= r && s.y >= t && s.y <= b);
  const all = starList(1440, 900);
  assert.ok(all.some(inside));
  assert.deepEqual(starList(1440, 900, boxes), all.filter((s) => !inside(s)));
});
