export const normalizeTag = (s) => s.trim().toLowerCase();
export const normalizeAttendee = (s) => s.trim().replace(/\s+/g, ' ');

/** Suggestions ({ value, count }) that start with the draft: case-insensitive, not chosen, most used first. */
export function matchChips(draft, suggestions, chosen, limit = 6) {
  const prefix = draft.trim().toLowerCase();
  if (!prefix) return [];
  const taken = new Set(chosen.map((c) => c.toLowerCase()));
  return suggestions
    .filter((s) => s.value.toLowerCase().startsWith(prefix) && !taken.has(s.value.toLowerCase()))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((s) => s.value);
}

/** GET /api/tags or /api/attendees -> [{ value, count }]. A failed load gives []: the editor works without suggestions. */
export async function loadSuggestions(name) {
  try {
    const res = await fetch(`/api/${name}`);
    return res.ok ? ((await res.json())[name] ?? []) : [];
  } catch { return []; }
}
