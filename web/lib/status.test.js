import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewModel, reasonView, loadError, correctionRows } from './status.js';

const CODES = ['speech-not-configured', 'speech-auth', 'speech-unavailable', 'speech-truncated', 'speech-empty',
  'ffmpeg-missing', 'ffmpeg-failed', 'original-missing', 'internal'];

test('Queued polls and shows no buttons', () => {
  assert.deepEqual(viewModel({ state: 'Queued' }), { label: 'Queued', reason: null, showRetry: false, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showRawDownload: false, showCorrectedDownload: false, showQuestions: false, showSummary: false, poll: true });
});

test('Failed shows retry with the reason view and does not poll', () => {
  const vm = viewModel({ state: 'Failed', failureReason: 'speech-auth' });
  assert.deepEqual(vm, { label: 'Failed', reason: reasonView('speech-auth'), showRetry: true, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showRawDownload: false, showCorrectedDownload: false, showQuestions: false, showSummary: false, poll: false });
});

test('Done with both artifacts shows both downloads and does not poll', () => {
  assert.deepEqual(viewModel({ state: 'Done', artifacts: { raw: true, corrected: true } }), { label: 'Done', reason: null, showRetry: false, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showRawDownload: true, showCorrectedDownload: true, showQuestions: false, showSummary: false, poll: false });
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

test('BlockedAuth stops polling, shows Retry and links to Settings', () => {
  const vm = viewModel({ state: 'BlockedAuth', failureReason: 'claude-not-configured' });
  assert.deepEqual(vm.reason, reasonView('claude-not-configured'));
  assert.equal(vm.reason.action.href, '/settings.html');
  assert.equal(vm.showRetry, true);
  assert.equal(vm.poll, false);
  assert.equal(vm.label, 'Waiting for a Claude token');
  assert.equal(viewModel({ state: 'BlockedQuota', failureReason: 'claude-quota' }).label, 'Waiting for the Claude usage limit');
  assert.equal(viewModel({ state: 'Correcting' }).label, 'Correcting');
});

test('Failed with a raw artifact shows the raw download', () => {
  assert.equal(viewModel({ state: 'Failed', artifacts: { raw: true, corrected: false } }).showRawDownload, true);
  assert.equal(viewModel({ state: 'Done', artifacts: { raw: false, corrected: false } }).showRawDownload, false);
});

test('correctionRows lists changes and names skipped lines', () => {
  const { rows, gapsText } = correctionRows({ changes: [{ line: 2, before: 'a', after: 'b' }], skipped: [3, 4] });
  assert.deepEqual(rows, [{ line: 2, before: 'a', after: 'b' }]);
  assert.match(gapsText, /^Corrected with gaps: lines 3, 4 were not corrected\.$/);
  assert.equal(correctionRows({ changes: [], skipped: [] }).gapsText, null);
});

test('AwaitingAnswers stops polling and shows the questions', () => {
  const vm = viewModel({ state: 'AwaitingAnswers' });
  assert.equal(vm.poll, false);
  assert.equal(vm.showQuestions, true);
  assert.equal(vm.label, 'Waiting for your answers');
});

test('Summarizing and Finalizing poll', () => {
  assert.equal(viewModel({ state: 'Summarizing' }).poll, true);
  assert.equal(viewModel({ state: 'Finalizing' }).poll, true);
});

test('Done with a summary shows it and no retry; without one it offers Summarize', () => {
  const withSummary = viewModel({ state: 'Done', artifacts: { summary: true } });
  assert.equal(withSummary.showSummary, true);
  assert.equal(withSummary.showRetry, false);
  const without = viewModel({ state: 'Done', artifacts: { summary: false } });
  assert.equal(without.showSummary, false);
  assert.equal(without.showRetry, true);
  assert.equal(without.retryLabel, 'Summarize');
});
