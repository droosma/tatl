/** Body for POST .../answers: a blank answer becomes null (the question stays open). */
export function answersPayload(values) {
  return { answers: values.map((v) => (v.trim() === '' ? null : v)) };
}

/** 2 -> 'L0002' */
export function contextLabel(line) {
  return 'L' + String(line).padStart(4, '0');
}

const WINDOW = 3;
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

/** 'Sanne: we can' -> { speaker: 'Sanne', text: 'we can' }; no ': ' -> { speaker: null, text } */
export function splitSpeaker(text) {
  const i = text.indexOf(': ');
  return i < 0 ? { speaker: null, text } : { speaker: text.slice(0, i), text: text.slice(i + 2) };
}

/** Line numbers a question names ('L0212'). */
export const questionRefs = (text) => [...new Set([...text.matchAll(/\bL(\d+)\b/g)].map((m) => Number(m[1])))];

/** First window: one line around the referenced lines (at least 3 lines), clamped to [1, total]. */
export function windowAround(refs, total) {
  const lo = Math.min(...refs) - 1, hi = Math.max(...refs) + 1;
  const size = Math.min(total, Math.max(WINDOW, hi - lo + 1));
  const from = clamp(lo, 1, total - size + 1);
  return { from, to: from + size - 1 };
}

/** Move the window by delta lines; the size stays. */
export function moveWindow(win, delta, total) {
  const size = win.to - win.from + 1;
  const from = clamp(win.from + delta, 1, total - size + 1);
  return { from, to: from + size - 1 };
}

/** index is 0-based. */
export const slideState = (index, count) => ({ label: `Question ${index + 1} of ${count}`, canBack: index > 0, isLast: index === count - 1 });
