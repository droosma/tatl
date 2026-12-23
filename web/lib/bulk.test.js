import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLabels, addToAll, exact, ignoreCase, joinRefusalText, joinSelected, keepShown, removeLabel } from './bulk.js';

test('addLabels appends new values and returns null when nothing changes', () => {
  assert.deepEqual(addLabels(['a'], ['b'], exact), ['a', 'b']);
  assert.equal(addLabels(['a'], ['a'], exact), null);
});

test('attendees match without case and the existing spelling wins', () => {
  assert.deepEqual(addLabels(['Jan'], ['jan', 'Piet'], ignoreCase), ['Jan', 'Piet']);
});

const fake = (recs, failOn = []) => {
  const patches = [];
  return {
    patches,
    get: async (id) => recs[id],
    patch: async (id, body) => { patches.push([id, body]); if (failOn.includes(id)) throw new Error('x'); },
  };
};

test('addToAll keeps going after a failed PATCH', async () => {
  const api = fake({ 1: { tags: [] }, 2: { tags: [] }, 3: { tags: [] } }, [2]);
  const out = await addToAll([1, 2, 3], { added: { tags: ['t'], attendees: [] }, api });
  assert.deepEqual(out, { done: [1, 3], failed: [2] });
  assert.equal(api.patches.length, 3);
});

test('addToAll sends no PATCH when the recording has every label, and only changed fields', async () => {
  const api = fake({ 1: { tags: ['t'], attendees: ['Jan'] }, 2: { tags: ['t'], attendees: [] } });
  const out = await addToAll([1, 2], { added: { tags: ['t'], attendees: ['jan'] }, api });
  assert.deepEqual(out.done, [1, 2]);
  assert.deepEqual(api.patches, [[2, { attendees: ['jan'] }]]);
});

test('addToAll counts a failed read as failed', async () => {
  const api = { get: async () => { throw new Error('404'); }, patch: async () => {} };
  assert.deepEqual(await addToAll([1], { added: { tags: ['t'] }, api }), { done: [], failed: [1] });
});

test('keepShown drops a hidden id', () => {
  assert.deepEqual([...keepShown(new Set(['a', 'b']), [{ id: 'a' }, { id: 'c' }])], ['a']);
});

test('removeLabel drops the value, attendees without case', () => {
  assert.deepEqual(removeLabel(['Peter', 'Ann'], 'peter', ignoreCase), ['Ann']);
  assert.deepEqual(removeLabel(['a', 'A'], 'a', exact), ['A']);
});

const answer = (status, body) => async () => ({ status, json: async () => body });

test('joinSelected posts the ids and maps 201 to the new id', async () => {
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init.method, JSON.parse(init.body)]); return answer(201, { id: 'j' })(); };
  assert.deepEqual(await joinSelected(['a', 'b'], { fetch }), { id: 'j' });
  assert.deepEqual(calls, [['/api/recordings/join', 'POST', { ids: ['a', 'b'] }]]);
});

test('joinSelected maps 400 to the reason, anything else to failed', async () => {
  assert.deepEqual(await joinSelected(['a', 'b'], { fetch: answer(400, { reason: 'nested' }) }), { reason: 'nested' });
  assert.deepEqual(await joinSelected(['a', 'b'], { fetch: answer(404) }), { reason: 'failed' });
  assert.deepEqual(await joinSelected(['a', 'b'], { fetch: async () => { throw new Error('offline'); } }), { reason: 'failed' });
});

test('joinRefusalText covers each reason', () => {
  assert.equal(joinRefusalText('not-converted', ['Weekly']), 'Weekly is still uploading or converting.');
  assert.equal(joinRefusalText('not-converted', []), 'A recording has no converted audio.');
  assert.equal(joinRefusalText('nested', []), "A joined recording or its part can't be joined again.");
  assert.equal(joinRefusalText('too-long', []), 'Together they are over the limit of 5 hours or 500 MB.');
  assert.equal(joinRefusalText('failed', []), 'Join failed.');
});
