import { test } from 'node:test';
import assert from 'node:assert/strict';
import { excerptState, namesPayload, suggestChoices, nextVoice, NOT_ATTENDEE, voiceLines } from './speakers.js';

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
test('suggestChoices', () => {
  assert.deepEqual(suggestChoices([L('G1', 'A'), L('G2', 'A')], AB, { G1: 'A' }), { G1: 'A', G2: 'B' });
  assert.deepEqual(suggestChoices([L('G1'), L('G2')], AB, { G1: 'B' }), { G1: 'B', G2: 'A' });
  assert.deepEqual(suggestChoices([L('G1'), L('G2'), L('G3')], AB, { G1: 'A' }), { G1: 'A', G2: 'B', G3: NOT_ATTENDEE });
  assert.deepEqual(suggestChoices([L('G1'), L('G2', 'B'), L('G3')], AB, {}), { G1: 'A', G2: 'B', G3: NOT_ATTENDEE });
  assert.deepEqual(suggestChoices([L('G1', null, 'A'), L('G2')], AB, {}), { G1: 'A', G2: 'B' });
  assert.deepEqual(suggestChoices([L('G1'), L('G2')], AB, { G1: NOT_ATTENDEE }), { G1: NOT_ATTENDEE, G2: 'A' });
  assert.deepEqual(suggestChoices([L('G1', 'A'), L('G2', 'B'), L('G3', 'A')], AB, { G1: 'A', G2: 'B' }), { G1: 'A', G2: 'B', G3: 'A' });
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
