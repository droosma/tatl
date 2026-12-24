import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answersPayload, contextLabel, splitSpeaker, changesText, snippets, widen, slideState } from './questions.js';

test('answersPayload turns blank answers into null', () => {
  assert.deepEqual(answersPayload(['a', '  ', '']), { answers: ['a', null, null] });
});

test('contextLabel pads the line number to four digits', () => {
  assert.equal(contextLabel(2), 'L0002');
});

test('splitSpeaker splits at the first ": " only', () => {
  assert.deepEqual(splitSpeaker('Sanne: we can'), { speaker: 'Sanne', text: 'we can' });
  assert.deepEqual(splitSpeaker('no speaker here'), { speaker: null, text: 'no speaker here' });
  assert.deepEqual(splitSpeaker('Ruben: note: it is 5: ok'), { speaker: 'Ruben', text: 'note: it is 5: ok' });
});

test('changesText says in one sentence what an answer changes, for each kind', () => {
  assert.equal(changesText('material', 'decision'), 'This changes a decision.');
  assert.equal(changesText('material', 'action'), 'This changes a to-do.');
  assert.equal(changesText('material', 'owner'), 'This changes who does it.');
  assert.equal(changesText('material', 'deadline'), 'This changes a date.');
  assert.equal(changesText('material', 'dependency'), 'This changes a dependency.');
  assert.equal(changesText('material', 'risk'), 'This changes a risk.');
  assert.equal(changesText('material', null), 'This changes the outcome.');
  assert.equal(changesText('term', null), 'I want to spell it right.');
  assert.equal(changesText('identity', null), 'I want to know who this is.');
});

test('snippets: one per cited line, merged on overlap, clamped', () => {
  assert.deepEqual(snippets([42, 108], 200), [{ from: 41, to: 43, refs: [42] }, { from: 107, to: 109, refs: [108] }]);
  assert.deepEqual(snippets([42, 43], 200), [{ from: 41, to: 44, refs: [42, 43] }]);
  assert.deepEqual(snippets([1], 200), [{ from: 1, to: 2, refs: [1] }]);
  assert.deepEqual(snippets([200], 200), [{ from: 199, to: 200, refs: [200] }]);
  assert.deepEqual(snippets([500], 200), []);
});

test('widen adds 3 lines on both sides and clamps', () => {
  assert.deepEqual(widen({ from: 41, to: 43, refs: [42] }, 200), { from: 38, to: 46, refs: [42] });
  assert.deepEqual(widen({ from: 2, to: 4, refs: [3] }, 5), { from: 1, to: 5, refs: [3] });
});

test('slideState labels the slide and flags the ends', () => {
  assert.deepEqual(slideState(0, 5), { label: 'Question 1 of 5', canBack: false, isLast: false });
  assert.deepEqual(slideState(1, 5), { label: 'Question 2 of 5', canBack: true, isLast: false });
  assert.deepEqual(slideState(4, 5), { label: 'Question 5 of 5', canBack: true, isLast: true });
});
