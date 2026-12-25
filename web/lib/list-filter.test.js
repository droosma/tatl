import { formatSpan } from './status.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_QUERY, applyQuery, facets, fromInput, inPeriod, parsePeriod, periodLabel, toInputValue, needsOrder, calmLine, parseQuery, statusGroup, toSearch } from './list-filter.js';

const q = (o) => ({ ...EMPTY_QUERY, ...o });
const titles = (rs) => rs.map((r) => r.title);

test('statusGroup maps records to groups', () => {
  const g = (state, processedAt) => statusGroup({ state, processedAt });
  assert.equal(g('AwaitingSpeakers'), 'needs');
  assert.equal(g('BlockedAuth'), 'needs');
  assert.equal(g('BlockedQuota'), 'paused');
  for (const s of ['Writing', 'Summarizing', 'Nope']) assert.equal(g(s), 'working');
  assert.equal(g('Done'), 'done');
  assert.equal(g('Done', '2026-12-17T10:00:00Z'), 'processed');
  assert.equal(g('Failed'), 'failed');
  assert.equal(g('Failed', '2026-12-17T10:00:00Z'), 'failed');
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

test('filter Done hides processed rows and Processed shows only those', () => {
  const rs = [{ title: 'new', state: 'Done' }, { title: 'used', state: 'Done', processedAt: '2026-12-17T10:00:00Z' }];
  assert.deepEqual(titles(applyQuery(rs, q({ status: ['done'] }))), ['new']);
  assert.deepEqual(titles(applyQuery(rs, q({ status: ['processed'] }))), ['used']);
  assert.deepEqual(parseQuery('?status=processed').status, ['processed']);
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

test('parseQuery reads a day, week or month period and drops bad values', () => {
  assert.deepEqual(parseQuery('?period=2026-w50').period, { kind: 'week', value: '2026-w50' });
  assert.deepEqual(parseQuery('?period=2026-m12').period, { kind: 'month', value: '2026-m12' });
  assert.deepEqual(parseQuery('?period=2026-12-17').period, { kind: 'day', value: '2026-12-17' });
  for (const bad of ['2026-w54', '2026-w00', '2025-w53', '2026-m13', '2026-m00', '2026-02-31', 'abc', '']) {
    assert.equal(parsePeriod(bad), null, bad);
  }
  assert.deepEqual(parsePeriod('2020-w53'), { kind: 'week', value: '2020-w53' });
});

test('toSearch round-trips a period', () => {
  for (const v of ['2026-12-17', '2026-w50', '2026-m12']) {
    const query = q({ period: parsePeriod(v), tags: ['a'] });
    assert.equal(toSearch(query), `?tag=a&period=${v}`);
    assert.deepEqual(parseQuery(toSearch(query)), query);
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
  const now = new Date(2026, 11, 17);
  assert.equal(periodLabel(parsePeriod('2026-w50'), now), `Week 50 · ${formatSpan(new Date(2026, 11, 7), new Date(2026, 11, 13), { now })}`);
  assert.doesNotMatch(periodLabel(parsePeriod('2026-m12'), now), /2026/);
  assert.match(periodLabel(parsePeriod('2025-m12'), now), /2025/);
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

const mix = ['Done', 'Failed', 'Writing', 'BlockedAuth'].map((state) => ({ title: state, state })).concat({ title: 'used', state: 'Done', processedAt: '2026-12-17T10:00:00Z' });

test('no status means Open: processed rows hide, failed rows stay', () => {
  assert.deepEqual(titles(applyQuery(mix, q({}))).sort(), ['BlockedAuth', 'Done', 'Failed', 'Writing']);
  assert.deepEqual(titles(applyQuery(mix, q({ status: ['open'] }))).sort(), titles(applyQuery(mix, q({}))).sort());
});

test('the All pill shows every row; an old status link gives the rows it gave before', () => {
  assert.equal(applyQuery(mix, q({ status: ['all'] })).length, 5);
  assert.deepEqual(titles(applyQuery(mix, parseQuery('?status=processed'))), ['used']);
  assert.deepEqual(titles(applyQuery(mix, parseQuery('?status=needs&status=failed'))).sort(), ['BlockedAuth', 'Failed']);
});

test('text matches title, attendee and tag without case or accents, and works with the pills', () => {
  const rs = [
    { title: 'Café plan', state: 'Done' },
    { title: 'two', state: 'Done', attendees: ['Zoë Jansen'] },
    { title: 'three', state: 'Done', tags: ['Vertimart'] },
    { title: 'cafe done', state: 'Done', processedAt: '2026-12-17T10:00:00Z' },
  ];
  assert.deepEqual(titles(applyQuery(rs, q({ text: 'CAFE' }))), ['Café plan']);
  assert.deepEqual(titles(applyQuery(rs, q({ text: 'zoe' }))), ['two']);
  assert.deepEqual(titles(applyQuery(rs, q({ text: 'vertimart' }))), ['three']);
  assert.deepEqual(titles(applyQuery(rs, q({ text: 'cafe', status: ['all'] }))).sort(), ['Café plan', 'cafe done']);
});

test('the text round-trips through q and round-trips', () => {
  assert.equal(toSearch(q({ text: 'ann' })), '?q=ann');
  assert.equal(parseQuery('?q=%20ann%20').text, 'ann');
});

test('a list with each state: the count, the order and the groups', () => {
  const states = ['Uploading', 'Uploaded', 'Queued', 'Converting', 'Transcribing', 'Correcting', 'AwaitingSpeakers', 'Writing', 'AwaitingAnswers', 'AwaitingType', 'AwaitingDetails', 'Finalizing', 'Done', 'Failed', 'BlockedAuth', 'BlockedQuota'];
  const records = states.map((state, i) => ({ id: state, title: state, state, uploadedAt: new Date(Date.UTC(2026, 11, 1, 10, i)).toISOString() }));
  assert.deepEqual(needsOrder(records), ['BlockedAuth', 'AwaitingDetails', 'AwaitingType', 'AwaitingAnswers', 'AwaitingSpeakers']);
  const of = (status) => titles(applyQuery(records, q({ status: [status] }))).sort();
  assert.deepEqual(of('paused'), ['BlockedQuota']);
  assert.deepEqual(of('failed'), ['Failed']);
  assert.deepEqual(of('done'), ['Done']);
  assert.equal(of('needs').length, 5);
  assert.equal(of('working').length, 8);
  assert.equal(of('open').length, states.length);
  assert.equal(toSearch(parseQuery('?status=paused')), '?status=paused');
});

test('calmLine names one failed recording, or counts several', () => {
  const failed = (id) => ({ id, state: 'Failed' });
  assert.deepEqual(calmLine([{ id: 'p', state: 'BlockedQuota' }, { id: 'd', state: 'Done' }]), { text: '', stuck: null });
  assert.deepEqual(calmLine([failed('a'), { id: 'd', state: 'Done' }]), { text: 'One recording is stuck.', stuck: 'a' });
  assert.deepEqual(calmLine([failed('a'), failed('b')]), { text: '2 recordings are stuck.', stuck: null });
});
