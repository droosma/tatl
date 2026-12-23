// Helpers for the actions on the selected recordings. No DOM.

/** existing plus added. Returns null when nothing changes. same(a, b) decides if two values are equal. */
export function addLabels(existing, added, same) {
  const out = [...existing];
  for (const v of added) if (!out.some((o) => same(o, v))) out.push(v);
  return out.length === existing.length ? null : out;
}

/** The list without the value. same(a, b) decides if two values are equal. */
export const removeLabel = (list, value, same) => list.filter((v) => !same(v, value));

export const exact = (a, b) => a === b;
export const ignoreCase = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Keeps only the selected ids that are still shown. */
export const keepShown = (selected, shown) => new Set(shown.filter((r) => selected.has(r.id)).map((r) => r.id));

/**
 * Adds the labels to each recording, one after the other. Returns { done: [ids], failed: [ids] }.
 * api.get(id) resolves the recording, api.patch(id, body) resolves when saved. Both throw on failure.
 */
export async function addToAll(ids, { added, api }) {
  const done = [];
  const failed = [];
  for (const id of ids) {
    try {
      const r = await api.get(id); // read again: the list on the screen can be old
      const body = {};
      const tags = addLabels(r.tags ?? [], added.tags ?? [], exact);
      const attendees = addLabels(r.attendees ?? [], added.attendees ?? [], ignoreCase);
      if (tags) body.tags = tags;
      if (attendees) body.attendees = attendees;
      if (tags || attendees) await api.patch(id, body);
      done.push(id);
    } catch {
      failed.push(id);
    }
  }
  return { done, failed };
}

/** Joins the recordings. Resolves { id } of the new one, or { reason }: the server's reason on 400, else 'failed'. */
export async function joinSelected(ids, { fetch = globalThis.fetch } = {}) {
  try {
    const res = await fetch('/api/recordings/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    if (res.status === 201) return { id: (await res.json()).id };
    if (res.status === 400) return { reason: (await res.json()).reason };
  } catch { /* offline, or an unreadable answer */ }
  return { reason: 'failed' };
}

/** The toast for a refused join. titles: the selected recordings that are not converted yet. */
export const joinRefusalText = (reason, titles) => ({
  'not-converted': titles[0] ? `${titles[0]} is still uploading or converting.` : 'A recording has no converted audio.',
  nested: "A joined recording or its part can't be joined again.",
  'too-long': 'Together they are over the limit of 5 hours or 500 MB.',
}[reason] ?? 'Join failed.');
