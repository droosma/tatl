import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewModel } from './status.js';

test('Queued polls and shows no buttons', () => {
  assert.deepEqual(viewModel({ state: 'Queued' }), { label: 'Queued', showRetry: false, showDownload: false, poll: true });
});

test('Failed shows retry with the reason and does not poll', () => {
  assert.deepEqual(viewModel({ state: 'Failed', failureReason: 'boom' }), { label: 'Failed: boom', showRetry: true, showDownload: false, poll: false });
});

test('Done shows download and does not poll', () => {
  assert.deepEqual(viewModel({ state: 'Done' }), { label: 'Done', showRetry: false, showDownload: true, poll: false });
});
