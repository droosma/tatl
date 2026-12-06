import { UploadError } from './tus-fetch.js';

const kindOf = (e) => (e instanceof UploadError ? e.kind : 'retry'); // a bare error (fetch TypeError) is a network error

// Details typed before the recording existed: PATCH them, then confirm when the owner pressed Save.
/** The PATCH and confirm calls of one recording. send(method, path, body) rejects when the response is not ok. */
export const recordingApi = (send) => ({
  patch: (id, payload) => send('PATCH', `/api/recordings/${encodeURIComponent(id)}`, payload),
  confirm: (id) => send('POST', `/api/recordings/${encodeURIComponent(id)}/confirm`),
});

export async function sendMetadata(localId, id, outbox, api) {
  const { confirmed, ...payload } = (await outbox.get(localId))?.metadata ?? {};
  if (!Object.keys(payload).length) return;
  await api.patch(id, payload);
  if (confirmed) await api.confirm(id);
  await outbox.setMetadata(localId, null);
}

/** Runs fn over items with at most n at the same time. fn must not throw. */
export const pool = (items, n, fn) => {
  const queue = [...items];
  return Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
};

/**
 * Sends every pending outbox record, oldest first, up to `concurrency` at the same time.
 * upload(record) -> { recordingId } or null when another uploader has the file.
 * A network error or 5xx asks for a retry, a refused file counts as failed; neither stops the other files.
 * 401/403 (auth) stops starting new files.
 */
export async function syncPending({ outbox, upload, api, concurrency = 3 }) {
  const result = { uploaded: 0, failed: 0, retry: false, auth: false };
  const records = (await outbox.pending()).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  await pool(records, concurrency, async (record) => {
    if (result.auth) return;
    try {
      let { recordingId } = record;
      if (record.file) {
        const sent = await upload(record);
        if (!sent) return;
        recordingId = sent.recordingId;
        await outbox.markUploaded(record.localId, recordingId);
        result.uploaded++;
      }
      await sendMetadata(record.localId, recordingId, outbox, api);
    } catch (e) {
      const kind = kindOf(e);
      if (kind === 'auth') result.auth = true;
      else if (kind === 'retry') result.retry = true;
      else result.failed++;
    }
  });
  return result;
}
