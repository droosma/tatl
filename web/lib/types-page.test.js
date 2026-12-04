import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewModel, save, remove } from './types-page.js';

const reply = (status, json) => async () => ({ status, ok: status < 300, json: async () => json });

test('viewModel takes the first non-empty line as the preview', () => {
  assert.deepEqual(viewModel([{ id: 'a', name: 'Meeting', instructions: '\n  \n Summary of the call\nmore' }]),
    [{ id: 'a', name: 'Meeting', preview: 'Summary of the call', canDelete: true }]);
});

test('save maps 400 field errors to { name, instructions }', async () => {
  const api = reply(400, { errors: { name: ['name is required.'], instructions: ['too short.'] } });
  assert.deepEqual(await save({ name: '', instructions: '' }, { api }), { name: 'name is required.', instructions: 'too short.' });
});

test('save posts a new type and puts an existing one', async () => {
  const calls = [];
  const api = async (m, p) => { calls.push(`${m} ${p}`); return { ok: true, status: 200 }; };
  await save({ name: 'a', instructions: 'b' }, { api });
  await save({ id: 'x', name: 'a', instructions: 'b' }, { api });
  assert.deepEqual(calls, ['POST /api/types', 'PUT /api/types/x']);
});

test('remove maps 409 to { inUse: n }', async () => {
  assert.deepEqual(await remove('x', { api: reply(409, { error: 'in-use', recordings: 3 }) }), { inUse: 3 });
  assert.deepEqual(await remove('x', { api: reply(204) }), { ok: true });
});
