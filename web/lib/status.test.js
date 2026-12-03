import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewModel, reasonView, loadError } from './status.js';

const CODES = ['speech-not-configured', 'speech-auth', 'speech-unavailable', 'speech-truncated', 'speech-empty',
  'ffmpeg-missing', 'ffmpeg-failed', 'original-missing', 'internal'];

test('Queued polls and shows no buttons', () => {
  assert.deepEqual(viewModel({ state: 'Queued' }), { label: 'Queued', reason: null, showRetry: false, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showDownload: false, poll: true });
});

test('Failed shows retry with the reason view and does not poll', () => {
  const vm = viewModel({ state: 'Failed', failureReason: 'speech-auth' });
  assert.deepEqual(vm, { label: 'Failed', reason: reasonView('speech-auth'), showRetry: true, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showDownload: false, poll: false });
});

test('Done shows download and does not poll', () => {
  assert.deepEqual(viewModel({ state: 'Done' }), { label: 'Done', reason: null, showRetry: false, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showDownload: true, poll: false });
});

test('reasonView covers every code with text', () => {
  for (const code of CODES) assert.ok(reasonView(code).text.length > 10, code);
});

test('speech-auth and speech-not-configured link to Settings', () => {
  assert.match(reasonView('speech-auth').text, /Speech key was rejected/);
  assert.equal(reasonView('speech-auth').action.href, '/settings.html');
  assert.equal(reasonView('speech-not-configured').action.href, '/settings.html');
});

test('an unknown or missing code gives generic text and no raw code', () => {
  assert.match(reasonView('boom /data/x').text, /unknown reason/);
  assert.doesNotMatch(reasonView('boom /data/x').text, /boom/);
  assert.match(reasonView(null).text, /unknown reason/);
});

test('loadError tells 401, 404 and other apart', () => {
  assert.match(loadError(401), /not signed in/);
  assert.match(loadError(404), /not found/);
  assert.match(loadError(500), /HTTP 500/);
});

test('speech-truncated shows the coverage, Accept anyway and Transcribe again with a confirm', () => {
  const vm = viewModel({ state: 'Failed', failureReason: 'speech-truncated', failureDetail: 0.72 });
  assert.match(vm.reason.text, /^Speech covers 72% of the recording/);
  assert.equal(vm.showAccept, true);
  assert.equal(vm.showRetry, true);
  assert.equal(vm.retryLabel, 'Transcribe again');
  assert.match(vm.retryConfirm, /calls Azure again/);
  assert.equal(reasonView('speech-truncated').text.startsWith('Speech covers'), false, 'the shared reason text is not changed');
});

test('Done with an outdated transcript offers a new run', () => {
  assert.equal(viewModel({ state: 'Done', transcriptOutdated: true }).showRetry, true);
  assert.equal(viewModel({ state: 'Done', transcriptOutdated: false }).showRetry, false);
});

test('BlockedAuth shows the reason with the Settings action and keeps polling', () => {
  const vm = viewModel({ state: 'BlockedAuth', failureReason: 'claude-not-configured' });
  assert.deepEqual(vm.reason, reasonView('claude-not-configured'));
  assert.equal(vm.showRetry, false);
  assert.equal(vm.poll, true);
});
