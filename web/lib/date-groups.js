// Pure date groups for the home list. Local time zone. No DOM.
import { formatWhen, formatSpan } from './status.js';

/** @typedef {{ key: string, label: string, span: string, rows: Array<{ record: object, when: string }> }} DateGroup */

const DAY = 86400000;
const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
const monthIndex = (d) => d.getFullYear() * 12 + d.getMonth();
const pad = (n) => String(n).padStart(2, '0');
const time = { hour: '2-digit', minute: '2-digit' };
const isYesterday = (d, now) => day(d).getTime() === addDays(now, -1).getTime();

/** The one list date: recordedAt ?? uploadedAt, or uploadedAt with by 'uploaded'. */
export const listDate = (r, by = 'recorded') => new Date(by === 'uploaded' ? r.uploadedAt : (r.recordedAt ?? r.uploadedAt));

export function isoWeek(date) {
  const d = new Date(date);
  const thursday = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) + (3 - ((d.getDay() + 6) % 7)) * DAY;
  const year = new Date(thursday).getUTCFullYear();
  return { year, week: Math.floor((thursday - Date.UTC(year, 0, 1)) / DAY / 7) + 1 };
}

export function msToNextDay(now) {
  return addDays(day(now), 1) - now;
}

export function groupKey(date, now) {
  const d = new Date(date);
  if (d >= day(now)) return 'today';
  const weeks = (monday(now) - monday(d)) / DAY / 7;
  if (Math.round(weeks) === 0) return 'this-week';
  if (Math.round(weeks) === 1) return 'last-week';
  const months = monthIndex(now) - monthIndex(d);
  if (months === 0) return 'this-month';
  if (months === 1) return 'last-month';
  if (d.getFullYear() === now.getFullYear()) return `month-${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  return `year-${d.getFullYear()}`;
}

/** The time in a row: short, so that the state has room. The group head says the rest. */
export function rowWhen(date, key, now = new Date()) {
  const d = new Date(date);
  if (key === 'today') return d.toLocaleTimeString(undefined, time);
  if (key.startsWith('year-')) return formatSpan(d, d, { now }); // no weekday: the row has no room for it beside the year
  if ((key === 'this-week' || key === 'last-week') && !isYesterday(d, now)) return d.toLocaleString(undefined, { weekday: 'short', ...time });
  return formatWhen(d, { time: key === 'this-week' || key === 'last-week', now });
}

const monthName = (d) => d.toLocaleDateString(undefined, { month: 'long' });

/** The span text of each fixed group, clipped by the groups before it. */
function spans(now) {
  const today = day(now);
  const mon = monday(today);
  const eom = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 0);
  const first = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
  const raw = [
    ['today', today, today],
    ['this-week', mon, addDays(today, -1)],
    ['last-week', addDays(mon, -7), addDays(mon, -1)],
    ['this-month', first(today, 0), eom(today, 1)],
    ['last-month', first(today, -1), eom(today, 0)],
  ];
  const out = {};
  let covered = addDays(today, 1); // first day that an earlier group covers
  for (const [key, from, to] of raw) {
    const end = new Date(Math.min(to, addDays(covered, -1)));
    if (from <= end) covered = new Date(Math.min(covered, from));
    if (key === 'today') out[key] = today.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }); // the label says Today
    else if (key === 'last-month' && from <= end && end.getTime() === to.getTime()) out[key] = monthName(from);
    else out[key] = from > end ? '' : formatSpan(from, end, { now });
  }
  return out;
}

const LABELS = { today: 'Today', 'this-week': 'This week', 'last-week': 'Last week', 'this-month': 'This month', 'last-month': 'Last month' };

function label(key) {
  if (LABELS[key]) return LABELS[key];
  if (key.startsWith('year-')) return key.slice(5);
  const [, y, m] = key.split('-');
  return monthName(new Date(+y, +m - 1, 1));
}

export function dateGroups(records, { now, by = 'recorded', order = 'desc' }) {
  const sign = order === 'asc' ? 1 : -1;
  const sorted = records.map((record) => ({ record, date: listDate(record, by) })).sort((a, b) => sign * (a.date - b.date));
  const span = spans(now);
  const groups = new Map();
  for (const { record, date } of sorted) {
    const key = groupKey(date, now);
    if (!groups.has(key)) groups.set(key, { key, label: label(key), span: span[key] ?? '', rows: [] });
    groups.get(key).rows.push({ record, when: rowWhen(date, key, now) });
  }
  return [...groups.values()];
}
