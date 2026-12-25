import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saved } from './light-boot.js';

test('a saved button reads Saved for a moment, then its label again, also after two saves', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const button = { dataset: {}, textContent: 'Save' };
  saved(button);
  saved(button);
  assert.equal(button.textContent, '✓ Saved');
  t.mock.timers.tick(2500);
  assert.equal(button.textContent, 'Save');
  assert.equal(button.dataset.label, undefined);
});
