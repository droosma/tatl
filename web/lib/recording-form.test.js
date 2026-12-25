import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPayload, toForm, fieldErrors, localeChoices, LOCALE_OPTIONS, typeChoices } from './recording-form.js';

test('toPayload trims and splits attendees and tags', () => {
  const p = toPayload({ recordedAt: '2026-10-22T14:08', title: '  Oplevering Kozijnen ', attendees: ['Jan', 'Piet'], tags: ['vertimart', 'kozijnen'], locales: ' nl-NL ' });
  assert.equal(p.title, 'Oplevering Kozijnen');
  assert.deepEqual(p.attendees, ['Jan', 'Piet']);
  assert.deepEqual(p.tags, ['vertimart', 'kozijnen']);
  assert.equal(p.locales, 'nl-NL');
  assert.equal(new Date(p.recordedAt).getTime(), new Date('2026-10-22T14:08').getTime());
});

test('toPayload sends an empty list for empty inputs', () => {
  const p = toPayload({ recordedAt: '', title: 'x', attendees: [], tags: [], locales: 'nl-NL' });
  assert.deepEqual(p.attendees, []);
  assert.deepEqual(p.tags, []);
  assert.equal(p.recordedAt, null);
  assert.equal(p.clearRecordedAt, true);
});

test('toForm and toPayload round-trip', () => {
  const rec = { recordedAt: '2026-10-22T14:08:22+02:00', title: 'T', attendees: ['A', 'B'], tags: ['x'], locales: 'nl-NL,en-US' };
  const form = toForm(rec);
  assert.deepEqual(form.attendees, ['A', 'B']);
  assert.deepEqual(toPayload(form).attendees, ['A', 'B']);
  assert.equal(new Date(toPayload(form).recordedAt).getTime(), new Date('2026-10-22T14:08:00+02:00').getTime()); // the field has no seconds
});

test('fieldErrors maps a ValidationProblem to one message per lower-case field', () => {
  assert.deepEqual(fieldErrors({ errors: { title: ['bad'], tags: ['a', 'b'] } }), { title: 'bad', tags: 'a b' });
  assert.deepEqual(fieldErrors(null), {});
});

test('toForm gives a time without seconds and toPayload normalizes locales', () => {
  const rec = { recordedAt: '2026-10-22T14:08:22+02:00', title: 'T', attendees: [], tags: [], locales: 'nl-NL,en-US' };
  assert.match(toForm(rec).recordedAt, /T\d\d:\d\d$/);
  const p = toPayload({ ...toForm(rec), locales: 'nl-NL, en-US' });
  assert.equal(p.locales, 'nl-NL,en-US');
  assert.equal(p.clearRecordedAt, false);
});

test('localeChoices selects a known option after normalizing', () => {
  const c = localeChoices('nl-NL, en-US');
  assert.equal(c.value, 'nl-NL,en-US');
  assert.equal(c.options, LOCALE_OPTIONS);
  assert.equal(localeChoices(undefined).value, 'nl-NL,en-US');
});

test('localeChoices adds an unknown value as an extra option and toPayload keeps it', () => {
  const c = localeChoices('en-US,de-DE');
  assert.deepEqual(c.options.at(-1), { value: 'en-US,de-DE', text: 'en-US,de-DE' });
  assert.equal(c.options.length, LOCALE_OPTIONS.length + 1);
  assert.equal(toPayload({ recordedAt: '', title: 'x', attendees: [], tags: [], locales: c.value }).locales, 'en-US,de-DE');
});

test('an empty type clears the type and a chosen type sends typeId', () => {
  const base = { recordedAt: '', title: 'x', attendees: [], tags: [], locales: 'nl-NL' };
  assert.equal(toPayload({ ...base, type: '' }).clearTypeId, true);
  assert.equal(toPayload({ ...base, type: '' }).typeId, undefined);
  const p = toPayload({ ...base, type: 'T1' });
  assert.equal(p.typeId, 'T1');
  assert.equal(p.clearTypeId, false);
});

test('typeChoices starts with Choose later and shows a deleted current type', () => {
  const types = [{ id: 'T1', name: 'Meeting' }];
  assert.deepEqual(typeChoices(types, 'T1'), { options: [{ value: '', text: 'Choose later' }, { value: 'T1', text: 'Meeting' }], value: 'T1' });
  assert.equal(typeChoices(types, undefined).value, '');
  assert.deepEqual(typeChoices(types, 'GONE').options.at(-1), { value: 'GONE', text: '(deleted)' });
});

test('typeChoices selects the only type on the add page only', () => {
  const one = [{ id: 'T1', name: 'Meeting' }];
  const two = [...one, { id: 'T2', name: 'Notes' }];
  assert.equal(typeChoices(one, undefined, true).value, 'T1');
  assert.equal(typeChoices(two, undefined, true).value, '');
  assert.equal(typeChoices(one, undefined).value, '');
});
