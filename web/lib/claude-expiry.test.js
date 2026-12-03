import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expiresSoon } from './claude-expiry.js';

const now = new Date('2026-01-01T00:00:00Z');
const inDays = (n) => new Date(now.getTime() + n * 24 * 60 * 60 * 1000).toISOString();

test('29 days left warns, 31 days left does not', () => {
  assert.equal(expiresSoon(inDays(29), now), true);
  assert.equal(expiresSoon(inDays(31), now), false);
});

test('an expired token warns', () => {
  assert.equal(expiresSoon(inDays(-1), now), true);
});
