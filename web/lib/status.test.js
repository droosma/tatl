import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REASONS, fileLinks, stateView, viewModel, reasonView, reasonSentence, loadError, loadState, correctionRows, doubtRows, correctionSummary, splitLine, joinLine, formatWhen, formatSpan, recentWhen, contextTranscript, reaction, htmlOutputView } from './status.js';

const CODES = ['speech-not-configured', 'speech-auth', 'speech-unavailable', 'speech-truncated', 'speech-empty',
  'ffmpeg-missing', 'ffmpeg-failed', 'original-missing', 'audio-too-long', 'claude-not-configured', 'claude-auth', 'claude-quota',
  'claude-missing', 'claude-unavailable', 'claude-failed', 'internal'];

test('Queued polls and shows no buttons', () => {
  assert.deepEqual(viewModel({ state: 'Queued' }), { ...stateView('Queued'), busy: true, reason: null, notice: null, showRetry: false, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showRawDownload: false, showCorrectedDownload: false, showQuestions: false, showOutput: false, poll: true });
});

test('Failed shows retry with the reason view and does not poll', () => {
  const vm = viewModel({ state: 'Failed', failureReason: 'speech-auth' });
  assert.deepEqual(vm, { ...stateView('Failed'), busy: false, reason: reasonView('speech-auth'), notice: { mood: 'trouble', primary: 'settings', safe: true }, showRetry: true, retryLabel: 'Try again', retryConfirm: null, showAccept: false, showRawDownload: false, showCorrectedDownload: false, showQuestions: false, showOutput: false, poll: false });
});

test('Done with both artifacts shows both downloads and does not poll', () => {
  assert.deepEqual(viewModel({ state: 'Done', artifacts: { raw: true, corrected: true } }), { ...stateView('Done'), busy: false, reason: null, notice: null, showRetry: false, retryLabel: 'Retry', retryConfirm: null, showAccept: false, showRawDownload: true, showCorrectedDownload: true, showQuestions: false, showOutput: false, poll: false });
});

test('every reason code has a title, a text and a short text', () => {
  assert.deepEqual(Object.keys(REASONS).sort(), [...CODES].sort());
  for (const code of CODES) {
    const { title, text, short } = reasonView(code);
    assert.ok(title.length > 3 && text.length > 10, code);
    assert.ok(short.length <= 24, code);
    assert.equal(reasonSentence(code), reasonView(code).sentence ?? `${title}. ${text}`, code);
  }
});

test('where nothing resumes by itself, the sentence promises nothing', () => {
  assert.equal(reasonSentence('claude-quota'), 'The Claude usage limit is reached. Try again later.');
  assert.equal(reasonSentence('claude-not-configured'), 'There is no Claude token. Save one in Settings, then try again.');
});

test('speech-auth and speech-not-configured link to Settings', () => {
  assert.match(reasonView('speech-auth').title, /Speech key was rejected/);
  assert.equal(reasonView('speech-auth').action.href, '/settings.html');
  assert.equal(reasonView('speech-not-configured').action.href, '/settings.html');
});

test('an unknown or missing code gives generic words and no raw code', () => {
  for (const code of ['boom /data/x', null, 'toString']) {
    assert.deepEqual(reasonView(code), { title: 'The work stopped', text: 'Try again.', short: 'That did not go well' }, String(code));
  }
});

test('the filled button is the one that helps, and a paused recording has none', () => {
  const of = (state, failureReason) => viewModel({ state, failureReason }).notice;
  for (const code of CODES.filter((c) => c !== 'speech-truncated')) {
    const { action, lost } = reasonView(code);
    const add = lost || code === 'audio-too-long'; // the same audio fails again
    assert.deepEqual(of('Failed', code), { mood: 'trouble', primary: action ? 'settings' : add ? 'add' : 'retry', safe: !lost }, code);
  }
  assert.equal(of('Failed', 'speech-truncated').primary, 'accept');
  assert.equal(of('Failed', 'boom').primary, 'retry');
  assert.deepEqual(of('BlockedQuota', 'claude-quota'), { mood: 'sleep', primary: null, safe: false });
  assert.deepEqual(of('BlockedAuth', 'claude-not-configured'), { mood: 'sleep', primary: 'settings', safe: false });
  assert.equal(of('Done', null), null);
  assert.equal(viewModel({ state: 'BlockedQuota' }).retryLabel, 'Try now');
  assert.equal(viewModel({ state: 'BlockedAuth' }).retryLabel, 'Try again');
  assert.equal(viewModel({ state: 'Failed', failureReason: 'original-missing' }).showRetry, false);
});

