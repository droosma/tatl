import { isoWeek, listDate } from './date-groups.js';

const NEEDS = ['AwaitingAnswers', 'AwaitingType', 'AwaitingDetails', 'AwaitingSpeakers', 'BlockedAuth'];
// 'open' (everything not processed) and 'all' are pills, not record groups. No status means open.
const GROUPS = ['needs', 'paused', 'working', 'done', 'processed', 'failed', 'open', 'all'];
const SORTS = ['recorded', 'recorded-asc', 'uploaded', 'title'];

/** 'Done' -> 'done', Done with processedAt -> 'processed'; unknown -> 'working'. A usage limit is 'paused': Tatl goes on by itself. */
export function statusGroup({ state, processedAt }) {
  if (NEEDS.includes(state)) return 'needs';
  if (state === 'BlockedQuota') return 'paused';
  if (state === 'Done') return processedAt ? 'processed' : 'done';
  if (state === 'Failed') return 'failed';
  return 'working';
}

/** @typedef {{ kind: 'day'|'week'|'month', value: string }} Period */
/** @typedef {{ status: string[], tags: string[], attendees: string[], sort: 'recorded'|'recorded-asc'|'uploaded'|'title', period: Period|null, text: string }} ListQuery */
export const EMPTY_QUERY = { status: [], tags: [], attendees: [], sort: 'recorded', period: null, text: '' };

const pad = (n) => String(n).padStart(2, '0');
const mondayOfWeek = (year, week) => {
  const jan4 = new Date(year, 0, 4);
  return new Date(year, 0, 4 - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
};
const short = (d, o) => d.toLocaleDateString(undefined, o);

/** '2026-12-17' | '2026-w50' | '2026-m12' -> Period; anything else, or an impossible date, -> null. */
export function parsePeriod(text) {
  const m = /^(\d{4})-(?:(\d{2})-(\d{2})|w(\d{2})|m(\d{2}))$/i.exec(text ?? '');
  if (!m) return null;
  const year = +m[1];
  if (m[2]) {
    const d = new Date(year, +m[2] - 1, +m[3]);
    return d.getFullYear() === year && d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? { kind: 'day', value: text } : null;
  }
  if (m[4]) {
    const iso = isoWeek(mondayOfWeek(year, +m[4]));
    return +m[4] >= 1 && iso.year === year && iso.week === +m[4] ? { kind: 'week', value: `${m[1]}-w${m[4]}` } : null;
  }
  return +m[5] >= 1 && +m[5] <= 12 ? { kind: 'month', value: `${m[1]}-m${m[5]}` } : null;
}

/** Is the local date inside the period? */
export function inPeriod(date, period) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return false;
  const [year, part] = period.value.split('-');
  if (period.kind === 'day') return period.value === `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (period.kind === 'month') return +year === d.getFullYear() && +part.slice(1) === d.getMonth() + 1;
  const iso = isoWeek(d);
  return iso.year === +year && iso.week === +part.slice(1);
}

/** 'Week 50 · 7 to 13 Dec' | 'December 2026' | 'Thu 17 Dec' */
export function periodLabel(period) {
  const [year, part, dd] = period.value.split('-');
  if (period.kind === 'day') return short(new Date(+year, +part - 1, +dd), { weekday: 'short', day: 'numeric', month: 'short' });
  if (period.kind === 'month') return short(new Date(+year, +part.slice(1) - 1, 1), { month: 'long', year: 'numeric' });
  const from = mondayOfWeek(+year, +part.slice(1));
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 6);
  const m = (d) => short(d, { month: 'short' });
  const span = from.getMonth() === to.getMonth() ? `${from.getDate()} to ${to.getDate()} ${m(to)}` : `${from.getDate()} ${m(from)} to ${to.getDate()} ${m(to)}`;
  return `Week ${+part.slice(1)} · ${span}`;
}

/** Native input value ('2026-W50', '2026-12', '2026-12-17') -> Period; a partial or typed value -> null. */
export function fromInput(kind, value) {
  const v = (value ?? '').trim();
  if (kind === 'week') return /^\d{4}-W\d{2}$/i.test(v) ? parsePeriod(v) : null;
  if (kind === 'month') return /^\d{4}-\d{2}$/.test(v) ? parsePeriod(v.replace('-', '-m')) : null;
  return parsePeriod(v);
}

/** Period -> native input value. */
export function toInputValue(period) {
  if (period.kind === 'week') return period.value.replace('-w', '-W');
  if (period.kind === 'month') return period.value.replace('-m', '-');
  return period.value;
}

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
    period: parsePeriod(p.get('period')),
    text: (p.get('q') ?? '').trim(),
  };
}

/** ListQuery -> '?status=needs&tag=a' ('' for EMPTY_QUERY). */
export function toSearch(query) {
  const p = new URLSearchParams();
  for (const s of query.status) p.append('status', s);
  for (const t of query.tags) p.append('tag', t);
  for (const a of query.attendees) p.append('attendee', a);
  if (query.sort !== EMPTY_QUERY.sort) p.set('sort', query.sort);
  if (query.period) p.set('period', query.period.value);
  if (query.text) p.set('q', query.text);
  const text = p.toString();
  return text ? `?${text}` : '';
}

const hasAll = (wanted, have = []) => {
  const set = new Set(have.map(lower));
  return wanted.every((w) => set.has(lower(w)));
};
const byDate = (by, sign) => (a, b) => sign * (listDate(a, by) - listDate(b, by));
const SORTERS = {
  recorded: byDate('recorded', -1),
  'recorded-asc': byDate('recorded', 1),
  uploaded: byDate('uploaded', -1),
  title: (a, b) => (a.title ?? '').localeCompare(b.title ?? '', undefined, { sensitivity: 'base' }),
};

// Text match without case and accents, on title, attendees and tags.
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const matchesText = (r, text) => {
  const needle = fold(text);
  return [r.title ?? '', ...(r.attendees ?? []), ...(r.tags ?? [])].some((v) => fold(v).includes(needle));
};
const inStatus = (r, status) => {
  const wanted = status.length ? status : ['open'];
  const group = statusGroup(r);
  return wanted.includes('all') || wanted.includes(group) || (wanted.includes('open') && group !== 'processed');
};

/** Filtered and sorted copy. Status is any-of (none means open); tags and attendees must all match. */
export function applyQuery(records, query) {
  return records
    .filter((r) => inStatus(r, query.status) && (!query.text || matchesText(r, query.text))
      && hasAll(query.tags, r.tags) && hasAll(query.attendees, r.attendees)
      && (!query.period || inPeriod(listDate(r, query.sort === 'uploaded' ? 'uploaded' : 'recorded'), query.period)))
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
  return records.filter((r) => statusGroup(r) === 'needs')
    .sort(SORTERS.recorded)
    .map((r) => r.id);
}

/** The second part of the line when nobody needs the owner: { text, stuck }. text is '' with no failed recording; stuck is the id of the only one. */
export function calmLine(records) {
  const failed = records.filter((r) => statusGroup(r) === 'failed');
  if (!failed.length) return { text: '', stuck: null };
  return failed.length === 1
    ? { text: 'One recording is stuck.', stuck: failed[0].id }
    : { text: `${failed.length} recordings are stuck.`, stuck: null };
}
