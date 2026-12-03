import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPayload, toForm, fieldErrors } from './recording-form.js';

test('toPayload trims and splits attendees and tags', () => {
  const p = toPayload({ recordedAt: '2026-10-22T14:08', title: '  Oplevering Kozijnen ', attendees: ' Jan ,Piet,, ', tags: ' Vertimart, Kozijnen ,', locales: ' nl-NL ' });
  assert.equal(p.title, 'Oplevering Kozijnen');
  assert.deepEqual(p.attendees, ['Jan', 'Piet']);
  assert.deepEqual(p.tags, ['vertimart', 'kozijnen']);
  assert.equal(p.locales, 'nl-NL');
  assert.equal(new Date(p.recordedAt).getTime(), new Date('2026-10-22T14:08').getTime());
});

test('toPayload sends an empty list for empty inputs', () => {
  const p = toPayload({ recordedAt: '', title: 'x', attendees: '', tags: '  ', locales: 'nl-NL' });
  assert.deepEqual(p.attendees, []);
  assert.deepEqual(p.tags, []);
  assert.equal(p.recordedAt, null);
  assert.equal(p.clearRecordedAt, true);
});

test('toForm and toPayload round-trip', () => {
  const rec = { recordedAt: '2026-10-22T14:08:22+02:00', title: 'T', attendees: ['A', 'B'], tags: ['x'], locales: 'nl-NL,en-US' };
  const form = toForm(rec);
  assert.equal(form.attendees, 'A, B');
  assert.deepEqual(toPayload(form).attendees, ['A', 'B']);
  assert.equal(new Date(toPayload(form).recordedAt).getTime(), new Date('2026-10-22T14:08:00+02:00').getTime());
});

test('fieldErrors maps a ValidationProblem to one message per lower-case field', () => {
  assert.deepEqual(fieldErrors({ errors: { title: ['bad'], tags: ['a', 'b'] } }), { title: 'bad', tags: 'a b' });
  assert.deepEqual(fieldErrors(null), {});
});

test('toForm keeps seconds and toPayload normalizes locales', () => {
  const rec = { recordedAt: '2026-10-22T14:08:22+02:00', title: 'T', attendees: [], tags: [], locales: 'nl-NL,en-US' };
  assert.match(toForm(rec).recordedAt, /T\d\d:\d\d:22$/);
  const p = toPayload({ ...toForm(rec), locales: 'nl-NL, en-US' });
  assert.equal(p.locales, 'nl-NL,en-US');
  assert.equal(p.clearRecordedAt, false);
});
