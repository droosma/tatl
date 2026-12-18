// Which words of a corrected line changed: compare the words of `before` and `after`, give the changed range in `after`.

const words = (text) => [...text.matchAll(/\S+/g)].map((m) => ({ w: m[0], start: m.index, end: m.index + m[0].length }));

/**
 * { start, end, heard, whole } or null when nothing changed. start and end are character offsets in `after`;
 * heard is the text of `before` in the same place. A removed word marks the word next to the gap (heard is then the removed text).
 * The whole line is marked (whole: true) when more than half of its words changed.
 */
export function changedRange(before, after) {
  if (before === after) return null;
  const b = words(before), a = words(after);
  let p = 0;
  while (p < a.length && p < b.length && a[p].w === b[p].w) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s].w === b[b.length - 1 - s].w) s++;
  const changed = a.length - p - s;
  if (a.length === 0 || changed > a.length / 2) return { start: 0, end: after.length, heard: before, whole: true };
  const heard = b.length - p - s > 0 ? before.slice(b[p].start, b[b.length - 1 - s].end) : '';
  if (changed > 0) return { start: a[p].start, end: a[a.length - 1 - s].end, heard, whole: false };
  const next = p < a.length ? a[p] : a[p - 1]; // only a removal: mark the neighbour
  return { start: next.start, end: next.end, heard, whole: false };
}
