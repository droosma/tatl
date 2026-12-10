import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_QUERY, applyQuery, facets, fromInput, inPeriod, parsePeriod, periodLabel, toInputValue, isEmpty, needsOrder, nextInState, nextNeeds, parseQuery, statusGroup, toSearch } from './list-filter.js';

const q = (o) => ({ ...EMPTY_QUERY, ...o });
const titles = (rs) => rs.map((r) => r.title);

test('statusGroup maps states to groups', () => {
  assert.equal(statusGroup('AwaitingSpeakers'), 'needs');
  assert.equal(statusGroup('BlockedQuota'), 'needs');
  for (const s of ['Writing', 'Summarizing', 'Nope']) assert.equal(statusGroup(s), 'working');
  assert.equal(statusGroup('Done'), 'done');
  assert.equal(statusGroup('Failed'), 'failed');
});

test('tags filter needs every chosen tag', () => {
  const rs = [{ title: 'one', tags: ['a', 'b'] }, { title: 'two', tags: ['a'] }];
  assert.deepEqual(titles(applyQuery(rs, q({ tags: ['a', 'b'] }))), ['one']);
});

test('attendees match without case', () => {
  const rs = [{ title: 'one', attendees: ['Ann'] }, { title: 'two', attendees: ['Bob'] }];
  assert.deepEqual(titles(applyQuery(rs, q({ attendees: ['ann'] }))), ['one']);
});

test('status filter keeps the chosen groups', () => {
  const rs = ['Done', 'Failed', 'Writing', 'BlockedAuth'].map((state) => ({ title: state, state }));
  assert.deepEqual(titles(applyQuery(rs, q({ status: ['done', 'failed'] }))).sort(), ['Done', 'Failed']);
});

test('sort title ignores case', () => {
  const rs = [{ title: 'b' }, { title: 'A' }, { title: 'c' }];
  assert.deepEqual(titles(applyQuery(rs, q({ sort: 'title' }))), ['A', 'b', 'c']);
});

test('sort recorded falls back to uploadedAt and does not change the input', () => {
  const rs = [
    { title: 'old', recordedAt: '2026-01-01T00:00:00Z', uploadedAt: '2026-03-01T00:00:00Z' },
    { title: 'none', recordedAt: null, uploadedAt: '2026-02-01T00:00:00Z' },
    { title: 'new', recordedAt: '2026-04-01T00:00:00Z', uploadedAt: '2026-04-02T00:00:00Z' },
  ];
  const copy = [...rs];
  assert.deepEqual(titles(applyQuery(rs, q({ sort: 'recorded' }))), ['new', 'none', 'old']);
  assert.deepEqual(titles(applyQuery(rs, q({ sort: 'recorded-asc' }))), ['old', 'none', 'new']);
  assert.deepEqual(titles(applyQuery(rs, q({ sort: 'uploaded' }))), ['new', 'old', 'none']);
  assert.deepEqual(rs, copy);
});

test('query round trip drops unknown values', () => {
  assert.equal(toSearch(parseQuery('?tag=x&sort=title&bogus=1')), '?tag=x&sort=title');
  assert.equal(toSearch(parseQuery('?status=needs&status=nope&sort=bad&attendee=Ann')), '?status=needs&attendee=Ann');
  assert.equal(toSearch(EMPTY_QUERY), '');
  assert.deepEqual(parseQuery(''), EMPTY_QUERY);
});

test('isEmpty', () => {
  assert.equal(isEmpty(EMPTY_QUERY), true);
  assert.equal(isEmpty(q({ sort: 'title' })), false);
  assert.equal(isEmpty(q({ tags: ['a'] })), false);
});

test('facets merge attendees, count per record and sort', () => {
  const rs = [
    { attendees: ['Ann'], tags: ['b', 'a'] },
    { attendees: ['ann', 'ANN'], tags: ['a'] },
    { attendees: ['ann', 'Bob'], tags: ['c'] },
  ];
  const f = facets(rs);
  assert.deepEqual(f.attendees, [{ value: 'ann', count: 3 }, { value: 'Bob', count: 1 }]);
  assert.deepEqual(f.tags, [{ value: 'a', count: 2 }, { value: 'b', count: 1 }, { value: 'c', count: 1 }]);
  assert.deepEqual(facets([{ attendees: ['Ann'] }, { attendees: ['ann'] }, { attendees: ['ann'] }]).attendees, [{ value: 'ann', count: 3 }]);
});

test('needsOrder lists needs-you ids newest first and ignores other states', () => {
  const records = [
    { id: 'old', state: 'AwaitingType', uploadedAt: '2026-12-01T10:00:00Z' },
    { id: 'done', state: 'Done', uploadedAt: '2026-12-09T10:00:00Z' },
    { id: 'new', state: 'BlockedAuth', uploadedAt: '2026-12-01T10:00:00Z', recordedAt: '2026-12-05T10:00:00Z' },
    { id: 'mid', state: 'AwaitingAnswers', uploadedAt: '2026-12-03T10:00:00Z' },
  ];
  assert.deepEqual(needsOrder(records), ['new', 'mid', 'old']);
});

