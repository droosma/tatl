import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports with root paths ("/lib/..."); map them to the web folder for the test.
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (spec, context, next) => next(spec.startsWith('/lib/') ? new URL('.' + spec, ${JSON.stringify(new URL('../../', import.meta.url).href)}).href : spec, context);`));
const { wordItems } = await import('./word-list.js');

const doubt = (heard, likely, line, raw, extra = {}) => ({ heard, likely, lines: [{ line, before: raw, after: raw, edit: null, state: 'open', ...extra }] });
const change = (line, before, after, edit = null, claudeAfter = after) => ({ line, before, after, claudeAfter, edit });

test('a possible error in the middle of a line splits the sentence around the heard words', () => {
  const { unsure } = wordItems('Ann: hello\nBob: the Tattle app', { doubts: [doubt('tattle', 'Tatl', 2, 'Bob: the Tattle app')] });
  assert.deepEqual(unsure, [{ n: 1, line: 2, who: 'Bob', text: 'the Tattle app', label: 'Bob: ', doubt: 'tattle', pre: 'the ', heard: 'Tattle', likely: 'Tatl', old: '', now: '', post: ' app', state: 'open' }]);
});

test('a heard text is found as whole words only, and one that is not found marks nothing', () => {
  const { unsure } = wordItems('Ann: a golden rule', { doubts: [doubt('old', 'new', 1, 'Ann: a golden rule')] });
  assert.deepEqual([unsure[0].pre, unsure[0].heard, unsure[0].post], ['a golden rule', '', '']);
});

test('two possible errors on one line give two items with their own words', () => {
  const raw = 'Ann: Tattle and Mira';
  const { unsure } = wordItems(raw, { doubts: [doubt('Tattle', 'Tatl', 1, raw), doubt('Mira', 'Mara', 1, raw)] });
  assert.deepEqual(unsure.map((i) => [i.n, i.pre, i.heard, i.post]), [[1, '', 'Tattle', ' and Mira'], [2, 'Tattle and ', 'Mira', '']]);
});

test('no likely words, also when the draft says Unclear', () => {
  const { unsure } = wordItems('a b', { doubts: [doubt('a', '', 1, 'a b'), doubt('b', 'Unclear', 1, 'a b')] });
  assert.deepEqual(unsure.map((i) => i.likely), ['', '']);
});

test('items come in transcript order, and a possible error without a line comes last as open', () => {
  const { unsure } = wordItems('one\ntwo', { doubts: [{ heard: 'x', likely: '', lines: [] }, doubt('two', '', 2, 'two'), doubt('one', '', 1, 'one')] });
  assert.deepEqual(unsure.map((i) => [i.n, i.line, i.state]), [[1, 1, 'open'], [2, 2, 'open'], [3, null, 'open']]);
});

test('a changed possible error shows the old and the new words, a kept one still marks them', () => {
  const { unsure } = wordItems('Ann: the Tatl app\nAnn: the Mira app', { doubts: [
    doubt('Tattle', 'Tatl', 1, 'Ann: the Tattle app', { after: 'Ann: the Tatl app', edit: 'edited', state: 'changed' }),
    doubt('Mira', 'Mara', 2, 'Ann: the Mira app', { state: 'kept' }),
  ] });
  assert.deepEqual([unsure[0].old, unsure[0].now, unsure[0].state], ['Tattle', 'Tatl', 'changed']);
  assert.deepEqual([unsure[1].heard, unsure[1].state], ['Mira', 'kept']);
});

test('a correction gives the old and new words, also for a whole line', () => {
  const { corrected } = wordItems('Ann: the export still waits\nBob: entirely different words now', { changes: [
    change(2, 'Bob: nothing like it', 'Bob: entirely different words now'),
    change(1, 'Ann: the exsport still waits', 'Ann: the export still waits'),
  ] });
  assert.deepEqual(corrected.map((i) => [i.n, i.who, i.pre, i.old, i.now, i.post, i.state]), [
    [1, 'Ann', 'the ', 'exsport', 'export', ' still waits', 'open'],
    [2, 'Bob', '', 'nothing like it', 'entirely different words now', '', 'open'],
  ]);
});

test('an edited line and a reverted line are handled', () => {
  const { corrected } = wordItems('Ann: a mine plan\nAnn: the old word', { changes: [
    change(1, 'Ann: a old plan', 'Ann: a mine plan', 'edited', 'Ann: a new plan'),
    change(2, 'Ann: the old word', 'Ann: the old word', 'reverted', 'Ann: the new word'),
  ] });
  assert.deepEqual(corrected.map((i) => [i.old, i.now, i.state]), [['old', 'mine', 'changed'], ['new', 'old', 'putback']]);
});

test('no file gives two empty lists', () => {
  assert.deepEqual(wordItems('a', null), { unsure: [], corrected: [] });
});
