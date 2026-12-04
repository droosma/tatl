import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncPending } from './sync.js';
import { UploadError } from './tus-fetch.js';

function setup(records, { upload, metadata = {} } = {}) {
  const log = [];
  const outbox = {
    pending: async () => records,
    markUploaded: async (id, rec) => log.push(`mark ${id} ${rec}`),
    get: async (id) => ({ metadata: metadata[id] ?? null }),
    setMetadata: async (id) => log.push(`clear ${id}`),
  };
  const api = { patch: async (id) => log.push(`patch ${id}`), confirm: async (id) => log.push(`confirm ${id}`) };
  upload ??= async ({ localId }) => { log.push(`upload ${localId}`); return { recordingId: `R-${localId}` }; };
  return { log, run: () => syncPending({ outbox, upload, api }) };
}
const rec = (localId, createdAt) => ({ localId, createdAt, file: {} });

test('records are sent oldest first, and success marks them uploaded', async () => {
  const { log, run } = setup([rec('B', 2), rec('A', 1)]);
  assert.deepEqual(await run(), { uploaded: 2, failed: 0, retry: false, auth: false });
  assert.deepEqual(log, ['upload A', 'mark A R-A', 'upload B', 'mark B R-B']);
});

test('confirmed metadata is sent as PATCH, then confirm, then cleared', async () => {
  const { log, run } = setup([rec('A', 1)], { metadata: { A: { title: 'T', confirmed: true } } });
  await run();
  assert.deepEqual(log, ['upload A', 'mark A R-A', 'patch R-A', 'confirm R-A', 'clear A']);
});

test('an uploaded record with details left sends only the details', async () => {
  const { log, run } = setup([{ localId: 'A', recordingId: 'R9', file: null }], { metadata: { A: { title: 'T' } } });
  assert.equal((await run()).uploaded, 0);
  assert.deepEqual(log, ['patch R9', 'clear A']);
});

test('a network error keeps the record and returns retry', async () => {
  const { log, run } = setup([rec('A', 1), rec('B', 2)], { upload: async () => { throw new TypeError('offline'); } });
  assert.deepEqual(await run(), { uploaded: 0, failed: 0, retry: true, auth: false });
  assert.deepEqual(log, []);
});

test('401 stops the run', async () => {
  const { log, run } = setup([rec('A', 1), rec('B', 2)], { upload: async () => { throw new UploadError('auth', '401'); } });
  assert.deepEqual(await run(), { uploaded: 0, failed: 0, retry: false, auth: true });
  assert.deepEqual(log, []);
});

test('a refused file counts as failed and the next one goes on', async () => {
  let n = 0;
  const { run } = setup([rec('A', 1), rec('B', 2)], { upload: async ({ localId }) => { if (n++ === 0) throw new UploadError('fatal', '413'); return { recordingId: localId }; } });
  assert.deepEqual(await run(), { uploaded: 1, failed: 1, retry: false, auth: false });
});

test('a file another uploader holds is skipped', async () => {
  const { log, run } = setup([rec('A', 1)], { upload: async () => null });
  assert.deepEqual(await run(), { uploaded: 0, failed: 0, retry: false, auth: false });
  assert.deepEqual(log, []);
});
