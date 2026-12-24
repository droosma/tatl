import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupKey, dateGroups, rowWhen, isoWeek, msToNextDay } from './date-groups.js';

const now = new Date(2026, 11, 17, 12, 0);
const D = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);

test('groupKey for Thu 17 Dec 2026', () => {
  const cases = [
    [D(2026, 12, 17, 9, 15), 'today'],
    [D(2026, 12, 18, 10), 'today'],
    [D(2026, 12, 14, 0), 'this-week'],
    [D(2026, 12, 13), 'last-week'],
    [D(2026, 12, 7, 0), 'last-week'],
    [D(2026, 12, 3), 'this-month'],
    [D(2026, 11, 26), 'last-month'],
    [D(2026, 10, 22), 'month-2026-10'],
    [D(2025, 12, 10), 'year-2025'],
  ];
  for (const [date, key] of cases) assert.equal(groupKey(date, now), key, String(date));
});

test('Sat 5 Dec: weeks reach into November and there is no this-month', () => {
  const sat = D(2026, 12, 5);
  assert.equal(groupKey(D(2026, 11, 30, 0), sat), 'this-week');
  assert.equal(groupKey(D(2026, 11, 23), sat), 'last-week');
  assert.equal(groupKey(D(2026, 11, 13), sat), 'last-month');
  const groups = dateGroups(
    [D(2026, 12, 5, 9), D(2026, 12, 1), D(2026, 11, 25), D(2026, 11, 13)].map((d) => ({ recordedAt: d })),
    { now: sat },
  );
  assert.deepEqual(groups.map((g) => g.key), ['today', 'this-week', 'last-week', 'last-month']);
  assert.deepEqual(groups.map((g) => g.span).slice(1), ['30 Nov to 4 Dec', '23 to 29 Nov', '1 to 22 Nov']);
  assert.equal(groups[0].span, sat.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
});

test('year end: Mon 4 Jan 2027', () => {
  const mon = D(2027, 1, 4);
  assert.equal(groupKey(D(2026, 12, 28), mon), 'last-week');
  assert.equal(groupKey(D(2026, 12, 15), mon), 'last-month');
  assert.equal(groupKey(D(2026, 11, 1), mon), 'year-2026');
});

test('spans on Thu 17 Dec', () => {
  const recs = [D(2026, 12, 17, 9), D(2026, 12, 15), D(2026, 12, 9), D(2026, 12, 3), D(2026, 11, 26), D(2026, 10, 22), D(2025, 12, 10)];
  const groups = dateGroups(recs.map((d) => ({ recordedAt: d })), { now });
  assert.deepEqual(groups.map((g) => g.label), ['Today', 'This week', 'Last week', 'This month', 'Last month',
    D(2026, 10, 1).toLocaleDateString(undefined, { month: 'long' }), '2025']);
  assert.deepEqual(groups.slice(1, 5).map((g) => g.span), ['14 to 16 Dec', '7 to 13 Dec', '1 to 6 Dec',
    D(2026, 11, 1).toLocaleDateString(undefined, { month: 'long' })]);
  assert.equal(groups[5].span, '');
  assert.equal(groups[6].span, '');
});

test('last-week span on a Monday', () => {
  const [g] = dateGroups([{ recordedAt: D(2026, 12, 7, 0) }], { now: D(2026, 12, 14, 12) });
  assert.equal(g.key, 'last-week');
  assert.equal(g.span, '7 to 13 Dec');
});

test('dateGroups order, empty groups and by', () => {
  const a = { id: 'a', recordedAt: D(2026, 12, 17, 9), uploadedAt: D(2026, 10, 1) };
  const b = { id: 'b', recordedAt: D(2026, 12, 17, 10), uploadedAt: D(2026, 10, 2) };
  const c = { id: 'c', uploadedAt: D(2025, 5, 5) };
  const ids = (gs) => gs.map((g) => g.rows.map((r) => r.record.id).join(''));
  const desc = dateGroups([a, c, b], { now });
  assert.deepEqual(desc.map((g) => g.key), ['today', 'year-2025']);
  assert.deepEqual(ids(desc), ['ba', 'c']);
  assert.deepEqual(ids(dateGroups([a, c, b], { now, order: 'asc' })), ['c', 'ab']);
  const up = dateGroups([a, c, b], { now, by: 'uploaded' });
  assert.deepEqual(up.map((g) => g.key), ['month-2026-10', 'year-2025']);
  assert.deepEqual(ids(up), ['ba', 'c']);
});

test('rowWhen formats', () => {
  const t = { hour: '2-digit', minute: '2-digit' };
  const d = D(2026, 12, 16, 14, 8);
  assert.equal(rowWhen(d, 'today'), d.toLocaleTimeString(undefined, t));
  assert.equal(rowWhen(d, 'this-week'), d.toLocaleString(undefined, { weekday: 'short', ...t }));
  const short = { weekday: 'short', day: 'numeric', month: 'short', ...t };
  assert.equal(rowWhen(d, 'month-2026-10'), d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
  assert.equal(rowWhen(d, 'last-week'), d.toLocaleString(undefined, { weekday: 'short', ...t }));
  assert.equal(rowWhen(d, 'year-2025'), d.toLocaleString(undefined, { ...short, year: 'numeric' }));
});

test('isoWeek', () => {
  assert.deepEqual(isoWeek(new Date(2024, 11, 31)), { year: 2025, week: 1 });
  assert.deepEqual(isoWeek(new Date(2026, 11, 7)), { year: 2026, week: 50 });
  assert.deepEqual(isoWeek(new Date(2027, 0, 3)), { year: 2026, week: 53 });
});

test('msToNextDay', () => {
  assert.equal(msToNextDay(new Date(2026, 11, 17, 23, 59, 0)), 60000);
});
