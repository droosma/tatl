import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { uploadPending } from './upload.js';

const file = new File(['abc'], 'a.m4a', { type: 'audio/mp4', lastModified: 1 });

function setup(finish) {
  const marked = [];
  const outbox = { pending: async () => [{ localId: 'L1', file }], markUploaded: async (...a) => marked.push(a), get: async () => ({ file }) };
  class Upload {
    constructor(f, options) { this.options = options; }
    findPreviousUploads() { return Promise.resolve([]); }
    start() { finish(this.options); }
  }
  return { marked, outbox, tus: { Upload } };
}

test('success maps the local id to the recording id', async () => {
  const { marked, outbox, tus } = setup((o) => {
    assert.equal(o.endpoint, '/api/uploads');
    assert.equal(o.chunkSize, 5 * 1024 * 1024);
    assert.equal(o.storeFingerprintForResuming, true);
    o.onSuccess({ lastResponse: { getHeader: (n) => (n === 'X-Tatl-Recording' ? 'R1' : null) } });
  });
  await uploadPending({ tus, outbox });
  assert.deepEqual(marked, [['L1', 'R1']]);
});

test('an error keeps the item in the outbox', async () => {
  const { marked, outbox, tus } = setup((o) => o.onError(new Error('offline')));
  await uploadPending({ tus, outbox });
  assert.deepEqual(marked, []);
});

test('startSync registers one online listener across calls', async () => {
  const { startSync } = await import('./upload.js');
  const added = [];
  globalThis.addEventListener = (type) => added.push(type);
  const { outbox, tus } = setup(() => {});
  outbox.pending = async () => [];
  await startSync({ tus, outbox });
  await startSync({ tus, outbox });
  assert.deepEqual(added, ['online']);
});

for (const [confirmed, paths] of [[true, ['PATCH /api/recordings/R1', 'POST /api/recordings/R1/confirm']], [false, ['PATCH /api/recordings/R1']]]) {
  test(`after the upload, ${confirmed ? 'confirmed' : 'unconfirmed'} metadata sends ${paths.length} request(s)`, async () => {
    const { outbox, tus } = setup((o) => o.onSuccess({ lastResponse: { getHeader: () => 'R1' } }));
    outbox.get = async () => ({ file, metadata: { title: 'T', confirmed } });
    outbox.setMetadata = async () => {};
    const sent = [];
    globalThis.fetch = async (url, init) => { sent.push(`${init.method} ${url}`); return { ok: true }; };
    await uploadPending({ tus, outbox });
    assert.deepEqual(sent, paths);
  });
}

test('a stored upload url whose upload finished is marked uploaded without a new upload', async () => {
  const { marked, outbox, tus } = setup(() => assert.fail('must not upload again'));
  outbox.get = async () => ({ file, uploadUrl: 'https://h/api/uploads/abc' });
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ id: 'R1' }) });
  await uploadPending({ tus, outbox });
  assert.deepEqual(marked, [['L1', 'R1']]);
});

test('uploadLine counts the files and tells a running upload from a waiting one', async () => {
  const { uploadLine } = await import('./upload.js');
  assert.equal(uploadLine(0, true), '');
  assert.equal(uploadLine(1, true), 'Uploading 1 file. You can leave this page.');
  assert.equal(uploadLine(7, false), '7 files not uploaded yet. Tatl tries again when the connection returns.');
});
