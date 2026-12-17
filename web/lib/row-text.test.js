import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateLine, tagBadges, startCard } from './row-text.js';

test('needs lines', () => {
  assert.equal(stateLine({ state: 'AwaitingSpeakers' }).text, 'Tell me who is who');
  assert.equal(stateLine({ state: 'AwaitingAnswers', questionCount: 3 }).text, 'I have 3 questions');
  assert.equal(stateLine({ state: 'AwaitingAnswers' }).text, 'I have questions');
  assert.equal(stateLine({ state: 'AwaitingType' }).text, 'Choose a type');
  assert.equal(stateLine({ state: 'AwaitingType' }).tone, 'attn');
});
test('working, failed and done', () => {
  assert.equal(stateLine({ state: 'Transcribing' }).text, 'Listening to every word');
  assert.equal(stateLine({ state: 'Mystery' }).tone, 'muted');
  assert.equal(stateLine({ state: 'Done' }), null);
});
test('tags: two, then a count', () => {
  assert.deepEqual(tagBadges([]), []);
  assert.deepEqual(tagBadges(['a', 'b']), ['a', 'b']);
  assert.deepEqual(tagBadges(['a', 'b', 'c', 'd', 'e']), ['a', 'b', '+3']);
});
test('start card', () => {
  assert.equal(startCard(0), null);
  assert.equal(startCard(2).text, '2 recordings need you');
  assert.equal(startCard(1).text, '1 recording needs you');
});
