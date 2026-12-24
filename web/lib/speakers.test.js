import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excerptState, namesPayload, guesses, nextVoice, NOT_ATTENDEE, voiceLines } from './speakers.js';

test('namesPayload maps "Not an attendee" to null', () => {
  assert.deepEqual(namesPayload({ 'Guest-1': 'Ann', 'Guest-2': NOT_ATTENDEE }), { names: { 'Guest-1': 'Ann', 'Guest-2': null } });
});

test('excerptState bounds the buttons', () => {
  assert.deepEqual(excerptState([1, 2, 3, 4, 5], 0), { label: 'Excerpt 1 of 5', count: '1 / 5', canPrev: false, canNext: true });
  assert.deepEqual(excerptState([1, 2, 3, 4, 5], 1), { label: 'Excerpt 2 of 5', count: '2 / 5', canPrev: true, canNext: true });
  assert.equal(excerptState([1, 2, 3, 4, 5], 4).canNext, false);
  assert.equal(excerptState([1], 0).canNext, false);
});

const L = (label, attendee = null, saved = null) => ({ label, saved, proposal: attendee ? { attendee } : null });
const AB = ['A', 'B'];
test('guesses: only what Claude proposed, for voices without a choice, each name once', () => {
  assert.deepEqual(guesses([L('G1', 'A'), L('G2', 'B')], AB, {}), { G1: 'A', G2: 'B' });
  assert.deepEqual(guesses([L('G1', 'A'), L('G2', 'A')], AB, {}), { G1: 'A' }, 'a name is guessed once');
  assert.deepEqual(guesses([L('G1', 'A'), L('G2', 'A')], AB, { G1: 'A' }), {}, 'a chosen name is not guessed');
  assert.deepEqual(guesses([L('G1'), L('G2', 'C')], AB, {}), {}, 'no proposal, or a name that is not an attendee');
  assert.deepEqual(guesses([L('G1', 'A'), L('G2', 'B')], AB, { G1: NOT_ATTENDEE }), { G2: 'B' });
});

test('nextVoice: the next voice without your choice; none after the last', () => {
  const labels = [{ label: 'G1' }, { label: 'G2', saved: 'Bob' }, { label: 'G3' }];
  assert.equal(nextVoice(labels, {}, 0), 2, 'skips a saved name');
  assert.equal(nextVoice(labels, { G3: 'Ann' }, 0), -1);
  assert.equal(nextVoice(labels, {}, 2), -1);
});


const text = [
  'Mara: Hello all.',
  'Bram: I can have the export ready by Thursday, if the test data arrives tomorrow.',
  'Guest-1: I do not know this one, but it is a long line of words.',
  'Mara: Let us not promise the second region yet, we ship one that works.',
  'Mara: A third long line that is never the first one for this speaker at all.',
].join('\n');

test('voiceLines: the first line of a named speaker with at least 8 words', () => {
  assert.deepEqual(voiceLines(text, ['Mara', 'Bram', 'Tess']), { Bram: 2, Mara: 4 });
});

test('voiceLines: a speaker without a long line has none', () => {
  assert.deepEqual(voiceLines('Mara: Short.\r\nMara: Also short.', ['Mara']), {});
});