test('a failed load gives one sentence and one button for its state, without an HTTP number', () => {
  assert.deepEqual([401, 404, 500, undefined].map(loadState), ['signedOut', 'gone', 'failed', 'offline']);
  for (const state of ['signedOut', 'gone', 'failed', 'offline']) {
    const { text, action } = loadError(state);
    assert.equal(text.split('.').length, 2, text);
    assert.doesNotMatch(text, /\d/);
    assert.ok(action);
  }
});

test('speech-truncated shows the coverage, Accept anyway and Transcribe again with a confirm', () => {
  const vm = viewModel({ state: 'Failed', failureReason: 'speech-truncated', failureDetail: 0.72 });
  assert.match(vm.reason.text, /^Speech covers 72% of the recording\. Accept it as it is/);
  assert.equal(vm.showAccept, true);
  assert.equal(vm.showRetry, true);
  assert.equal(vm.retryLabel, 'Transcribe again (this calls Azure again)');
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
  assert.deepEqual(rows, [{ line: 2, before: 'a', after: 'b', claudeAfter: 'b', edit: null, mark: null }]);
  assert.match(gapsText, /^Corrected with gaps: lines 3, 4 were not corrected\.$/);
  assert.equal(correctionRows({ changes: [], skipped: [] }).gapsText, null);
});

test('correctionRows reads PascalCase files written before the camelCase fix', () => {
  const { rows, gapsText } = correctionRows({ Changes: [{ Line: 2, Before: 'a', After: 'b' }], Skipped: [3] });
  assert.deepEqual(rows, [{ line: 2, before: 'a', after: 'b', claudeAfter: 'b', edit: null, mark: null }]);
  assert.match(gapsText, /lines 3 were not corrected/);
});

test('AwaitingAnswers stops polling and shows the questions', () => {
  const vm = viewModel({ state: 'AwaitingAnswers' });
  assert.equal(vm.poll, false);
  assert.equal(vm.showQuestions, true);
  assert.equal(vm.label, 'Waiting for your answers');
});

test('Writing and Finalizing poll', () => {
  assert.equal(viewModel({ state: 'Writing' }).poll, true);
  assert.equal(viewModel({ state: 'Finalizing' }).poll, true);
});

test('Done with an output shows it and no retry; without one it offers Write output', () => {
  const withOutput = viewModel({ state: 'Done', artifacts: { output: true } });
  assert.equal(withOutput.showOutput, true);
  assert.equal(withOutput.showRetry, false);
  const without = viewModel({ state: 'Done', artifacts: { output: false } });
  assert.equal(without.showOutput, false);
  assert.equal(without.showRetry, true);
  assert.equal(without.retryLabel, 'Write output');
});

