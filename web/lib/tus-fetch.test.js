import { test } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import { tusUpload, UploadError } from './tus-fetch.js';

const file = new File([new Uint8Array(25)], 'a.m4a', { type: 'audio/mp4', lastModified: 7 });
const reply = (status, headers = {}, type = 'basic') => ({ status, type, headers: new Headers(headers) });
const metadata = { filename: file.name, filetype: file.type };

// A fake tus server: records every request and answers like tusdotnet.
function server({ headStatus = 200, headOffset = 0, patchStatus = 204 } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, ...init });
    if (init.method === 'POST') return reply(201, { Location: '/api/uploads/u1' });
    if (init.method === 'HEAD') return reply(headStatus, { 'Upload-Offset': String(headOffset) });
    if (patchStatus !== 204) return reply(patchStatus);
    const end = Number(init.headers['Upload-Offset']) + init.body.size;
    return reply(204, { 'Upload-Offset': String(end), ...(end === 25 ? { 'X-Tatl-Recording': 'R1' } : {}) });
  };
  return { calls, fetchFn };
}

test('creates the upload, then PATCHes chunks whose offsets add up', async () => {
  const { calls, fetchFn } = server();
  const urls = [];
  const result = await tusUpload({ file, endpoint: '/api/uploads', metadata, fetchFn, chunkSize: 10, onUrl: (u) => urls.push(u) });
  assert.deepEqual(result, { recordingId: 'R1', uploadUrl: '/api/uploads/u1' });
  assert.deepEqual(urls, ['/api/uploads/u1']);
  assert.deepEqual(calls.map((c) => c.method), ['POST', 'PATCH', 'PATCH', 'PATCH']);
  assert.deepEqual(calls.slice(1).map((c) => c.headers['Upload-Offset']), ['0', '10', '20']);
  assert.equal(calls[0].headers['Upload-Length'], '25');
  assert.equal(calls[0].headers['Upload-Metadata'], `filename ${btoa('a.m4a')},filetype ${btoa('audio/mp4')}`);
  for (const c of calls) { assert.equal(c.redirect, 'manual'); assert.equal(c.headers['Tus-Resumable'], '1.0.0'); }
  assert.equal(calls[1].headers['Content-Type'], 'application/offset+octet-stream');
});

test('a stored upload URL gives HEAD and resumes at the returned offset', async () => {
  const { calls, fetchFn } = server({ headOffset: 20 });
  const result = await tusUpload({ file, endpoint: '/api/uploads', metadata, uploadUrl: '/api/uploads/u1', fetchFn, chunkSize: 10 });
  assert.equal(result.recordingId, 'R1');
  assert.deepEqual(calls.map((c) => `${c.method} ${c.headers?.['Upload-Offset'] ?? ''}`), ['HEAD ', 'PATCH 20']);
});

test('a HEAD 404 starts a new upload', async () => {
  const { calls, fetchFn } = server({ headStatus: 404 });
  await tusUpload({ file, endpoint: '/api/uploads', metadata, uploadUrl: '/gone', fetchFn });
  assert.deepEqual(calls.map((c) => c.method), ['HEAD', undefined, 'POST', 'PATCH']); // undefined: the result lookup finds no recording
});

test('a 5xx on a PATCH is retryable', async () => {
  const { fetchFn } = server({ patchStatus: 503 });
  await assert.rejects(tusUpload({ file, endpoint: '/e', metadata, fetchFn }), (e) => e instanceof UploadError && e.kind === 'retry');
});

test('a network error is retryable', async () => {
  const fetchFn = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(tusUpload({ file, endpoint: '/e', metadata, fetchFn }), (e) => e.kind === 'retry');
});

for (const res of [reply(302), reply(0, {}, 'opaqueredirect'), reply(401), reply(403)]) {
  test(`${res.type} ${res.status} means auth`, async () => {
    await assert.rejects(tusUpload({ file, endpoint: '/e', metadata, fetchFn: async () => res }), (e) => e.kind === 'auth');
  });
}

test('a 4xx refusal is fatal', async () => {
  await assert.rejects(tusUpload({ file, endpoint: '/e', metadata, fetchFn: async () => reply(413) }), (e) => e.kind === 'fatal');
});

test('a resume that finds the upload finished takes the recording id and sends no new upload', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(`${init.method ?? 'GET'} ${url}`);
    return url.startsWith('/api/upload-result/') ? { ok: true, json: async () => ({ id: 'R1' }) } : reply(404);
  };
  const sent = await tusUpload({ file: new File(['x'], 'a.m4a'), endpoint: '/api/uploads', metadata: {}, uploadUrl: 'https://h/api/uploads/abc', fetchFn });
  assert.equal(sent.recordingId, 'R1');
  assert.deepEqual(calls, ['HEAD https://h/api/uploads/abc', 'GET /api/upload-result/abc']);
});

test('onProgress gets the start offset first, then each chunk, and ends at the total', async () => {
  const { fetchFn } = server({ headOffset: 10 });
  const seen = [];
  await tusUpload({ file, endpoint: '/api/uploads', metadata, uploadUrl: '/api/uploads/u1', fetchFn, chunkSize: 10, onProgress: (sent, total) => seen.push([sent, total]) });
  assert.deepEqual(seen, [[10, 25], [20, 25], [25, 25]]);
});
