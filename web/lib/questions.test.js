import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answersPayload, contextLabel, splitSpeaker, questionRefs, windowAround, moveWindow, slideState } from './questions.js';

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

test('questionRefs reads each line label once', () => {
  assert.deepEqual(questionRefs('Who said L0212 and L0214, then L0212?'), [212, 214]);
});

test('windowAround takes 3 lines around the reference, clamped', () => {
  assert.deepEqual(windowAround([1], 10), { from: 1, to: 3 });
  assert.deepEqual(windowAround([5], 10), { from: 4, to: 6 });
  assert.deepEqual(windowAround([10], 10), { from: 8, to: 10 });
  assert.deepEqual(windowAround([4, 7], 10), { from: 3, to: 8 });
});

test('moveWindow keeps its size and clamps at 1 and total', () => {
  assert.deepEqual(moveWindow({ from: 4, to: 6 }, 3, 10), { from: 7, to: 9 });
  assert.deepEqual(moveWindow({ from: 4, to: 6 }, -3, 10), { from: 1, to: 3 });
  assert.deepEqual(moveWindow({ from: 7, to: 9 }, 3, 10), { from: 8, to: 10 });
});

test('slideState labels the slide and flags the ends', () => {
  assert.deepEqual(slideState(0, 5), { label: 'Question 1 of 5', canBack: false, isLast: false });
  assert.deepEqual(slideState(1, 5), { label: 'Question 2 of 5', canBack: true, isLast: false });
  assert.deepEqual(slideState(4, 5), { label: 'Question 5 of 5', canBack: true, isLast: true });
});
