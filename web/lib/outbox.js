// IndexedDB outbox: files waiting for upload and metadata typed before the recording exists.
// Record: { localId, file, metadata, recordingId, createdAt, uploadUrl, join }. file is null once uploaded.
const open = () => new Promise((resolve, reject) => {
  const request = indexedDB.open('tatl', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('outbox', { keyPath: 'localId' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function run(mode, fn) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('outbox', mode);
      const result = fn(tx.objectStore('outbox'));
      tx.oncomplete = () => resolve(result.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const update = (localId, change) => run('readwrite', (store) => {
  const get = store.get(localId);
  get.onsuccess = () => get.result && store.put({ ...get.result, ...change });
  return get;
});

export async function addToOutbox(file, source = 'file') {
  const localId = crypto.randomUUID();
  await run('readwrite', (store) => store.add({ localId, file, source, metadata: null, recordingId: null, createdAt: Date.now() }));
  return localId;
}

/** Files not yet uploaded, and uploaded records whose details are still to send. */
export async function pending() {
  return (await run('readonly', (store) => store.getAll())).filter((r) => r.file || (r.recordingId && r.metadata));
}

export const get = (localId) => run('readonly', (store) => store.get(localId));
export const setMetadata = (localId, metadata) => update(localId, { metadata });
/** What the owner typed in the add sheet, so a reload keeps it: { name, size, own, shared }. */
export const setDraft = (localId, draft) => update(localId, { draft });
export const setUploadUrl = (localId, uploadUrl) => update(localId, { uploadUrl });
/** Marks the file as part of one joined recording: join is { lead, part } (the lead is part 1), or null. Forgets a stored upload url, which has the old metadata. */
export const setJoin = (localId, join) => update(localId, { join, uploadUrl: null });
export const all = () => run('readonly', (store) => store.getAll());
export const remove = (localId) => run('readwrite', (store) => store.delete(localId));

/** Deletes a record and writes the changes that repair(records, localId) returns, in one transaction. Returns those changes, or null. */
export const discard = (localId, repair) => run('readwrite', (store) => {
  const out = { result: null };
  const get = store.getAll();
  get.onsuccess = () => {
    out.result = repair(get.result, localId);
    if (!out.result) return;
    store.delete(localId);
    for (const record of out.result.put) store.put(record);
  };
  return out;
});

/** Maps the local id to the recording id and drops the file. */
export const markUploaded = (localId, recordingId) => update(localId, { recordingId, file: null });

/** Drops the records that point to a deleted recording. */
export async function removeForRecording(recordingId) {
  for (const r of await run('readonly', (store) => store.getAll())) if (r.recordingId === recordingId) await remove(r.localId);
}
