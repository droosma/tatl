// What is different between two versions of a text, by line: for the notice of the editor (recording/edit-output.js).
// Blank lines and the space around a line do not count. A line that only moved does not count. Pure.
const lines = (text) => text.split('\n').map((s) => s.trim()).filter(Boolean);

/** The lines of `from` that `other` does not have, each as often as it is missing. */
const missing = (from, other) => {
  const left = new Map();
  for (const line of other) left.set(line, (left.get(line) ?? 0) + 1);
  return from.filter((line) => {
    const n = left.get(line) ?? 0;
    left.set(line, n - 1);
    return n <= 0;
  });
};

/** { out, in, more }: at most `limit` lines that went and that came, and how many lines do not show. */
export function changes(before, after, limit = 3) {
  const a = lines(before), b = lines(after);
  const out = missing(a, b), came = missing(b, a);
  return { out: out.slice(0, limit), in: came.slice(0, limit), more: Math.max(0, out.length - limit) + Math.max(0, came.length - limit) };
}
