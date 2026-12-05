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

/**
 * Sends every pending outbox record, oldest first. upload(record) -> { recordingId } or null when another uploader has the file.
 * Stops at the first network error or 5xx (retry) or 401/403 (auth); a refused file counts as failed.
 */
export async function syncPending({ outbox, upload, api }) {
  const result = { uploaded: 0, failed: 0, retry: false, auth: false };
  const records = (await outbox.pending()).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  for (const record of records) {
    try {
      let { recordingId } = record;
      if (record.file) {
        const sent = await upload(record);
        if (!sent) continue;
        recordingId = sent.recordingId;
        await outbox.markUploaded(record.localId, recordingId);
        result.uploaded++;
      }
      await sendMetadata(record.localId, recordingId, outbox, api);
    } catch (e) {
      const kind = kindOf(e);
      if (kind === 'auth') { result.auth = true; break; }
      if (kind === 'retry') { result.retry = true; break; }
      result.failed++;
    }
  }
  return result;
}
