const NEEDS = ['AwaitingAnswers', 'AwaitingType', 'AwaitingDetails', 'AwaitingSpeakers', 'BlockedAuth', 'BlockedQuota'];
const GROUPS = ['needs', 'working', 'done', 'failed'];
const SORTS = ['recorded', 'recorded-asc', 'uploaded', 'title'];

/** 'Done' -> 'done'; unknown -> 'working'. */
export function statusGroup(state) {
  if (NEEDS.includes(state)) return 'needs';
  if (state === 'Done') return 'done';
  if (state === 'Failed') return 'failed';
  return 'working';
}

/** @typedef {{ status: string[], tags: string[], attendees: string[], sort: 'recorded'|'recorded-asc'|'uploaded'|'title' }} ListQuery */
export const EMPTY_QUERY = { status: [], tags: [], attendees: [], sort: 'recorded' };

const lower = (s) => s.toLowerCase();

/** URLSearchParams string -> ListQuery. Unknown values are dropped. */
export function parseQuery(search) {
  const p = new URLSearchParams(search);
  const all = (k) => [...new Set(p.getAll(k).map((v) => v.trim()).filter(Boolean))];
  const sort = p.get('sort');
  return {
    status: all('status').filter((s) => GROUPS.includes(s)),
    tags: all('tag'),
    attendees: all('attendee'),
    sort: SORTS.includes(sort) ? sort : EMPTY_QUERY.sort,
  };
}

/** ListQuery -> '?status=needs&tag=a' ('' for EMPTY_QUERY). */
export function toSearch(query) {
  const p = new URLSearchParams();
  for (const s of query.status) p.append('status', s);
  for (const t of query.tags) p.append('tag', t);
  for (const a of query.attendees) p.append('attendee', a);
  if (query.sort !== EMPTY_QUERY.sort) p.set('sort', query.sort);
  const text = p.toString();
  return text ? `?${text}` : '';
}

export function isEmpty(query) {
  return !query.status.length && !query.tags.length && !query.attendees.length && query.sort === EMPTY_QUERY.sort;
}

const hasAll = (wanted, have = []) => {
  const set = new Set(have.map(lower));
  return wanted.every((w) => set.has(lower(w)));
};
const recorded = (r) => r.recordedAt ?? r.uploadedAt ?? '';
const SORTERS = {
  recorded: (a, b) => recorded(b).localeCompare(recorded(a)),
  'recorded-asc': (a, b) => recorded(a).localeCompare(recorded(b)),
  uploaded: (a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''),
  title: (a, b) => (a.title ?? '').localeCompare(b.title ?? '', undefined, { sensitivity: 'base' }),
};

/** Filtered and sorted copy. Status is any-of; tags and attendees must all match. */
export function applyQuery(records, query) {
  return records
    .filter((r) => (!query.status.length || query.status.includes(statusGroup(r.state)))
      && hasAll(query.tags, r.tags) && hasAll(query.attendees, r.attendees))
    .sort(SORTERS[query.sort] ?? SORTERS.recorded);
}

const byCountThenValue = (a, b) => b.count - a.count || a.value.localeCompare(b.value);

/** Counts per record. Attendees merge case-insensitively and show the most used spelling. */
export function facets(records) {
  const tags = new Map();
  const attendees = new Map();
  for (const r of records) {
    for (const t of new Set(r.tags ?? [])) tags.set(t, (tags.get(t) ?? 0) + 1);
    const seen = new Set();
    for (const a of r.attendees ?? []) {
      const key = lower(a);
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = attendees.get(key) ?? { count: 0, spellings: new Map() };
      entry.count += 1;
      entry.spellings.set(a, (entry.spellings.get(a) ?? 0) + 1);
      attendees.set(key, entry);
    }
  }
  return {
    tags: [...tags].map(([value, count]) => ({ value, count })).sort(byCountThenValue),
    attendees: [...attendees.values()]
      .map((e) => ({ value: [...e.spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], count: e.count }))
      .sort(byCountThenValue),
  };
}

/** Ids of the needs-you records, newest first by recordedAt ?? uploadedAt. */
export function needsOrder(records) {
  return records.filter((r) => statusGroup(r.state) === 'needs')
    .sort((a, b) => recorded(b).localeCompare(recorded(a)))
    .map((r) => r.id);
}

/** The id after lastId, wrapping at the end. An unknown lastId gives the first. null for an empty order. */
export function nextNeeds(order, lastId) {
  if (!order.length) return null;
  const index = (order.indexOf(lastId) + 1) % order.length;
  return { id: order[index], position: index + 1, total: order.length };
}
