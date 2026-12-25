const FINAL = ['AwaitingAnswers', 'Done', 'Failed', 'BlockedAuth', 'BlockedQuota'];
const NEEDS = ['AwaitingAnswers', 'AwaitingSpeakers', 'AwaitingType', 'AwaitingDetails'];
const BAD = ['Failed', 'BlockedAuth', 'BlockedQuota'];
/** True when the recording waits for the owner. */
export const needsYou = (state) => NEEDS.includes(state);

/** What the fairy does about a state change: 'done' | 'needs' | 'failed' | 'retry' | null. No previous state (a page load) gives null. */
export function reaction(prevState, nextState) {
  if (!prevState || prevState === nextState) return null;
  if (nextState === 'Done') return 'done';
  if (nextState === 'Failed') return 'failed';
  if (BAD.includes(prevState) && !BAD.includes(nextState)) return 'retry';
  return needsYou(nextState) ? 'needs' : null;
}
const SETTINGS = { label: 'Open Settings', href: '/settings.html' };

/** title: the problem. text: the way out. short: the list row. action: only Settings can solve it. line: her words, only on a recording that waits. newUpload: a retry fails again. sentence: for a place where nothing resumes by itself. */
export const REASONS = {
  'speech-not-configured': { title: 'There is no Azure Speech connection', text: 'Add one in Settings, then try again.', short: 'No Speech connection', action: SETTINGS },
  'speech-auth': { title: 'The Speech key was rejected', text: 'Check the key and the endpoint, then try again.', short: 'Speech key rejected', action: SETTINGS },
  'speech-unavailable': { title: 'Azure Speech does not answer', text: 'Try again later.', short: 'Azure Speech is away' },
  'speech-truncated': { title: 'The transcript ends too early', text: 'Accept it as it is, or transcribe again.', short: 'Transcript ends early' },
  'speech-empty': { title: 'I found no speech', text: 'Check the audio and the language, then try again.', short: 'No speech found' },
  'ffmpeg-missing': { title: 'The server cannot find ffmpeg', text: 'Ask the server owner to install it.', short: 'ffmpeg is missing' },
  'ffmpeg-failed': { title: 'The audio could not be converted', text: 'The file may be damaged.', short: 'Audio did not convert' },
  'original-missing': { title: 'The uploaded file is missing', text: 'Upload the recording again.', short: 'Uploaded file missing', lost: true },
  'audio-too-long': { title: 'The joined recording is too long', text: 'It is longer than 5 hours or larger than 500 MB. Upload fewer or shorter parts.', short: 'Recording too long', newUpload: true },
  'claude-not-configured': { title: 'I need a Claude token', text: 'Without it I cannot correct or write. When you save one, I go on by myself.', short: 'No Claude token', action: SETTINGS, line: 'I lost my voice.', sentence: 'There is no Claude token. Save one in Settings, then try again.' },
  'claude-auth': { title: 'The Claude token was rejected or has expired', text: 'Save a new token in Settings, then try again.', short: 'Claude token rejected', action: SETTINGS },
  'claude-quota': { title: 'Paused', text: 'The Claude usage limit is reached. You do not have to do anything.', short: 'Claude usage limit', line: 'Out of breath. I try again in about an hour.', sentence: 'The Claude usage limit is reached. Try again later.' },
  'claude-missing': { title: 'The server cannot find the Claude Code CLI', text: 'Ask the server owner to install it.', short: 'Claude Code is missing' },
  'claude-unavailable': { title: 'Claude did not answer in time', text: 'Try again later.', short: 'Claude did not answer' },
  'claude-failed': { title: 'Claude could not finish the step', text: 'Try again. The server log has details.', short: 'Claude could not finish' },
  internal: { title: 'An unexpected error stopped the work', text: 'Try again. The server log has details.', short: 'Unexpected error' },
};
const UNKNOWN = { title: 'The work stopped', text: 'Try again.', short: 'That did not go well' };

