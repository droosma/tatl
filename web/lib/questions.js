/** Body for POST .../answers: a blank answer becomes null (the question stays open). */
export function answersPayload(values) {
  return { answers: values.map((v) => (v.trim() === '' ? null : v)) };
}

/** 2 -> 'L0002' */
export function contextLabel(line) {
  return 'L' + String(line).padStart(4, '0');
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** 'Sanne: we can' -> { speaker: 'Sanne', text: 'we can' }; no ': ' -> { speaker: null, text } */
export function splitSpeaker(text) {
  const i = text.indexOf(': ');
  return i < 0 ? { speaker: null, text } : { speaker: text.slice(0, i), text: text.slice(i + 2) };
}

const CHANGES = {
  decision: 'This changes a decision.', action: 'This changes a to-do.', owner: 'This changes who does it.', deadline: 'This changes a date.',
  dependency: 'This changes a dependency.', risk: 'This changes a risk.',
};

/** The sentence after the reason: why the answer matters. */
export function changesText(kind, changes) {
  if (kind === 'term') return 'I want to spell it right.';
  if (kind === 'identity') return 'I want to know who this is.';
  return CHANGES[changes] ?? 'This changes the outcome.';
}

/** One snippet per cited line (radius lines each side), merged when they overlap, clamped to [1, total]. */
export function snippets(lines, total, radius = 1) {
  const out = [];
  for (const n of [...new Set(lines)].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b)) {
    const from = clamp(n - radius, 1, total), to = clamp(n + radius, 1, total);
    const last = out[out.length - 1];
    if (last && from <= last.to) { last.to = to; last.refs.push(n); } else out.push({ from, to, refs: [n] });
  }
  return out;
}

/** A snippet with `by` more lines on both sides. */
export const widen = (s, total, by = 3) => ({ ...s, from: clamp(s.from - by, 1, total), to: clamp(s.to + by, 1, total) });

/** index is 0-based. */
export const slideState = (index, count, noun = 'Question') => ({ label: `${noun} ${index + 1} of ${count}`, canBack: index > 0, isLast: index === count - 1 });
