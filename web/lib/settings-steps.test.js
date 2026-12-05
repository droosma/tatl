import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepRows, stepPayload, stepErrors } from './settings-steps.js';

test('stepPayload trims the model', () => {
  assert.deepEqual(stepPayload({ enabled: false, model: '  sonnet ' }), { enabled: false, model: 'sonnet' });
});

test('stepRows keeps the API order and the five fields', () => {
  const api = [
    { step: 'correct', label: 'A', enabled: true, model: 'haiku', canSwitchOff: true, extra: 1 },
    { step: 'output', label: 'C', enabled: true, model: 'opus', canSwitchOff: false },
    { step: 'speakers', label: 'B', enabled: false, model: 'sonnet', canSwitchOff: true },
  ];
  const rows = stepRows(api);
  assert.deepEqual(rows.map((r) => r.step), ['correct', 'output', 'speakers']);
  assert.deepEqual(rows[0], { step: 'correct', label: 'A', enabled: true, model: 'haiku', canSwitchOff: true });
});

test('stepErrors splits "field: text" messages', () => {
  assert.deepEqual(stepErrors(['model: use a lowercase model name.', 'enabled: no.']), { model: 'use a lowercase model name.', enabled: 'no.' });
});
