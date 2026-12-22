import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncPending, uploadMetadata } from './sync.js';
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
  return { log, run: (concurrency) => syncPending({ outbox, upload, api, concurrency }) };
}
const rec = (localId, createdAt) => ({ localId, createdAt, file: {} });

test('records are sent oldest first, and success marks them uploaded', async () => {
  const { log, run } = setup([rec('B', 2), rec('A', 1)]);
  assert.deepEqual(await run(1), { uploaded: 2, failed: 0, retry: false, auth: false });
  assert.deepEqual(log, ['upload A', 'mark A R-A', 'upload B', 'mark B R-B']);
});

test('confirmed metadata is sent as PATCH, then confirm, then cleared', async () => {
  const { log, run } = setup([rec('A', 1)], { metadata: { A: { title: 'T', confirmed: true } } });
  await run();
  assert.deepEqual(log, ['upload A', 'mark A R-A', 'patch R-A', 'confirm R-A', 'clear A']);
});

test('a Save with no field filled in still sends the confirm', async () => {
  const { log, run } = setup([rec('A', 1)], { metadata: { A: { confirmed: true } } });
  await run();
  assert.ok(log.includes('confirm R-A'));
  assert.ok(!log.includes('patch R-A'));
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

test('at most 3 uploads run at once, all finish, and metadata sends once per record', async () => {
  let live = 0, max = 0;
  const upload = async ({ localId }) => {
    max = Math.max(max, ++live);
    await new Promise((r) => setTimeout(r, 20));
    live--;
    return { recordingId: `R-${localId}` };
  };
  const ids = ['A', 'B', 'C', 'D', 'E'];
  const { log, run } = setup(ids.map((id, i) => rec(id, i)), { upload, metadata: Object.fromEntries(ids.map((id) => [id, { title: 'T' }])) });
  assert.deepEqual(await run(), { uploaded: 5, failed: 0, retry: false, auth: false });
  assert.equal(max, 3);
  assert.equal(log.filter((l) => l.startsWith('patch')).length, 5);
});

test('one failing upload does not stop the other four', async () => {
  const upload = async ({ localId }) => {
    await new Promise((r) => setTimeout(r, 5));
    if (localId === 'C') throw new TypeError('offline');
    return { recordingId: localId };
  };
  const { run } = setup(['A', 'B', 'C', 'D', 'E'].map((id, i) => rec(id, i)), { upload });
  assert.deepEqual(await run(), { uploaded: 4, failed: 0, retry: true, auth: false });
});

test('the upload metadata names the source: share from the share sheet, file otherwise', async () => {
  const file = { name: 'a.m4a', type: 'audio/mp4', lastModified: 1 };
  assert.equal((await uploadMetadata({ file, source: 'share' })).source, 'share');
  assert.equal((await uploadMetadata({ file, source: 'file' })).source, 'file');
  assert.equal((await uploadMetadata({ file })).source, 'file');
});
