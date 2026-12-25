// Pure words of a list row. No DOM.
import { reasonView } from './status.js';

const WORK = {
  Uploading: 'Carrying it over', Uploaded: 'In line', Queued: 'In line', Converting: 'Unwrapping the audio',
  Transcribing: 'Listening to every word', Correcting: 'Fixing the names', Writing: 'Writing it up', Finalizing: 'Writing it up',
};
const NEEDS = { AwaitingSpeakers: 'Tell me who is who', AwaitingType: 'Choose a type', AwaitingDetails: 'Save the details' };

// mood is the color, shape is the drawing (lib/marker-svg.js), word is the state in one word.
const mark = (mood, shape, word) => ({ mood, shape, word });
const QUEUED = mark('listen', 'bars', 'In line');
const WRITING = mark('think', 'pen', 'Writing');
const MARKS = {
  Uploading: mark('listen', 'bars', 'Uploading'),
  Uploaded: QUEUED,
  Queued: QUEUED,
  Converting: mark('listen', 'bars', 'Listening'),
  Transcribing: mark('listen', 'bars', 'Listening'),
  Correcting: mark('think', 'pen', 'Correcting'),
  AwaitingSpeakers: mark('ask', 'people', 'Needs you'),
  AwaitingAnswers: mark('ask', 'question', 'Needs you'),
  AwaitingType: mark('ask', 'page', 'Needs you'),
  AwaitingDetails: mark('ask', 'edit', 'Needs you'),
  Writing: WRITING,
  Finalizing: WRITING,
  Done: mark('done', 'check', 'Done'),
  Failed: mark('trouble', 'mark', 'Failed'),
  BlockedAuth: mark('sleep', 'key', 'Needs a token'),
  BlockedQuota: mark('sleep', 'moon', 'Paused'),
};

/** A processed recording is a Done one with the owner's mark. */
export const isProcessed = (r) => r.state === 'Done' && !!r.processedAt;

/** { mood, shape, word } of a recording. A state this page does not know reads as work. */
export const marker = (record) => {
  if (isProcessed(record)) return { ...MARKS.Done, word: 'Processed' };
  return MARKS[record.state] ?? mark('listen', 'bars', 'Working');
};

/** The state words of a row. */
function stateText(r) {
  if (isProcessed(r)) return 'Processed';
  if (r.state === 'AwaitingAnswers') {
    const n = r.questionCount;
    return Number.isInteger(n) && n > 0 ? `I have ${n} question${n === 1 ? '' : 's'}` : 'I have questions';
  }
  if (NEEDS[r.state]) return NEEDS[r.state];
  if (r.state === 'BlockedAuth') return 'Needs a Claude token';
  if (r.state === 'BlockedQuota') return 'Paused, I try again soon';
  if (r.state === 'Failed') return reasonView(r.failureReason).short;
  if (r.state === 'Done') return 'Done';
  return WORK[r.state] ?? 'I am working on it';
}

/** The second line after the time: the state, the people of a finished recording, and the tags.
 *  A finished recording that waits to be read shows no state: its check mark is the shape, `heard` is for a screen reader. */
export const rowLine = (record) => {
  const words = stateText(record);
  const finished = record.state === 'Done' && !record.processedAt;
  return { state: finished ? '' : words, heard: finished ? words : '', people: finished ? (record.attendees ?? []).join(', ') : '', tags: tagBadges(record.tags) };
};

/** At most two tags, then "+N" for the rest. */
export function tagBadges(tags = []) {
  return tags.length > 2 ? [...tags.slice(0, 2), `+${tags.length - 2}`] : [...tags];
}

/** Words of the Start strip, or null when nobody needs the owner. */
export function stripText(count) {
  if (count === 0) return null;
  return count === 1 ? '1 needs you' : `${count} need you`;
}