/** The five named steps of the work view. */
export const STEP_NAMES = ['Listen', 'Write it down', 'Correct', 'Who is who', 'Write it up'];
/** Said once while Tatl works alone. */
export const LEAVE = 'You can leave. I keep working.';
// step (1..5) stays equal to RecordingSteps.Of. stage (1..5) is the place in STEP_NAMES; null when failed or blocked.
const row = (label, chip, tattle, glyph, tone, step, stage = null) => ({ label, chip, tattle, glyph, tone, step, stage, name: STEP_NAMES[stage - 1] ?? null });
const QUEUED = row('Queued', 'Queued', 'In line. I start in a moment.', 'listening', 'work', 1, 1);
const STATES = {
  Uploading: row('Uploading', 'Uploading', 'Carrying it over.', 'listening', 'work', 1, 1),
  Uploaded: QUEUED,
  Queued: QUEUED,
  Converting: row('Converting', 'Converting', 'Unwrapping the audio.', 'listening', 'work', 1, 1),
  Transcribing: row('Transcribing', 'Transcribing', 'Shh. I am listening to every word.', 'transcribing', 'work', 2, 2),
  Correcting: row('Correcting', 'Correcting', 'Fixing the names the machine got wrong.', 'correcting', 'work', 3, 3),
  AwaitingSpeakers: row('Waiting for speaker names', 'Needs you', 'Who is who? Tell me the names.', 'waiting', 'you', 3, 4),
  Writing: row('Writing', 'Tattling', 'Turning the transcript into your output.', 'tattling', 'work', 4, 5),
  AwaitingAnswers: row('Waiting for your answers', 'Needs you', 'Psst. I could not work these out alone.', 'waiting', 'attn', 4, 5),
  AwaitingType: row('Waiting for a type', 'Needs you', 'Hey, listen!', 'waiting', 'you', 4, 5),
  AwaitingDetails: row('Waiting for details', 'Needs you', 'I am waiting for you to save the details.', 'waiting', 'attn', 1, 1),
  Finalizing: row('Writing it up', 'Writing up', 'Thanks. Writing the final tattle.', 'tattling', 'work', 4, 5),
  Done: row('Done', 'Done', 'All told. Your files are below.', 'done', 'ok', 5, 5),
  Failed: row('Failed', 'Failed', 'That did not go well.', 'failed', 'bad', null),
  BlockedAuth: row('Waiting for a Claude token', 'Needs a token', 'I lost my voice. Give me a Claude token.', 'blocked', 'attn', null),
  BlockedQuota: row('Waiting for the Claude usage limit', 'Paused', 'Out of breath. I try again in about an hour.', 'blocked', 'attn', null),
};

/**
 * The stage of the work: the present step of five, her mood and her line. Only while the work runs; null otherwise.
 * percent: how far an upload of this device is (record.uploadPercent), else null. Pure.
 */
export const stageOf = (record) => {
  const view = stateView(record?.state);
  if (view.tone !== 'work' || !view.stage) return null;
  const sent = record.state === 'Uploading' && Number.isFinite(record.uploadPercent) ? record.uploadPercent : null;
  return {
    step: view.stage, of: STEP_NAMES.length, name: view.name,
    mood: view.stage <= 2 ? 'listen' : 'think', // Listen and Write it down: she listens. Later she thinks.
    line: (record.state === 'Writing' && record.writingLine) || view.tattle,
    percent: sent === null ? null : Math.min(100, Math.max(0, Math.round(sent))),
  };
};

/** How a state looks and sounds. tone: 'work' | 'attn' | 'ok' | 'bad'. step: 1..5 or null. */
export function stateView(state) {
  return STATES[state] ?? row(state, state, '', 'listening', 'work', null);
}

const TIME = { hour: '2-digit', minute: '2-digit' };
const dateFormat = (options) => new Intl.DateTimeFormat(undefined, options); // the locale of the browser
const midnight = (d) => new Date(d).setHours(0, 0, 0, 0);
const yearPart = (now, ...dates) => (dates.every((d) => d.getFullYear() === now.getFullYear()) ? {} : { year: 'numeric' });

/** The one date format of the pages: "Today, 14:10", "Yesterday, 14:10", else weekday, day and month. The year shows only when it is not this year. */
export function formatWhen(value, { time = true, now = new Date() } = {}) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return ''; // Intl throws on it; a page must still draw
  const word = { 0: 'Today', 1: 'Yesterday' }[Math.round((midnight(now) - midnight(date)) / 864e5)];
  if (word) return time ? `${word}, ${dateFormat(TIME).format(date)}` : word;
  return dateFormat({ weekday: 'short', day: 'numeric', month: 'short', ...yearPart(now, date), ...(time ? TIME : {}) }).format(date);
}

