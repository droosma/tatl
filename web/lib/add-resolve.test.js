import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, peopleOf, togglePerson } from './add-resolve.js';

const shared = { attendees: ['Mara', 'Bram'], tags: ['weekly'], typeId: 't1' };

test('shared only fills every field that has a value', () => {
  assert.deepEqual(resolve(shared, {}), { attendees: ['Mara', 'Bram'], tags: ['weekly'], typeId: 't1' });
});

test('own only gives its own fields', () => {
  const own = { title: ' Kick-off ', attendees: { on: ['Tess'], off: [] }, locales: 'nl-NL' };
  assert.deepEqual(resolve({}, own), { title: 'Kick-off', attendees: ['Tess'], locales: 'nl-NL' });
});

test('own wins over shared for tags and type', () => {
  assert.deepEqual(resolve(shared, { tags: ['plan'], typeId: 't2' }), { attendees: ['Mara', 'Bram'], tags: ['plan'], typeId: 't2' });
});

test('a shared person switched off for one file stays off when shared changes', () => {
  const own = { attendees: togglePerson(shared, {}, 'Bram') };
  assert.deepEqual(peopleOf(shared, own), ['Mara']);
  assert.deepEqual(peopleOf({ ...shared, attendees: ['Mara', 'Bram', 'Olaf'] }, own), ['Mara', 'Olaf']);
  assert.deepEqual(togglePerson(shared, own, 'bram'), { on: [], off: [] });
});

test('a person added for one file stays when shared drops the name', () => {
  const own = { attendees: togglePerson(shared, {}, 'Tess') };
  assert.deepEqual(peopleOf({ attendees: [] }, own), ['Tess']);
  assert.deepEqual(togglePerson(shared, own, 'Tess'), { on: [], off: [] });
});

test('an empty choice sends nothing', () => {
  assert.deepEqual(resolve({ attendees: [], tags: [], typeId: '' }, { title: '  ', tags: undefined }), {});
  assert.deepEqual(resolve(), {});
  assert.deepEqual(resolve(shared, { attendees: { on: [], off: ['Mara', 'Bram'] } }), { tags: ['weekly'], typeId: 't1' });
});
