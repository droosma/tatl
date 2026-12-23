import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports with root paths ("/lib/..."); map them to the web folder for the test.
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (spec, context, next) => next(spec.startsWith('/lib/') ? new URL('.' + spec, ${JSON.stringify(new URL('../../', import.meta.url).href)}).href : spec, context);`));
const { wordItems, replaceHeard } = await import('./word-list.js');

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

test('items come in transcript order, and a possible error without a line comes last, without a number', () => {
  const { unsure } = wordItems('one\ntwo', { doubts: [{ heard: 'x', likely: '', lines: [] }, doubt('two', '', 2, 'two'), doubt('one', '', 1, 'one')] });
  assert.deepEqual(unsure.map((i) => [i.n, i.line, i.state]), [[1, 1, 'open'], [2, 2, 'open'], [null, null, 'open']]);
});

test('a correction says when its line also has a possible error', () => {
  const { corrected } = wordItems('a\nb', { changes: [change(1, 'x', 'a'), change(2, 'y', 'b')], doubts: [doubt('b', '', 2, 'b')] });
  assert.deepEqual(corrected.map((i) => i.checks ?? false), [false, true]);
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

test('the likely words replace every whole-word match of the heard words, in the same case first', () => {
  assert.equal(replaceHeard('Mira asked Mira, not Miranda or mira.', 'Mira', 'Mara'), 'Mara asked Mara, not Miranda or mira.');
  assert.equal(replaceHeard('tattle and TATTLE', 'Tattle', 'Tatl'), 'Tatl and Tatl');
});

const both = (after, raw = 'Ann: the exsport of Tattle waits') => {
  const claude = raw.replace('exsport', 'export');
  return wordItems(after, {
    changes: [change(1, raw, after, 'edited', claude)],
    doubts: [doubt('Tattle', 'Tatl', 1, raw, { after, edit: 'edited', state: 'changed' })],
  }).corrected[0];
};

test('an answer to a possible error leaves the correction of the same line open', () => {
  const item = both('Ann: the export of Tatl waits');
  assert.deepEqual([item.state, item.pre, item.old, item.now, item.post], ['open', 'the ', 'exsport', 'export', ' of Tatl waits']);
  assert.equal(item.restore, 'the exsport of Tatl waits');
});

test('on a line with both, the correction is changed or put back only when its own words changed', () => {
  assert.equal(both('Ann: the upload of Tattle waits').state, 'changed');
  assert.equal(both('Ann: the exsport of Tatl waits').state, 'putback');
});

test('on a line with both, words typed for the correction change it, also when the words of Claude still stand', () => {
  const before = 'Ann: the exsport waits for Tattle', claude = 'Ann: the export waits for Tattle';
  const item = (after, state) => wordItems(after, {
    changes: [change(1, before, after, 'edited', claude)],
    doubts: [doubt('Tattle', 'Tatl', 1, claude, { after, edit: 'edited', state })],
  }).corrected[0];
  assert.equal(item('Ann: the export waits now for Tattle', 'open').state, 'changed');
  assert.equal(item('Ann: the export waits now for Tattle', 'kept').state, 'changed');
  assert.equal(item('Ann: the export waits for Tatl', 'changed').state, 'open');
});

test('a correction that only removed words shows them at their place, also next to an answered possible error', () => {
  const item = (before, claude, after) => wordItems(after, {
    changes: [change(1, before, after, 'edited', claude)],
    doubts: [doubt('Tattle', 'Tatl', 1, claude, { after, edit: 'edited', state: 'changed' })],
  }).corrected[0];
  const parts = (i) => [i.state, i.pre, i.old, i.now, i.post];
  assert.deepEqual(parts(item('we meet um the Tattle team', 'we meet the Tattle team', 'we meet the Tatl team')), ['open', 'we meet ', 'um', '', 'the Tatl team']);
  assert.deepEqual(parts(item('we meet the Tattle team um', 'we meet the Tattle team', 'we meet the Tatl team')), ['open', 'we meet the Tatl team', 'um', '', '']);
});

const mira = (after, extra = {}) => wordItems(after, {
  changes: extra.changes ?? [],
  doubts: [doubt('Mira', 'Mira Jansen', 1, extra.before ?? 'Ann: Mira sent the exsport', { after, edit: 'edited', state: 'changed' })],
});

test('a suggestion that contains the heard words shows the old and the new words', () => {
  const [item] = mira('Ann: Mira Jansen sent the exsport').unsure;
  assert.deepEqual([item.state, item.pre, item.old, item.now, item.post], ['changed', '', 'Mira', 'Mira Jansen', ' sent the exsport']);
});

test('the green box beside an unanswered correction leaves the correction open', () => {
  const after = 'Ann: Mira Jansen sent the export';
  const { unsure, corrected: [item] } = mira(after, {
    before: 'Ann: Mira sent the export',
    changes: [{ ...change(1, 'Ann: Mira sent the exsport', after, 'edited', 'Ann: Mira sent the export'), changed: false }],
  });
  assert.deepEqual([unsure[0].old, unsure[0].now], ['Mira', 'Mira Jansen']);
  assert.deepEqual([item.state, item.old, item.now, item.restore], ['open', 'exsport', 'export', 'Mira Jansen sent the exsport']);
});

test('a correction typed by hand beside a changed possible error: both are changed', () => {
  const after = 'Ann: Mira Jansen sent the export today';
  const { unsure, corrected } = mira(after, { changes: [{ ...change(1, 'Ann: Mira sent the exsport', after, 'edited', 'Ann: Mira sent the export'), changed: true }] });
  assert.deepEqual([unsure[0].state, corrected[0].state], ['changed', 'changed']);
});

test('without typed words for it, a correction is put back when its old words stand, and keeps the line when they cannot be told apart', () => {
  const item = (after) => mira(after, { changes: [{ ...change(1, 'Ann: Mira sent the exsport', after, 'edited', 'Ann: Mira sent the export'), changed: false }] }).corrected[0];
  assert.equal(item('Ann: Mira Jansen sent the exsport').state, 'putback');
  assert.deepEqual([item('Ann: something else').state, item('Ann: something else').restore], ['open', null]);
});

test('a correction that differs only in spaces has no marks', () => {
  for (const changed of [false, null]) {
    const after = 'Ann: Mira Jansen sent it';
    const [item] = mira(after, { before: 'Ann: Mira sent it', changes: [{ ...change(1, 'Ann: Mira  sent it', after, 'edited', 'Ann: Mira sent it'), changed }] }).corrected;
    assert.deepEqual([item.state, item.old, item.now, item.pre], ['open', '', '', 'Mira Jansen sent it']);
  }
});
