export const normalizeTag = (s) => s.trim().toLowerCase();
export const normalizeAttendee = (s) => s.trim().replace(/\s+/g, ' ');

/** Index where the draft starts a word of the value (case-insensitive), or -1. */
function wordStart(value, prefix) {
  const v = value.toLowerCase();
  if (v.startsWith(prefix)) return 0;
  const i = v.indexOf(' ' + prefix);
  return i < 0 ? -1 : i + 1;
}

/** Suggestions ({ value, count }) where any word starts with the draft: not chosen, most used first, then by name. */
export function matchChips(draft, suggestions, chosen, limit = 6) {
  const prefix = draft.trim().toLowerCase();
  if (!prefix) return [];
  const taken = new Set(chosen.map((c) => c.toLowerCase()));
  return suggestions
    .filter((s) => wordStart(s.value, prefix) >= 0 && !taken.has(s.value.toLowerCase()))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, limit)
    .map((s) => s.value);
}

/** Splits a value at the first word-start hit of the draft: [{ text, hit }], empty pieces left out. */
export function matchParts(value, draft) {
  const prefix = draft.trim().toLowerCase();
  const i = prefix ? wordStart(value, prefix) : -1;
  if (i < 0) return [{ text: value, hit: false }];
  const end = i + prefix.length;
  return [{ text: value.slice(0, i), hit: false }, { text: value.slice(i, end), hit: true }, { text: value.slice(end), hit: false }].filter((p) => p.text);
}

/** GET /api/tags or /api/attendees -> [{ value, count }]. A failed load gives []: the editor works without suggestions. */
export async function loadSuggestions(name) {
  try {
    const res = await fetch(`/api/${name}`);
    return res.ok ? ((await res.json())[name] ?? []) : [];
  } catch { return []; }
}

/** A comma ends a chip: the parts before the last comma are chips, the rest stays in the field. */
export function splitComma(text) {
  const parts = text.split(',');
  return { chips: parts.slice(0, -1), rest: parts.at(-1) };
}