/** A span of days in the same order of day and month: "21 to 22 Dec" or "Dec 21 to 22". */
export function formatSpan(from, to, { now = new Date() } = {}) {
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return '';
  const format = dateFormat({ day: 'numeric', month: 'short', ...yearPart(now, from, to) });
  return format.formatRange(from, to).replace(/\s*–\s*/, ' to ').replace(/\s+/g, ' ');
}

/** The same date inside a sentence: "today" and "yesterday" without a capital. */
export function recentWhen(value, { time = true, now = new Date() } = {}) {
  return formatWhen(value, { time, now }).replace(/^(Today|Yesterday)/, (word) => word.toLowerCase());
}

/** `title` names the problem and `text` the way out; `short` names it in a list row. */
export function reasonView(code) {
  return Object.hasOwn(REASONS, code) ? REASONS[code] : UNKNOWN;
}

/** The problem and the way out in one line, for a place without a heading. */
export function reasonSentence(code) {
  const { title, text, sentence } = reasonView(code);
  return sentence ?? `${title}. ${text}`;
}

/** The name of the last step that left an artifact on the record, or null when no step did. Pure. */
export const lastFinishedStep = (record) => {
  const a = record?.artifacts ?? {};
  // Listen leaves nothing that the record shows. Names count only on a corrected transcript, as in fileLinks.
  const left = [false, a.raw === true, a.corrected === true, a.corrected === true && record?.namedTranscript === true, a.output === true];
  return STEP_NAMES[left.lastIndexOf(true)] ?? null;
};

// The notice of a recording that stands still: her mood and the filled button. A paused one has no filled button.
function notice(recording, reason, truncated) {
  const paused = recording.state === 'BlockedQuota';
  const failed = recording.state === 'Failed';
  const settings = !!reason.action;
  const far = failed ? lastFinishedStep(recording) : null;
  return {
    mood: failed ? 'trouble' : 'sleep',
    primary: paused ? null : truncated ? 'accept' : settings ? 'settings' : reason.lost || reason.newUpload ? 'add' : 'retry',
    safe: failed && !reason.lost,
    ...(far && { far }),
  };
}

const LOAD_ERRORS = {
  gone: { text: 'This recording is not here.', action: 'All recordings', href: '/' },
  signedOut: { text: 'You are not signed in.', action: 'Sign in', href: '/' },
  offline: { text: 'No connection.', action: 'Try again' },
  failed: { text: 'The recording did not load.', action: 'Try again' },
};
/** The state of a failed load. No status: no answer came. */
export const loadState = (status) => (status === undefined ? 'offline' : ({ 401: 'signedOut', 404: 'gone' })[status] ?? 'failed');
/** One sentence and one button for a recording that did not load. Without href the button loads again. */
export const loadError = (state) => LOAD_ERRORS[state];
export const NOT_SAVED = 'Not saved. What you typed is still here.';

export function viewModel(recording) {
  const failed = recording.state === 'Failed';
  const truncated = failed && recording.failureReason === 'speech-truncated';
  const blocked = recording.state === 'BlockedAuth' || recording.state === 'BlockedQuota';
  const reason = failed || blocked ? { ...reasonView(recording.failureReason) } : null;
  if (truncated && typeof recording.failureDetail === 'number') {
    reason.text = `Speech covers ${Math.round(recording.failureDetail * 100)}% of the recording. ${reason.text}`;
  }
  const noOutput = recording.state === 'Done' && recording.artifacts?.output === false;
  const outdated = recording.state === 'Done' && recording.outputOutdated === true;
  const poll = !FINAL.includes(recording.state);
  return {
    ...stateView(recording.state),
    busy: poll,
    reason,
    notice: reason && notice(recording, reason, truncated),
    // A lost file cannot run again: the way out is a new upload.
    showRetry: (failed && !reason.lost) || blocked || recording.transcriptOutdated === true || noOutput || outdated,
    retryLabel: truncated ? 'Transcribe again (this calls Azure again)' : recording.transcriptOutdated === true ? 'Transcribe again' : outdated ? 'Write output again' : noOutput ? 'Write output' : recording.state === 'BlockedQuota' ? 'Try now' : failed || blocked ? 'Try again' : 'Retry',
    // The Speech response is stored, so a retry pays Azure again.
    retryConfirm: truncated ? 'This calls Azure again and costs money. Go on?' : null,
    showAccept: truncated,
    showRawDownload: recording.artifacts?.raw === true,
    showCorrectedDownload: recording.artifacts?.corrected === true,
    showQuestions: recording.state === 'AwaitingAnswers',
    showOutput: recording.artifacts?.output === true,
    poll,
  };
}

