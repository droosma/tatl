import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelState, excerptState, namesPayload, startChoice, NOT_ATTENDEE } from './speakers.js';

test('namesPayload maps "Not an attendee" to null', () => {
  assert.deepEqual(namesPayload({ 'Guest-1': 'Ann', 'Guest-2': NOT_ATTENDEE }), { names: { 'Guest-1': 'Ann', 'Guest-2': null } });
});

test('labelState and excerptState bound the buttons', () => {
  const labels = [{ label: 'Guest-1' }, { label: 'Guest-2' }, { label: 'Guest-3' }];
  assert.deepEqual(labelState(labels, 1), { title: 'Guest-2 · 2 of 3', canPrev: true, canNext: true });
  assert.deepEqual(labelState(labels, 0), { title: 'Guest-1 · 1 of 3', canPrev: false, canNext: true });
  assert.equal(labelState(labels, 2).canNext, false);
  assert.deepEqual(excerptState([1, 2, 3, 4, 5], 0), { label: 'Excerpt 1 of 5', canPrev: false, canNext: true });
  assert.equal(excerptState([1], 0).canNext, false);
});

test('startChoice prefers the saved name, then the proposal', () => {
  const at = ['Ann', 'Bob'];
  assert.equal(startChoice({ saved: 'Bob', proposal: { attendee: 'Ann' } }, at), 'Bob');
  assert.equal(startChoice({ saved: null, proposal: { attendee: 'Ann' } }, at), 'Ann');
  assert.equal(startChoice({ saved: null, proposal: { attendee: 'Zed' } }, at), NOT_ATTENDEE);
  assert.equal(startChoice({ saved: null, proposal: null }, at), NOT_ATTENDEE);
});
