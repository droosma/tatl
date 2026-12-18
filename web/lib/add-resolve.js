const lower = (s) => s.toLowerCase();
const has = (list, name) => list.some((n) => lower(n) === lower(name));

/**
 * The people of one file: the shared people, minus the ones switched off for this file, plus the ones switched on for it.
 * A choice for the file stays when the shared people change later.
 */
export function peopleOf(shared, own) {
  const { on = [], off = [] } = own?.attendees ?? {};
  const kept = (shared?.attendees ?? []).filter((n) => !has(off, n));
  return [...kept, ...on.filter((n) => !has(kept, n))];
}

/**
 * Merges the choice for all (shared) with the choice for one file (own) into the PATCH body.
 * shared: { attendees, tags, typeId }. own: { title, attendees: { on, off }, tags, typeId, locales, recordedAt }.
 * A field the owner did not touch is not in the body.
 */
export function resolve(shared = {}, own = {}) {
  const body = {};
  const title = own.title?.trim();
  if (title) body.title = title;
  const attendees = peopleOf(shared, own);
  if (attendees.length) body.attendees = attendees;
  const tags = own.tags ?? shared.tags ?? [];
  if (tags.length) body.tags = tags;
  const typeId = own.typeId ?? shared.typeId;
  if (typeId) body.typeId = typeId;
  if (own.locales) body.locales = own.locales;
  if (own.recordedAt) body.recordedAt = new Date(own.recordedAt).toISOString();
  return body;
}

/** Switches a name off or on for one file. Returns the new own.attendees. */
export function togglePerson(shared, own, name) {
  const { on = [], off = [] } = own?.attendees ?? {};
  const drop = (list) => list.filter((n) => lower(n) !== lower(name));
  if (has(on, name)) return { on: drop(on), off };
  if (has(off, name)) return { on, off: drop(off) };
  return has(shared?.attendees ?? [], name) ? { on, off: [...off, name] } : { on: [...on, name], off };
}
