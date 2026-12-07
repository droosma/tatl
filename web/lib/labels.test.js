import test from 'node:test';
import assert from 'node:assert/strict';
import { renameMode } from './labels.js';

const list = [{ value: 'piet', count: 2 }, { value: 'Anna', count: 5 }];
test('a new value renames', () => assert.equal(renameMode(list, 'piet', 'Piet', 'attendee'), 'rename'));
test('an attendee that differs only in case from another merges', () => assert.equal(renameMode(list, 'piet', 'anna', 'attendee'), 'merge'));
test('a tag merges only on an exact match', () => {
  assert.equal(renameMode(list, 'piet', 'anna', 'tag'), 'rename');
  assert.equal(renameMode(list, 'piet', 'Anna', 'tag'), 'merge');
});
test('the same value is same', () => assert.equal(renameMode(list, 'piet', ' piet ', 'attendee'), 'same'));
test('empty is invalid', () => assert.equal(renameMode(list, 'piet', '  ', 'tag'), 'invalid'));