const HTML_VIEWS = {
  none: { action: 'make', label: 'Make the web page. It takes a moment.' },
  outdated: { action: 'remake', label: 'Make the web page again. It takes a moment.' },
  pending: { action: 'wait', label: 'Making the web page…' },
  ready: { action: 'download', label: 'Web page' },
  failed: { action: 'make', label: 'Make the web page again. It takes a moment.' },
};

/** What the HTML page control shows: { action: 'make'|'remake'|'wait'|'download'|null, label, reason }. No output gives action null. */
export function htmlOutputView(recording) {
  const view = recording.artifacts?.output === true ? HTML_VIEWS[recording.outputHtml] : null;
  if (!view) return { action: null, label: '', reason: null };
  return { ...view, reason: recording.outputHtml === 'failed' ? reasonSentence(recording.outputHtmlReason) : null };
}

/** Rows for the Corrections table and the gaps text (null when no line was skipped). `edit` is "edited", "reverted" or null. */
export function correctionRows(file) {
  const rows = (file?.changes ?? file?.Changes ?? []).map((c) => ({
    line: c.line ?? c.Line, before: c.before ?? c.Before, after: c.after ?? c.After, claudeAfter: c.claudeAfter ?? c.after ?? c.After, edit: c.edit ?? null,
    mark: c.edit === 'edited' ? 'Edited' : c.edit === 'reverted' ? 'Reverted' : null,
  }));
  const skipped = file?.skipped ?? file?.Skipped ?? []; // PascalCase: files written before #263 were not camelCase.
  return { rows, gapsText: skipped.length ? `Corrected with gaps: lines ${skipped.join(', ')} were not corrected.` : null };
}

/** One row per doubt line; a doubt without lines (old drafts) gives one row that cannot be edited. */
export function doubtRows(doubts) {
  return (doubts ?? []).flatMap((d) => {
    const heard = d.heard ?? d.Heard;
    const likely = d.likely ?? d.Likely ?? '';
    const lines = d.lines ?? d.Lines ?? [];
    if (!lines.length) return [{ line: null, heard, likely, before: '', after: '', state: 'open', canEdit: false }];
    return lines.map((l) => ({ line: l.line, heard, likely, before: l.before, after: l.after, state: l.edit === 'edited' ? 'fixed' : 'open', canEdit: true }));
  });
}

/** Summary text of the Corrections section, for example "12 corrections, 4 possible errors". */
export function correctionSummary(changes, doubts) {
  const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  return doubts ? `${n(changes, 'correction', 'corrections')}, ${n(doubts, 'possible error', 'possible errors')}` : n(changes, 'correction', 'corrections');
}

/** The edit input shows the text after the speaker label; the label goes back unchanged in front of the new text. */
export function splitLine(line) {
  const i = line.indexOf(': ');
  return i < 0 ? { label: '', text: line } : { label: line.slice(0, i + 2), text: line.slice(i + 2) };
}
export const joinLine = (line, text) => splitLine(line).label + text;

/** Visible download links in display order (most refined first), each with its chronological number (oldest file is 1). */
export function fileLinks(view) {
  const a = view.artifacts ?? {};
  const files = [
    [a.raw, 'download', 'transcript.raw.txt', 'Transcript, as I heard it'],
    [a.corrected, 'downloadCorrected', 'transcript.corrected.txt', 'Transcript, corrected'],
    [a.corrected && view.namedTranscript, 'downloadNamed', 'transcript.named.txt', 'Transcript with names'],
    [a.output, 'downloadOutput', 'output.md', 'Markdown'],
  ].filter(([on]) => on).map(([, id, href, text], i) => ({ id, href, n: i + 1, text }));
  return files.reverse();
}

/** Transcript files the question context can load, newest first (the host's TranscriptChain order), limited to what the view has. */
export function contextTranscript(view) {
  const a = view.artifacts ?? {};
  return [
    [a.corrected && view.namedTranscript, 'transcript.named.txt'],
    [a.corrected, 'transcript.corrected.txt'],
    [a.raw, 'transcript.raw.txt'],
  ].filter(([on]) => on).map(([, name]) => name);
}
