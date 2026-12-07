const key = (s, kind) => (kind === 'attendee' ? s.toLowerCase() : s);

/** What Save does when `from` becomes `to` in `list` ({ value, count }[]): 'rename' | 'merge' | 'same' | 'invalid'. */
export function renameMode(list, from, to, kind) {
  const next = to.trim().replace(/\s+/g, ' ');
  if (!next) return 'invalid';
  if (next === from) return 'same';
  const taken = list.some((x) => x.value !== from && key(x.value, kind) === key(next, kind));
  return taken ? 'merge' : 'rename';
}
