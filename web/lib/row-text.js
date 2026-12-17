// Pure words of a list row. No DOM.
const WORK = {
  Uploading: 'Carrying it over', Uploaded: 'In line', Queued: 'In line', Converting: 'Unwrapping the audio',
  Transcribing: 'Listening to every word', Correcting: 'Fixing the names', Writing: 'Writing it up', Finalizing: 'Writing it up',
};
const NEEDS = { AwaitingSpeakers: 'Tell me who is who', AwaitingType: 'Choose a type', AwaitingDetails: 'Save the details' };

/** { text, tone } for the second line, after the date. tone 'attn' | 'bad' | 'muted'. Done gives null: the people go there. */
export function stateLine(r) {
  if (r.state === 'AwaitingAnswers') {
    const n = r.questionCount;
    return { text: Number.isInteger(n) && n > 0 ? `I have ${n} question${n === 1 ? '' : 's'}` : 'I have questions', tone: 'attn' };
  }
  if (NEEDS[r.state]) return { text: NEEDS[r.state], tone: 'attn' };
  if (r.state === 'BlockedAuth') return { text: 'Give me a Claude token', tone: 'attn' };
  if (r.state === 'BlockedQuota') return { text: 'Resting, I try again soon', tone: 'attn' };
  if (r.state === 'Failed') return { text: 'That did not go well', tone: 'bad' };
  if (r.state === 'Done') return null;
  return { text: WORK[r.state] ?? 'I am working on it', tone: 'muted' };
}

/** At most two tags, then "+N" for the rest. */
export function tagBadges(tags = []) {
  return tags.length > 2 ? [...tags.slice(0, 2), `+${tags.length - 2}`] : [...tags];
}

/** Text of the Start card: { text, sub } or null when nobody needs the owner. */
export function startCard(count) {
  if (count === 0) return null;
  return { text: count === 1 ? '1 recording needs you' : `${count} recordings need you`, sub: count === 1 ? 'One more and you are done.' : 'One after the other, in one go.' };
}