const TABLE = {
  Uploading: ['Uploading', 'Uploading', 'Carrying it over.', 'listening', 'work', 1],
  Uploaded: ['Queued', 'Queued', 'In line. I start in a moment.', 'listening', 'work', 1],
  Queued: ['Queued', 'Queued', 'In line. I start in a moment.', 'listening', 'work', 1],
  Converting: ['Converting', 'Converting', 'Unwrapping the audio.', 'listening', 'work', 1],
  Transcribing: ['Transcribing', 'Transcribing', 'Shh. I am listening to every word.', 'transcribing', 'work', 2],
  Correcting: ['Correcting', 'Correcting', 'Fixing the names the machine got wrong.', 'correcting', 'work', 3],
  AwaitingSpeakers: ['Waiting for speaker names', 'Needs you', 'Who is who? Tell me the names.', 'waiting', 'you', 3],
  Writing: ['Writing', 'Tattling', 'Turning the transcript into your output.', 'tattling', 'work', 4],
  AwaitingAnswers: ['Waiting for your answers', 'Needs you', 'Psst. I could not work these out alone.', 'waiting', 'attn', 4],
  AwaitingType: ['Waiting for a type', 'Needs you', 'Hey, listen!', 'waiting', 'you', 4],
  AwaitingDetails: ['Waiting for details', 'Needs you', 'I am waiting for you to save the details.', 'waiting', 'attn', 1],
  Finalizing: ['Writing it up', 'Writing up', 'Thanks. Writing the final tattle.', 'tattling', 'work', 4],
  Done: ['Done', 'Done', 'All told. Your files are below.', 'done', 'ok', 5],
  Failed: ['Failed', 'Failed', 'That did not go well.', 'failed', 'bad', null],
  BlockedAuth: ['Waiting for a Claude token', 'Needs a token', 'I lost my voice. Give me a Claude token.', 'blocked', 'attn', null],
  BlockedQuota: ['Waiting for the Claude usage limit', 'Paused', 'Out of breath. I try again in about an hour.', 'blocked', 'attn', null],
};

test('stateView returns the table row for each state', () => {
  for (const [state, [label, chip, tattle, glyph, tone, step]] of Object.entries(TABLE)) {
    const { stage, name, ...row } = stateView(state); // stage and name: see the test of the five steps
    assert.deepEqual(row, { label, chip, tattle, glyph, tone, step }, state);
  }
});

test('stateView falls back to the raw value for an unknown state', () => {
  assert.deepEqual(stateView('Nonsense'), { label: 'Nonsense', chip: 'Nonsense', tattle: '', glyph: 'listening', tone: 'work', step: null, stage: null, name: null });
});

test('glyph and tone values come from the known sets', () => {
  const glyphs = ['listening', 'transcribing', 'correcting', 'tattling', 'waiting', 'done', 'blocked', 'failed'];
  const tones = ['work', 'attn', 'you', 'ok', 'bad'];
  for (const state of [...Object.keys(TABLE), 'Nonsense']) {
    assert.ok(glyphs.includes(stateView(state).glyph), state);
    assert.ok(tones.includes(stateView(state).tone), state);
  }
});

test('viewModel carries busy and step', () => {
  assert.equal(viewModel({ state: 'Transcribing' }).busy, true);
  assert.equal(viewModel({ state: 'Transcribing' }).step, 2);
  assert.equal(viewModel({ state: 'Done' }).busy, false);
  assert.equal(viewModel({ state: 'Done' }).step, 5);
});

test('formatWhen drops the time on request', () => {
  assert.match(formatWhen('2026-12-01T10:05:00Z'), /\d{2}:\d{2}/);
  assert.doesNotMatch(formatWhen('2026-12-01T10:05:00Z', { time: false }), /\d{2}:\d{2}/);
  assert.equal(formatWhen(undefined), '');
  assert.equal(formatSpan(new Date(NaN), new Date(NaN)), '');
});

