// Which recordings the list shows, and in what order. No DOM. Owner: area "list".
// store.filter: { tab, text, people, tags, states, period, sort }. states holds groups (see STATUS), period is 'all' or 'week:2026-12-21' (kind and first day).
import { info, groups, rowTime, when, now } from './data.js';

export const STATUS = [['needs', 'Needs you'], ['working', 'Working'], ['done', 'Done'], ['processed', 'Processed'], ['failed', 'Failed'], ['paused', 'Paused']];
export const SORTS = [['recorded', 'Newest recorded'], ['oldest', 'Oldest recorded'], ['uploaded', 'Newest uploaded'], ['title', 'Title, A to Z']];
export const KINDS = [['all', 'Any time'], ['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
export const plural = (n) => `${n} recording${n === 1 ? '' : 's'}`;
export const NONE = () => ({ text: '', people: [], tags: [], states: [], period: 'all', sort: 'recorded' });

/** The group of a recording: what the owner calls its state. */
export const statusOf = (r) => { const s = info(r); return s.needs ? 'needs' : r.state === 'Done' ? (r.processedAt ? 'processed' : 'done') : r.state === 'Failed' ? 'failed' : s.mood === 'sleep' ? 'paused' : 'working'; };

/* ---------- periods ---------- */
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const startOf = (kind, value) => { const d = new Date(value), x = new Date(d.getFullYear(), d.getMonth(), kind === 'month' ? 1 : d.getDate()); if (kind === 'week') x.setDate(x.getDate() - (x.getDay() + 6) % 7); return iso(x); };
export const periodOf = (kind, r) => `${kind}:${startOf(kind, r.recordedAt)}`;
/** The periods of one kind that hold a recording, newest first: the arrows never lead to an empty one. */
export const periods = (store, kind) => [...new Set(store.recordings.map((r) => periodOf(kind, r)))].sort().reverse();
const days = (a, b) => { const f = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }); return f.formatRange(a, b).replace(/\s*–\s*/, ' to '); };
/** { name: 'This week', span: '21 to 27 Dec' } */
export function periodText(period) {
  const [kind, from] = period.split(':'), [y, m, d] = from.split('-').map(Number), a = new Date(y, m - 1, d);
  if (kind === 'day') { const name = when(a, 'day'), long = when(a, 'long'); return { name, span: long }; }
  if (kind === 'month') return { name: new Intl.DateTimeFormat('en-GB', { month: 'long', ...(y !== now().getFullYear() && { year: 'numeric' }) }).format(a), span: '' };
  const back = Math.round((new Date(startOf('week', now())) - new Date(from)) / 6048e5), b = new Date(y, m - 1, d + 6);
  return { name: back === 0 ? 'This week' : back === 1 ? 'Last week' : days(a, b), span: back < 2 ? days(a, b) : '' };
}

/* ---------- the list ---------- */
const uploaded = (r) => r.uploadedAt ?? r.recordedAt;
const ORDER = { recorded: (a, b) => b.recordedAt.localeCompare(a.recordedAt), oldest: (a, b) => a.recordedAt.localeCompare(b.recordedAt), uploaded: (a, b) => uploaded(b).localeCompare(uploaded(a)), title: (a, b) => a.title.localeCompare(b.title) };
export function shown(store) {
  const f = store.filter, t = f.text.trim().toLowerCase();
  return store.recordings.filter((r) => { const s = statusOf(r); return (f.states.length ? f.states.includes(s) : f.tab === 'all' || (f.tab === 'open' ? s !== 'processed' : s === f.tab))
    && (!t || [r.title, ...r.people, ...r.tags].some((v) => v.toLowerCase().includes(t))) && (!f.people.length || f.people.some((p) => r.people.includes(p))) && (!f.tags.length || f.tags.some((x) => r.tags.includes(x)))
    && (f.period === 'all' || periodOf(f.period.split(':')[0], r) === f.period); }).sort(ORDER[f.sort] ?? ORDER.recorded);
}
/** The same, in parts with a date head. By title or in one period there are no heads: { rows } with full dates. */
export function parts(store) {
  const f = store.filter, rows = shown(store), up = f.sort === 'uploaded';
  if (f.sort === 'title' || f.period !== 'all') return rows.length ? [{ key: 'flat', rows: rows.map((r) => [r, when(r.recordedAt)]) }] : [];
  const g = groups(rows.map((r) => up ? { ...r, recordedAt: uploaded(r) } : r)); // data.js groups by recordedAt and expects the newest first
  if (f.sort === 'oldest') for (const x of g) x.span = groups([...x.rows].reverse())[0].span;
  return g.map((x) => ({ ...x, rows: x.rows.map((r) => [store.get(r.id), rowTime(r, x.key)]) }));
}
/** The names or tags in use with their number: [[value, count]], the most used first. */
export function facet(store, key) { const n = new Map(); for (const r of store.recordings) for (const v of r[key]) n.set(v, (n.get(v) ?? 0) + 1); return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])); }
