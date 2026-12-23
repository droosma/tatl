import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutFile, discardUpload } from './discard.js';
import { addToOutbox, all, get, setJoin, setMetadata, setUploadUrl, markUploaded, discard } from './outbox.js';
import { barModel, settle } from './upload-bar.js';
import { uploadPending, stopUpload } from './upload.js';

const file = (name) => Object.assign(new Blob(['abc']), { name });
const add = (name) => addToOutbox(file(name));
const clear = async () => { for (const r of await all()) await discard(r.localId, () => ({ put: [] })); };

async function joined(n, metadata = { title: 'One', confirmed: true }) {
  await clear();
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(await add(`${i + 1}.m4a`));
  for (const [i, id] of ids.entries()) await setJoin(id, { lead: ids[0], part: i + 1 });
  if (metadata) await setMetadata(ids[0], { ...metadata, order: ids.map((_, i) => i + 1) });
  return ids;
}

for (const state of ['waiting', 'failed', 'uploading']) {
  test(`removing a ${state} file deletes its record, and a late write does not bring it back`, async () => {
    await clear();
    const id = await add('a.m4a');
    if (state !== 'waiting') await setUploadUrl(id, '/api/uploads/x');
    assert.equal(await discardUpload(id, await import('./outbox.js')), true);
    await setUploadUrl(id, '/api/uploads/y');
    await markUploaded(id, 'rec');
    assert.equal(await get(id), undefined);
  });
}

test('an uploaded file is not removed', () => {
  assert.equal(withoutFile([{ localId: 'a', file: null, recordingId: 'r' }], 'a'), null);
  assert.equal(withoutFile([], 'a'), null);
});

test('removing the lead makes the lowest part the lead, with the details and the order', async () => {
  const [a, b, c] = await joined(3);
  await discardUpload(a, await import('./outbox.js'));
  assert.deepEqual((await get(b)).join, { lead: b, part: 1 });
  assert.deepEqual((await get(c)).join, { lead: b, part: 3 });
  assert.deepEqual((await get(b)).metadata, { title: 'One', confirmed: true, order: [1, 3] });
  assert.ok((await all()).every((r) => r.join.lead !== a));
});

test('removing the lead of two leaves a normal recording with the details', async () => {
  const [a, b] = await joined(2);
  await discardUpload(a, await import('./outbox.js'));
  assert.equal((await get(b)).join, null);
  assert.deepEqual((await get(b)).metadata, { title: 'One', confirmed: true });
});

test('removing a later part takes it out of the order', async () => {
  const [a, , c] = await joined(3);
  const b = (await all()).find((r) => r.join.part === 2).localId;
  await discardUpload(b, await import('./outbox.js'));
  assert.deepEqual((await get(a)).metadata.order, [1, 3]);
  assert.deepEqual((await get(c)).join, { lead: a, part: 3 });
});

test('removing the only other part restarts the lead as a normal upload', async () => {
  const [a, b] = await joined(2, null);
  const change = withoutFile(await all(), b);
  assert.deepEqual(change.restart, [a]);
  assert.equal(change.put[0].join, null);
  assert.equal(change.put[0].uploadUrl, null);
});

test('an uploaded lead keeps the join and sends an order without the removed part', async () => {
  const [a, b] = await joined(2, null);
  await markUploaded(a, 'rec-1');
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push([init.method, url, init.body]); return { ok: true }; };
  await discardUpload(b, await import('./outbox.js'));
  assert.deepEqual(sent, [['PUT', '/api/recordings/rec-1/parts', '{"parts":[1]}']]);
});

test('the upload of a removed file stops, and it does not start again', async () => {
  await clear();
  const id = await add('a.m4a');
  const outbox = await import('./outbox.js');
  let aborted = 0, started;
  const running = new Promise((r) => { started = r; });
  class Upload {
    findPreviousUploads() { return Promise.resolve([]); }
    start() { started(); }
    abort() { aborted++; return Promise.resolve(); }
  }
  // IndexedDB gives back a plain copy of the blob; the uploader only hands it to tus.
  const done = uploadPending({ tus: { Upload }, outbox: { ...outbox, pending: async () => [{ localId: id, file: { name: 'a.m4a', type: '' } }], get: async (i) => { const r = await outbox.get(i); return r && { ...r, file: { name: 'a.m4a' } }; } } });
  await running;
  await discardUpload(id, outbox);
  await done;
  assert.equal(aborted, 1);
  stopUpload(id); // nothing left to stop
  assert.equal(aborted, 1);
});

