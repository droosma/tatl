import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answersPayload, contextLabel } from './questions.js';

test('answersPayload turns blank answers into null', () => {
  assert.deepEqual(answersPayload(['a', '  ', '']), { answers: ['a', null, null] });
});

test('contextLabel pads the line number to four digits', () => {
  assert.equal(contextLabel(2), 'L0002');
});