// The locale of the browser is the default locale of the run, so each locale stands in for it.
for (const locale of ['en-US', 'en-GB', 'nl-NL']) {
  test(`one formatter for every date, ${locale}`, (t) => {
    const Format = Intl.DateTimeFormat;
    t.mock.method(Intl, 'DateTimeFormat', function (_, options) { return new Format(locale, options); });
    const now = new Date(2026, 11, 24, 0, 30);
    const at = (y, m, d, h = 14, min = 10) => new Date(y, m - 1, d, h, min);
    const time = (d) => new Format(locale, { hour: '2-digit', minute: '2-digit' }).format(d);
    const day = (d, more = {}) => new Format(locale, { weekday: 'short', day: 'numeric', month: 'short', ...more }).format(d);
    assert.equal(formatWhen(at(2026, 12, 24, 0, 0), { now }), `Today, ${time(at(2026, 12, 24, 0, 0))}`);
    assert.equal(formatWhen(at(2026, 12, 23, 23, 59), { now }), `Yesterday, ${time(at(2026, 12, 23, 23, 59))}`); // midnight of the local time zone
    assert.equal(formatWhen(at(2026, 12, 23), { now, time: false }), 'Yesterday');
    assert.equal(formatWhen(at(2026, 12, 22), { now, time: false }), day(at(2026, 12, 22)));
    assert.equal(formatWhen(at(2025, 12, 22), { now, time: false }), day(at(2025, 12, 22), { year: 'numeric' }));
    const dayFirst = locale !== 'en-US';
    const span = formatSpan(at(2026, 11, 30), at(2026, 12, 4), { now });
    assert.match(span, dayFirst ? /^30 nov.? to 4 dec.?$/i : /^Nov 30 to Dec 4$/);
    assert.match(formatSpan(at(2026, 12, 21), at(2026, 12, 22), { now }), dayFirst ? /^21 to 22 dec.?$/i : /^Dec 21 to 22$/);
    assert.match(formatSpan(at(2025, 12, 21), at(2025, 12, 22), { now }), /2025/);
    assert.equal(recentWhen(at(2026, 12, 23), { now }), `yesterday, ${time(at(2026, 12, 23))}`);
  });
}

test('AwaitingType has the fairy line and the you tone', () => {
  assert.equal(stateView('AwaitingType').tattle, 'Hey, listen!');
  assert.equal(stateView('AwaitingType').tone, 'you');
});

test('Done with an outdated output offers Write output again', () => {
  const vm = viewModel({ state: 'Done', outputOutdated: true, artifacts: { output: true } });
  assert.equal(vm.showRetry, true);
  assert.equal(vm.retryLabel, 'Write output again');
});

test('fileLinks numbers the visible files, oldest first, and lists the most refined first', () => {
  const all = fileLinks({ namedTranscript: true, artifacts: { raw: true, corrected: true, output: true } });
  assert.deepEqual(all.map((l) => [l.n, l.text]), [[4, 'Markdown'], [3, 'Transcript with names'], [2, 'Transcript, corrected'], [1, 'Transcript, as I heard it']]);
  assert.deepEqual(fileLinks({ artifacts: { raw: true, corrected: true } }).map((l) => [l.n, l.href]), [[2, 'transcript.corrected.txt'], [1, 'transcript.raw.txt']]);
  assert.deepEqual(fileLinks({ artifacts: { raw: true } }).map((l) => l.n), [1]);
});

test('correctionRows maps edit values to marks and keeps claudeAfter', () => {
  const { rows } = correctionRows({ changes: [
    { line: 1, before: 'a', after: 'x', claudeAfter: 'b', edit: 'edited' },
    { line: 2, before: 'a', after: 'a', claudeAfter: 'b', edit: 'reverted' },
    { line: 3, before: 'a', after: 'b', claudeAfter: 'b', edit: null },
  ], skipped: [] });
  assert.deepEqual(rows.map((r) => [r.mark, r.claudeAfter]), [['Edited', 'b'], ['Reverted', 'b'], [null, 'b']]);
});

test('splitLine and joinLine keep the speaker label out of the edit input', () => {
  assert.deepEqual(splitLine('Guest-1: it is 5: ok'), { label: 'Guest-1: ', text: 'it is 5: ok' });
  assert.deepEqual(splitLine('no label'), { label: '', text: 'no label' });
  assert.equal(joinLine('Guest-1: old', 'new text'), 'Guest-1: new text');
  assert.equal(joinLine('plain', 'new'), 'new');
});

test('contextTranscript picks the newest transcript the view has', () => {
  const a = { raw: true, corrected: true };
  assert.deepEqual(contextTranscript({ namedTranscript: true, artifacts: a }), ['transcript.named.txt', 'transcript.corrected.txt', 'transcript.raw.txt']);
  assert.deepEqual(contextTranscript({ artifacts: a }), ['transcript.corrected.txt', 'transcript.raw.txt']);
  assert.deepEqual(contextTranscript({ artifacts: { raw: true } }), ['transcript.raw.txt']);
});

