import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import * as outbox from './outbox.js';
import { save, defaultTitle, parseLocalIds, cardModel } from './add-page.js';

const values = { title: ' Weekly ', attendees: ['Ann', 'Bob'], tags: ['plan'], locales: 'nl-NL' };
const fakes = () => {
  const calls = [];
  const api = { patch: async (...a) => calls.push(['patch', ...a]), confirm: async (...a) => calls.push(['confirm', ...a]) };
  const nav = (url) => calls.push(['nav', url]);
  return { calls, api, nav };
};

test('the title default is the file name without extension', () => {
  assert.equal(defaultTitle('Weekly 2026-12-01.m4a'), 'Weekly 2026-12-01');
  assert.equal(defaultTitle('noext'), 'noext');
});

test('Save before the upload is done keeps confirmed metadata and calls no API', async () => {
  const localId = await outbox.addToOutbox(new File(['a'], 'a.m4a'));
  const { calls, api, nav } = fakes();
  await save(values, { localId, outbox, api, nav });
  const rec = await outbox.get(localId);
  assert.equal(rec.metadata.confirmed, true);
  assert.equal(rec.metadata.title, 'Weekly');
  assert.deepEqual(calls, [['nav', `/recording.html?local=${localId}`]]);
});

test('Save after the upload sends PATCH, then confirm', async () => {
  const localId = await outbox.addToOutbox(new File(['a'], 'a.m4a'));
  await outbox.markUploaded(localId, 'R1');
  const { calls, api, nav } = fakes();
  await save(values, { localId, outbox, api, nav });
  assert.deepEqual(calls.map((c) => c[0]), ['patch', 'confirm', 'nav']);
  assert.deepEqual(calls[0][2].attendees, ['Ann', 'Bob']);
  assert.equal(calls[2][1], '/recording.html?id=R1');
});

test('parseLocalIds reads one id, three ids, and drops empty and junk parts', () => {
  assert.deepEqual(parseLocalIds('?local=a'), ['a']);
  assert.deepEqual(parseLocalIds('?local=a,b,c'), ['a', 'b', 'c']);
  assert.deepEqual(parseLocalIds(''), []);
  assert.deepEqual(parseLocalIds('?local='), []);
  assert.deepEqual(parseLocalIds('?local=a,,b,a,<x>'), ['a', 'b']);
});

test('cardModel shows the badge only for several files', () => {
  const record = { file: { name: 'meeting.m4a', size: 2097152, lastModified: 0 } };
  assert.equal(cardModel(record, 0, 1).badge, '');
  assert.equal(cardModel(record, 0, 3).badge, '1 of 3');
  assert.equal(cardModel(record, 2, 3).badge, '3 of 3');
  assert.equal(cardModel(record, 0, 3).title, 'meeting.m4a');
  assert.equal(cardModel(record, 0, 3).size, '2.0 MB');
  assert.equal(cardModel({ file: { name: 'x', size: 1 } }, 0, 1).recorded, '');
});

test('cardModel maps the upload state', () => {
  const record = { file: { name: 'a.m4a', size: 10 } };
  assert.equal(cardModel(record, 0, 2).state, 'waiting');
  assert.deepEqual([cardModel(record, 0, 2, { percent: 45 }).state, cardModel(record, 0, 2, { percent: 45 }).percent], ['uploading', 45]);
  assert.equal(cardModel({ file: null, recordingId: 'R1' }, 0, 2).state, 'uploaded');
  assert.equal(cardModel({ file: null, recordingId: 'R1' }, 0, 2).percent, 100);
  assert.equal(cardModel(record, 0, 2, { failed: true }).state, 'failed');
});
