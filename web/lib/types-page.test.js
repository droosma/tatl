import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { viewModel, save, remove } from './types-page.js';

const reply = (status, json) => async () => ({ status, ok: status < 300, json: async () => json });

test('viewModel takes the first non-empty line as the preview', () => {
  assert.deepEqual(viewModel([{ id: 'a', name: 'Meeting', instructions: '\n  \n Summary of the call\nmore' }]),
    [{ id: 'a', name: 'Meeting', preview: 'Summary of the call', canDelete: true }]);
});

test('save maps 400 field errors to { name, instructions }', async () => {
  const api = reply(400, { errors: { name: ['name is required.'], instructions: ['too short.'] } });
  assert.deepEqual(await save({ name: '', instructions: '' }, { api }), { name: 'name is required.', instructions: 'too short.', statusLine: undefined });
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

test('the form limits match OutputTypeValidator (name 60, instructions 20000)', () => {
  const ui = readFileSync(new URL('./types-ui.js', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../../src/Tatl.Core/OutputTypes.cs', import.meta.url), 'utf8');
  const limit = (re, src) => Number(src.match(re)[1].replace(/_/g, ''));
  assert.equal(limit(/id: 'f-name'[^}]*maxLength: (\d+)/, ui), limit(/MaxName = ([\d_]+)/, core));
  assert.equal(limit(/id: 'f-instr'[^}]*maxLength: (\d+)/, ui), limit(/MaxInstructions = ([\d_]+)/, core));
});

test('save sends the status line and maps its 400 error', async () => {
  let sent;
  await save({ name: 'a', instructions: 'b', statusLine: 'Drafting the memo' }, { api: async (m, p, b) => { sent = b; return { ok: true, status: 200 }; } });
  assert.equal(sent.statusLine, 'Drafting the memo');
  const api = reply(400, { errors: { statusLine: ['at most 80 characters.'] } });
  assert.equal((await save({ name: 'a', instructions: 'b', statusLine: 'x' }, { api })).statusLine, 'at most 80 characters.');
});
