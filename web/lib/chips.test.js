import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTag, normalizeAttendee, matchChips } from './chips.js';

test('normalizeTag trims and lowercases', () => assert.equal(normalizeTag(' Weekly '), 'weekly'));
test('normalizeAttendee trims, keeps case and collapses spaces', () => assert.equal(normalizeAttendee(' Ann  de Vries '), 'Ann de Vries'));

test('matchChips gives prefix matches by count, without chosen values, at most 6', () => {
  const s = [{ value: 'Ann', count: 1 }, { value: 'Anna', count: 5 }, { value: 'Bob', count: 9 }, { value: 'Anton', count: 3 }, ...['a1', 'a2', 'a3', 'a4', 'a5'].map((v) => ({ value: 'An' + v, count: 0 }))];
  assert.deepEqual(matchChips('an', s, ['ann']), ['Anna', 'Anton', 'Ana1', 'Ana2', 'Ana3', 'Ana4']);
  assert.deepEqual(matchChips('', s, []), []);
});