test('doubtRows maps open, fixed and no-line doubts', () => {
  const rows = doubtRows([
    { heard: 'a', likely: 'b', lines: [{ line: 3, before: 'x a', after: 'x a', edit: null }, { line: 5, before: 'y a', after: 'y b', edit: 'edited' }] },
    { heard: 'c', likely: '', lines: [] },
  ]);
  assert.deepEqual(rows, [
    { line: 3, heard: 'a', likely: 'b', before: 'x a', after: 'x a', state: 'open', canEdit: true },
    { line: 5, heard: 'a', likely: 'b', before: 'y a', after: 'y b', state: 'fixed', canEdit: true },
    { line: null, heard: 'c', likely: '', before: '', after: '', state: 'open', canEdit: false },
  ]);
  assert.deepEqual(doubtRows(undefined), []);
});

test('correctionSummary counts both kinds', () => {
  assert.equal(correctionSummary(12, 4), '12 corrections, 4 possible errors');
  assert.equal(correctionSummary(1, 1), '1 correction, 1 possible error');
  assert.equal(correctionSummary(2, 0), '2 corrections');
});

test('reaction names what the fairy does about a change', () => {
  assert.equal(reaction('Finalizing', 'Done'), 'done');
  assert.equal(reaction('Writing', 'AwaitingAnswers'), 'needs');
  assert.equal(reaction('Transcribing', 'AwaitingSpeakers'), 'needs');
  assert.equal(reaction('Transcribing', 'Failed'), 'failed');
  assert.equal(reaction('Failed', 'Queued'), 'retry');
  assert.equal(reaction('BlockedAuth', 'Queued'), 'retry');
  assert.equal(reaction('Transcribing', 'BlockedAuth'), null);
  assert.equal(reaction(undefined, 'Done'), null);
  assert.equal(reaction('Done', 'Done'), null);
  assert.equal(reaction('Queued', 'Converting'), null);
});

test('htmlOutputView maps each status to an action and label; no output gives null', () => {
  const rec = (outputHtml, extra = {}) => ({ artifacts: { output: true }, outputHtml, ...extra });
  assert.deepEqual(htmlOutputView(rec('none')), { action: 'make', label: 'Make the web page. It takes a moment.', reason: null });
  assert.deepEqual(htmlOutputView(rec('outdated')), { action: 'remake', label: 'Make the web page again. It takes a moment.', reason: null });
  assert.deepEqual(htmlOutputView(rec('pending')), { action: 'wait', label: 'Making the web page…', reason: null });
  assert.deepEqual(htmlOutputView(rec('ready')), { action: 'download', label: 'Web page', reason: null });
  const failed = htmlOutputView(rec('failed', { outputHtmlReason: 'claude-auth' }));
  assert.equal(failed.action, 'make');
  assert.equal(failed.reason, reasonSentence('claude-auth'));
  assert.equal(htmlOutputView({ artifacts: { output: false }, outputHtml: 'none' }).action, null);
  assert.equal(htmlOutputView({}).action, null);
});

const ALL_STATES = ['Uploading', 'Uploaded', 'Queued', 'Converting', 'Transcribing', 'Correcting', 'AwaitingSpeakers', 'Writing', 'AwaitingAnswers', 'AwaitingType', 'AwaitingDetails', 'Finalizing', 'Done', 'Failed', 'BlockedAuth', 'BlockedQuota'];

test('every state gives a stage, a step name and a tone', async () => {
  const { STEP_NAMES } = await import('./status.js');
  assert.deepEqual(STEP_NAMES, ['Listen', 'Write it down', 'Correct', 'Who is who', 'Write it up']);
  for (const state of ALL_STATES) {
    const v = stateView(state);
    assert.ok(['work', 'you', 'attn', 'ok', 'bad'].includes(v.tone), state);
    const bad = ['Failed', 'BlockedAuth', 'BlockedQuota'].includes(state);
    if (bad) assert.deepEqual([v.stage, v.name], [null, null], state);
    else assert.equal(v.name, STEP_NAMES[v.stage - 1], state);
  }
  assert.equal(stateView('Transcribing').name, 'Write it down');
  assert.equal(stateView('AwaitingSpeakers').name, 'Who is who');
  assert.equal(stateView('Writing').name, 'Write it up');
});

