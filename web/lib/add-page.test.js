import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import * as outbox from './outbox.js';
import { save, defaultTitle } from './add-page.js';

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
