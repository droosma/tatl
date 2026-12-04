import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addToOutbox, pending, markUploaded, get, setMetadata } from './outbox.js';

test('adds, lists and marks files as uploaded', async () => {
  const file = new Blob(['abc']);
  const localId = await addToOutbox(file);
  assert.ok((await pending()).some((p) => p.localId === localId));

  await setMetadata(localId, { title: 'Kickoff' });
  await markUploaded(localId, 'rec-1');
  assert.ok((await pending()).some((p) => p.localId === localId), 'details still to send');
  assert.deepEqual(await get(localId), { localId, file: null, metadata: { title: 'Kickoff' }, recordingId: 'rec-1', createdAt: (await get(localId)).createdAt });

  await setMetadata(localId, null);
  assert.ok(!(await pending()).some((p) => p.localId === localId));
});