// The last upload answer was lost: the record still has its file.
const lost = async (id) => { await setUploadUrl(id, 'https://old.example/api/uploads/abc'); return import('./outbox.js'); };

test('a single file that the server has is marked uploaded, not removed', async () => {
  await clear();
  const id = await add('a.m4a');
  const outbox = await lost(id);
  const asked = [];
  globalThis.fetch = async (url) => { asked.push(url); return { ok: true, json: async () => ({ id: 'rec-1' }) }; };
  assert.equal(await discardUpload(id, outbox), 'uploaded');
  assert.deepEqual(asked, ['/api/upload-result/abc']);
  assert.equal((await get(id)).file, null);
  assert.equal((await get(id)).recordingId, 'rec-1');
});

test('a part that the server has stays in the join, and the order keeps it', async () => {
  const [a, b] = await joined(2);
  await markUploaded(a, 'rec-1');
  const outbox = await lost(b);
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (url.startsWith('/api/upload-result/')) return { ok: true, json: async () => ({ id: 'rec-1' }) };
    sent.push([init.method, url, init.body]);
    return { ok: true };
  };
  assert.equal(await discardUpload(b, outbox), 'uploaded');
  assert.equal((await get(b)).file, null);
  assert.deepEqual((await get(b)).join, { lead: a, part: 2 });
  assert.deepEqual(sent[0], ['PUT', '/api/recordings/rec-1/parts', '{"parts":[1,2]}']);
});

test('a lead that the server has is marked uploaded, and does not upload again, when the other part goes', async () => {
  const [a, b] = await joined(2);
  const outbox = await lost(a);
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (url.startsWith('/api/upload-result/')) return { ok: true, json: async () => ({ id: 'rec-1' }) };
    sent.push([init.method, url]);
    return { ok: true };
  };
  assert.equal(await discardUpload(b, outbox), true);
  assert.equal(await get(b), undefined);
  assert.equal((await get(a)).file, null);
  assert.equal((await get(a)).recordingId, 'rec-1');
  assert.deepEqual(sent[0], ['PUT', '/api/recordings/rec-1/parts']);
  assert.equal((await outbox.pending()).some((r) => r.file), false);
});

for (const [name, fetch] of [
  ['the server answers 404', async () => ({ ok: false, status: 404 })],
  ['there is no connection', async () => { throw new TypeError('network'); }],
  ['there is no answer in time', () => new Promise(() => {})],
]) {
  test(`a failed file with an upload url is removed when ${name}`, async () => {
    await clear();
    const id = await add('a.m4a');
    const outbox = await lost(id);
    globalThis.fetch = fetch;
    assert.equal(await discardUpload(id, outbox, 20), true);
    assert.equal(await get(id), undefined);
  });
}

test('a file that was uploaded before the call is not removed', async () => {
  await clear();
  const id = await add('a.m4a');
  await markUploaded(id, 'rec-1');
  assert.equal(await discardUpload(id, await import('./outbox.js')), 'uploaded');
  assert.equal((await get(id)).recordingId, 'rec-1');
});

test('a file that is uploaded during the wait for the server is not removed', async () => {
  await clear();
  const id = await add('a.m4a');
  const outbox = await lost(id);
  globalThis.fetch = () => { markUploaded(id, 'rec-1'); return new Promise(() => {}); };
  assert.equal(await discardUpload(id, outbox, 20), 'uploaded');
  assert.equal((await get(id)).recordingId, 'rec-1');
});

test('a record that is gone gives false', async () => {
  await clear();
  const id = await add('a.m4a');
  await clear();
  assert.equal(await discardUpload(id, await import('./outbox.js')), false);
});

const bar = () => new Map([['a', { name: 'a', size: 100, sent: 0, state: 'failed' }], ['b', { name: 'b', size: 100, sent: 50, state: 'uploading' }]]);

test('a removed file leaves the bar and does not count as uploaded', () => {
  const files = bar();
  assert.deepEqual(settle(files, [{ localId: 'b', file: { name: 'b', size: 100 } }]), []);
  const m = barModel(files);
  assert.deepEqual(m.rows.map((r) => r.name), ['b']);
  assert.equal(m.percent, 50);
});

test('removing the last file hides the bar', () => {
  const files = bar();
  assert.deepEqual(settle(files, []), []);
  assert.equal(barModel(files).hidden, true);
});

test('a record without a file landed', () => {
  const files = bar();
  assert.deepEqual(settle(files, [{ localId: 'a', file: null }, { localId: 'b', file: {} }]), ['a']);
});
