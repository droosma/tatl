import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTag, normalizeAttendee, matchChips, matchParts } from './chips.js';

test('normalizeTag trims and lowercases', () => assert.equal(normalizeTag(' Weekly '), 'weekly'));
test('normalizeAttendee trims, keeps case and collapses spaces', () => assert.equal(normalizeAttendee(' Ann  de Vries '), 'Ann de Vries'));

test('matchChips gives prefix matches by count, without chosen values, at most 6', () => {
  const s = [{ value: 'Ann', count: 1 }, { value: 'Anna', count: 5 }, { value: 'Bob', count: 9 }, { value: 'Anton', count: 3 }, ...['a1', 'a2', 'a3', 'a4', 'a5'].map((v) => ({ value: 'An' + v, count: 0 }))];
  assert.deepEqual(matchChips('an', s, ['ann']), ['Anna', 'Anton', 'Ana1', 'Ana2', 'Ana3', 'Ana4']);
  assert.deepEqual(matchChips('', s, []), []);
});

test('matchChips matches the start of any word, case-insensitive, ordered by count then name', () => {
  const s = [{ value: 'Duncan Roosma', count: 1 }, { value: 'Rob', count: 1 }, { value: 'Roos', count: 4 }];
  assert.deepEqual(matchChips('ROO', s, []), ['Roos', 'Duncan Roosma']);
  assert.deepEqual(matchChips('dun', s, []), ['Duncan Roosma']);
  assert.deepEqual(matchChips('osm', s, []), []);
  assert.deepEqual(matchChips('roo', s, ['roos']), ['Duncan Roosma']);
});

test('matchParts splits at the first word-start hit', () => {
  assert.deepEqual(matchParts('Duncan Roosma', 'roo'), [{ text: 'Duncan ', hit: false }, { text: 'Roo', hit: true }, { text: 'sma', hit: false }]);
  assert.deepEqual(matchParts('Ann', 'an'), [{ text: 'An', hit: true }, { text: 'n', hit: false }]);
});

test('splitComma: parts before the last comma are chips, the rest stays', async () => {
  const { splitComma } = await import('./chips.js');
  assert.deepEqual(splitComma('Ines, Bram,'), { chips: ['Ines', ' Bram'], rest: '' });
  assert.deepEqual(splitComma('a, b, c'), { chips: ['a', ' b'], rest: ' c' });
  assert.deepEqual(splitComma('Mara'), { chips: [], rest: 'Mara' });
});
