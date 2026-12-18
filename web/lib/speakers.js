import { splitSpeaker } from './questions.js';
export const NOT_ATTENDEE = 'Not an attendee';

const nav = (index, count) => ({ canPrev: index > 0, canNext: index < count - 1 });

/** index is 0-based. */
export const excerptState = (excerpts, index) => ({ label: `Excerpt ${index + 1} of ${excerpts.length}`, count: `${index + 1} / ${excerpts.length}`, ...nav(index, excerpts.length) });

/** choices: { label: select value }. "Not an attendee" becomes null. */
export const namesPayload = (choices) => ({ names: Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, v === NOT_ATTENDEE ? null : v])) });

/** labels: [{ label, saved, proposal }]; setByYou: { label: value }. A saved name counts as set by you.
 *  Returns { label: value } for every label: set values unchanged, the others suggested. */
export function suggestChoices(labels, attendees, setByYou) {
  const out = {};
  for (const l of labels) { const v = setByYou[l.label] ?? l.saved; if (v) out[l.label] = v; }
  const mine = new Set(Object.values(out));
  const taken = new Set(mine);
  for (const l of labels) {
    if (out[l.label]) continue;
    const p = attendees.includes(l.proposal?.attendee) ? l.proposal.attendee : null;
    const free = !(p && mine.has(p)) && p ? p : attendees.find((a) => !taken.has(a));
    out[l.label] = free ?? p ?? NOT_ATTENDEE;
    taken.add(out[l.label]);
  }
  return out;
}

/** The next voice after `from` that you did not name yet (a saved name counts as named), or -1. */
export const nextVoice = (labels, setByYou, from) => labels.findIndex((l, i) => i > from && !(l.label in setByYou) && !l.saved);

const MIN_WORDS = 8;

/** { name: line } for each named speaker: the first line of that speaker with at least 8 words (1-based, as the clips count). */
export function voiceLines(text, names) {
  const out = {};
  text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').forEach((line, i) => {
    const { speaker, text: said } = splitSpeaker(line);
    if (speaker && names.includes(speaker) && !(speaker in out) && said.trim().split(/\s+/).length >= MIN_WORDS) out[speaker] = i + 1;
  });
  return out;
}
