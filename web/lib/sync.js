import { UploadError } from './tus-fetch.js';

const kindOf = (e) => (e instanceof UploadError ? e.kind : 'retry'); // a bare error (fetch TypeError) is a network error

// Details typed before the recording existed: PATCH them, then confirm when the owner pressed Save.
/** The PATCH and confirm calls of one recording. send(method, path, body) rejects when the response is not ok. */
export const recordingApi = (send) => ({
  patch: (id, payload) => send('PATCH', `/api/recordings/${encodeURIComponent(id)}`, payload),
  parts: (id, order) => send('PUT', `/api/recordings/${encodeURIComponent(id)}/parts`, { parts: order }),
  confirm: (id) => send('POST', `/api/recordings/${encodeURIComponent(id)}/confirm`),
});

/**
 * The tus metadata of one outbox record. A joined file is part 1 (the lead: a normal upload that waits for Save) or part N (needs the lead's recording id).
 * Returns null while the lead is not uploaded yet.
 */
export async function uploadMetadata({ file, join, source }, outbox) {
  const base = { filename: file.name, filetype: file.type, lastModified: String(file.lastModified), source: source === 'share' ? 'share' : 'file' };
  if (!join) return base;
  if (join.part === 1) return { ...base, join: '1' };
  const lead = await outbox.get(join.lead);
  return lead?.recordingId ? { ...base, recordingId: lead.recordingId, part: String(join.part) } : null;
}

/** Sends order, details and confirm of a joined recording once every file is uploaded. Returns the recording id, or null when it must wait. */
export async function sendJoin(lead, outbox, api) {
  const group = (await outbox.all()).filter((r) => r.join?.lead === lead);
  const head = group.find((r) => r.localId === lead);
  if (!head?.metadata?.order || !group.every((r) => r.recordingId)) return null;
  const { confirmed, order, ...payload } = head.metadata;
  await api.parts(head.recordingId, order);
  if (Object.keys(payload).length) await api.patch(head.recordingId, payload);
  if (confirmed) await api.confirm(head.recordingId);
  await outbox.setMetadata(lead, null);
  return head.recordingId;
}

export async function sendMetadata(localId, id, outbox, api) {
  const record = await outbox.get(localId);
  if (record?.join) return void await sendJoin(record.join.lead, outbox, api);
  const { confirmed, ...payload } = record?.metadata ?? {};
  if (!Object.keys(payload).length && !confirmed) return;
  if (Object.keys(payload).length) await api.patch(id, payload);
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
