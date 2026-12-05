import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_QUERY, applyQuery, facets, isEmpty, needsOrder, nextNeeds, parseQuery, statusGroup, toSearch } from './list-filter.js';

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