test('nextNeeds cycles and falls back to the first', () => {
  const order = ['a', 'b', 'c'];
  assert.deepEqual(nextNeeds(order, null), { id: 'a', position: 1, total: 3 });
  assert.deepEqual(nextNeeds(order, 'a'), { id: 'b', position: 2, total: 3 });
  assert.deepEqual(nextNeeds(order, 'c'), { id: 'a', position: 1, total: 3 });
  assert.deepEqual(nextNeeds(order, 'gone'), { id: 'a', position: 1, total: 3 });
  assert.equal(nextNeeds([], 'a'), null);
});

test('parseQuery reads a day, week or month period and drops bad values', () => {
  assert.deepEqual(parseQuery('?period=2026-w50').period, { kind: 'week', value: '2026-w50' });
  assert.deepEqual(parseQuery('?period=2026-m12').period, { kind: 'month', value: '2026-m12' });
  assert.deepEqual(parseQuery('?period=2026-12-17').period, { kind: 'day', value: '2026-12-17' });
  for (const bad of ['2026-w54', '2026-w00', '2025-w53', '2026-m13', '2026-m00', '2026-02-31', 'abc', '']) {
    assert.equal(parsePeriod(bad), null, bad);
  }
  assert.deepEqual(parsePeriod('2020-w53'), { kind: 'week', value: '2020-w53' });
});

test('toSearch round-trips a period and isEmpty sees it', () => {
  for (const v of ['2026-12-17', '2026-w50', '2026-m12']) {
    const query = q({ period: parsePeriod(v), tags: ['a'] });
    assert.equal(toSearch(query), `?tag=a&period=${v}`);
    assert.deepEqual(parseQuery(toSearch(query)), query);
    assert.equal(isEmpty(query), false);
  }
});

test('inPeriod uses the local ISO week, day and month', () => {
  const week = parsePeriod('2026-w50');
  assert.equal(inPeriod(new Date(2026, 11, 13, 23, 59), week), true);
  assert.equal(inPeriod(new Date(2026, 11, 14, 0, 0), week), false);
  assert.equal(inPeriod(new Date(2024, 11, 31), parsePeriod('2025-w01')), true);
  const month = parsePeriod('2026-m12');
  assert.equal(inPeriod(new Date(2026, 11, 1), month) && inPeriod(new Date(2026, 11, 31, 23, 59), month), true);
  assert.equal(inPeriod(new Date(2026, 10, 30, 23, 59), month), false);
  assert.equal(inPeriod(new Date(2026, 11, 17, 8), parsePeriod('2026-12-17')), true);
});

test('applyQuery with a period uses uploadedAt when sorted by upload', () => {
  const rs = [{ title: 'a', recordedAt: new Date(2026, 11, 8).toISOString(), uploadedAt: new Date(2026, 11, 20).toISOString() }];
  const period = parsePeriod('2026-w50');
  assert.equal(applyQuery(rs, q({ period })).length, 1);
  assert.equal(applyQuery(rs, q({ period, sort: 'uploaded' })).length, 0);
});

test('periodLabel, fromInput and toInputValue', () => {
  assert.equal(periodLabel(parsePeriod('2026-w50')), `Week 50 · 7 to 13 ${new Date(2026, 11, 7).toLocaleDateString(undefined, { month: 'short' })}`);
  assert.match(periodLabel(parsePeriod('2026-m12')), /2026/);
  assert.deepEqual(fromInput('week', '2026-W50'), { kind: 'week', value: '2026-w50' });
  assert.deepEqual(fromInput('month', '2026-12'), { kind: 'month', value: '2026-m12' });
  assert.equal(fromInput('week', '2026-W5'), null);
  assert.equal(toInputValue(parsePeriod('2026-w50')), '2026-W50');
  assert.equal(toInputValue(parsePeriod('2026-m12')), '2026-12');
});

test('sort compares instants, not ISO text, so offsets do not reorder rows', () => {
  const rs = [
    { title: 'later', recordedAt: '2026-12-05T10:00:00Z', uploadedAt: '2026-12-05T10:00:00Z' },
    { title: 'earlier', recordedAt: '2026-12-05T11:00:00+02:00', uploadedAt: '2026-12-05T11:00:00+02:00' },
  ];
  assert.deepEqual(titles(applyQuery(rs, q({ sort: 'recorded' }))), ['later', 'earlier']);
  assert.deepEqual(needsOrder(rs.map((r) => ({ ...r, state: 'BlockedAuth', id: r.title }))), ['later', 'earlier']);
});

test('nextInState picks the newest other recording that waits for the same task', () => {
  const records = [
    { id: 'cur', state: 'AwaitingSpeakers', uploadedAt: '2026-12-09T10:00:00Z' },
    { id: 'ans', state: 'AwaitingAnswers', uploadedAt: '2026-12-08T10:00:00Z' },
    { id: 'old', state: 'AwaitingSpeakers', uploadedAt: '2026-12-01T10:00:00Z' },
    { id: 'new', state: 'AwaitingSpeakers', uploadedAt: '2026-12-05T10:00:00Z' },
  ];
  assert.equal(nextInState(records, 'AwaitingSpeakers', 'cur'), 'new');
  assert.equal(nextInState(records, 'AwaitingAnswers', 'ans'), null);
});