test('recentWhen says today and yesterday, and else the date of the pages', () => {
  const now = new Date(2026, 11, 24, 12);
  assert.match(recentWhen(new Date(2026, 11, 24, 9), { now }), /^today, \d/);
  assert.match(recentWhen(new Date(2026, 11, 23, 23), { now }), /^yesterday, \d/);
  assert.equal(recentWhen(new Date(2026, 11, 22, 9), { now }), formatWhen(new Date(2026, 11, 22, 9), { now }));
});

test('stageOf: a stage only while work runs, with its step, mood, line and percentage', async () => {
  const { stageOf } = await import('./status.js');
  const at = (state, extra) => stageOf({ state, ...extra });
  const work = {
    Uploading: [1, 'Listen', 'listen'], Uploaded: [1, 'Listen', 'listen'], Queued: [1, 'Listen', 'listen'], Converting: [1, 'Listen', 'listen'],
    Transcribing: [2, 'Write it down', 'listen'], Correcting: [3, 'Correct', 'think'], Writing: [5, 'Write it up', 'think'], Finalizing: [5, 'Write it up', 'think'],
  };
  for (const state of ALL_STATES) {
    const stage = at(state);
    if (!work[state]) { assert.equal(stage, null, state); continue; }
    assert.deepEqual([stage.step, stage.name, stage.mood, stage.of, stage.percent], [...work[state], 5, null], state);
    assert.ok(stage.line, state);
  }
  assert.equal(at('Writing', { writingLine: 'Drafting the memo' }).line, 'Drafting the memo');
  assert.equal(at('Transcribing', { writingLine: 'Drafting the memo' }).line, 'Shh. I am listening to every word.');
  assert.equal(at('Uploading', { uploadPercent: 41.6 }).percent, 42);
  assert.equal(at('Uploading', { uploadPercent: 120 }).percent, 100);
  assert.equal(at('Queued', { uploadPercent: 42 }).percent, null);
  assert.equal(at('Nonsense'), null);
  assert.equal(stageOf(undefined), null);
});

test('lastFinishedStep names the step of the last artifact, and nothing without one', async () => {
  const { lastFinishedStep } = await import('./status.js');
  const cases = [
    ['nothing finished', { artifacts: { raw: false, corrected: false, output: false } }, null],
    ['only the transcript', { artifacts: { raw: true, corrected: false, output: false } }, 'Write it down'],
    ['corrected', { artifacts: { raw: true, corrected: true, output: false } }, 'Correct'],
    ['names done', { artifacts: { raw: true, corrected: true, output: false }, namedTranscript: true }, 'Who is who'],
    ['output kept', { artifacts: { raw: true, corrected: true, output: true } }, 'Write it up'],
    ['names without a corrected transcript', { artifacts: { raw: true }, namedTranscript: true }, 'Write it down'],
    ['no artifacts', {}, null],
    ['artifacts null', { artifacts: null, namedTranscript: true }, null],
    ['unknown artifacts', { artifacts: { audio: true, raw: 'yes' } }, null],
    ['no record', undefined, null],
  ];
  for (const [name, record, step] of cases) assert.equal(lastFinishedStep(record), step, name);
});

test('the notice says how far the work came only on a failed recording with a finished step', () => {
  const artifacts = { raw: true, corrected: true, output: false };
  const far = (state, failureReason, extra) => viewModel({ state, failureReason, ...extra }).notice.far;
  assert.equal(far('Failed', 'claude-failed', { artifacts, namedTranscript: true }), 'Who is who'); // the last step failed
  assert.equal(far('Failed', 'claude-failed'), undefined);
  assert.equal(far('BlockedQuota', 'claude-quota', { artifacts }), undefined);
});
