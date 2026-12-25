import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marker, rowLine, tagBadges, stripText } from './row-text.js';

const STATES = {
  Uploading: ['listen', 'bars', 'Uploading', 'Carrying it over'],
  Uploaded: ['listen', 'bars', 'In line', 'In line'],
  Queued: ['listen', 'bars', 'In line', 'In line'],
  Converting: ['listen', 'bars', 'Listening', 'Unwrapping the audio'],
  Transcribing: ['listen', 'bars', 'Listening', 'Listening to every word'],
  Correcting: ['think', 'pen', 'Correcting', 'Fixing the names'],
  AwaitingSpeakers: ['ask', 'people', 'Needs you', 'Tell me who is who'],
  AwaitingAnswers: ['ask', 'question', 'Needs you', 'I have questions'],
  AwaitingType: ['ask', 'page', 'Needs you', 'Choose a type'],
  AwaitingDetails: ['ask', 'edit', 'Needs you', 'Save the details'],
  Writing: ['think', 'pen', 'Writing', 'Writing it up'],
  Finalizing: ['think', 'pen', 'Writing', 'Writing it up'],
  Done: ['done', 'check', 'Done', 'Done'],
  Failed: ['trouble', 'mark', 'Failed', 'That did not go well'],
  BlockedAuth: ['sleep', 'key', 'Needs a token', 'Needs a Claude token'],
  BlockedQuota: ['sleep', 'moon', 'Paused', 'Paused, I try again soon'],
};

test('marker and rowLine for each state', () => {
  for (const [state, [mood, shape, word, text]] of Object.entries(STATES)) {
    assert.deepEqual(marker({ state }), { mood, shape, word }, state);
    const { state: seen, heard } = rowLine({ state });
    assert.equal(seen || heard, text, state);
  }
});
test('a count of questions, the reason of a failure and an unknown state', () => {
  assert.equal(rowLine({ state: 'AwaitingAnswers', questionCount: 3 }).state, 'I have 3 questions');
  assert.equal(rowLine({ state: 'Failed', failureReason: 'speech-auth' }).state, 'Speech key rejected');
  assert.deepEqual(marker({ state: 'Mystery' }), { mood: 'listen', shape: 'bars', word: 'Working' });
});
test('the people show only for a finished recording; a processed recording says so', () => {
  // A finished recording has no visible state: the word is for a screen reader only.
  assert.deepEqual(rowLine({ state: 'Done', attendees: ['Mara', 'Bram'], tags: ['a'] }), { state: '', heard: 'Done', people: 'Mara, Bram', tags: ['a'] });
  assert.equal(rowLine({ state: 'Writing', attendees: ['Mara'] }).people, '');
  assert.equal(rowLine({ state: 'Done', processedAt: '2026-12-01' }).state, 'Processed');
  assert.deepEqual(marker({ state: 'Done', processedAt: '2026-12-01' }), { mood: 'done', shape: 'check', word: 'Processed' });
});
test('tags: two, then a count', () => {
  assert.deepEqual(tagBadges([]), []);
  assert.deepEqual(tagBadges(['a', 'b']), ['a', 'b']);
  assert.deepEqual(tagBadges(['a', 'b', 'c', 'd', 'e']), ['a', 'b', '+3']);
});
test('start card', () => {
  assert.equal(stripText(0), null);
  assert.equal(stripText(2), '2 need you');
  assert.equal(stripText(1), '1 needs you');
});
