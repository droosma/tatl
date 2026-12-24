import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepOut, starList } from './backdrop.js';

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

test('no star comes within 24 px of text, and a page that scrolls has none above or below it', () => {
  const rects = [[100, 300, 600, 330], [200, 500, 900, 560]];
  const near = (s, [l, t, r, b]) => Math.max(l - s.x, 0, s.x - r) < 24 && Math.max(t - s.y, 0, s.y - b) < 24;
  const short = starList(1440, 900, keepOut(rects, 900, false));
  assert.ok(!short.some((s) => rects.some((r) => near(s, r))));
  assert.ok(short.some((s) => s.x > 100 && s.x < 900 && s.y > 700), 'a short page keeps its stars under the text');
  const long = starList(1440, 900, keepOut(rects, 900, true));
  assert.ok(!long.some((s) => s.x > 76 && s.x < 924));
  assert.ok(long.some((s) => s.x > 924), 'and keeps the stars beside the column');
  assert.deepEqual(keepOut([], 900, true), []);
});
