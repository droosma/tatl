// Save on the recording page (#537): what goes to the server, or into the outbox while the file still uploads.
import { sendJoin } from './sync.js';

/** The states before Transcribe: Save confirms the details, so the recording does not wait for them. */
const BEFORE_TRANSCRIBE = ['Uploaded', 'Queued', 'Converting', 'AwaitingDetails'];

/**
 * PATCH, then confirm when the recording is not transcribed yet, both before and after the PATCH.
 * patch(payload) resolves to the response; confirm() rejects when the start failed.
 * Returns { res, saved, start }: saved is the recording of an ok PATCH; start is 'ok', 'failed' or null (no confirm).
 */
export async function saveDetails({ state, payload, patch, confirm }) {
  const res = await patch(payload);
  if (!res.ok) return { res, saved: null, start: null };
  const saved = await res.json();
  if (![state, saved.state].every((s) => BEFORE_TRANSCRIBE.includes(s))) return { res, saved, start: null };
  const start = await confirm().then(() => 'ok', () => 'failed');
  return { res, saved, start };
}

/**
 * Keeps the filled-in fields as confirmed; sync.js sends them after the upload. Merges with what the record has,
 * so the values of the add sheet and a join order stay. A joined file keeps them on its lead.
 * before is what the previous Save of this form kept: a field filled in then and empty now is cleared.
 */
export async function keepDetails(localId, typed, outbox, before = {}) {
  const lead = (await outbox.get(localId))?.join?.lead ?? localId;
  // An empty field is "not filled in", never "clear it".
  const { clearTypeId, clearRecordedAt, ...filled } = typed;
  const metadata = { ...(await outbox.get(lead))?.metadata, ...filled, confirmed: true };
  for (const field of Object.keys(before)) if (!(field in typed)) delete metadata[field];
  if (filled.typeId) delete metadata.clearTypeId;
  else if (before.typeId) metadata.clearTypeId = true;
  if (filled.recordedAt) delete metadata.clearRecordedAt;
  else if (before.recordedAt) metadata.clearRecordedAt = true;
  await outbox.setMetadata(lead, metadata);
}

/**
 * After a Save that the server took: drops the kept values, so a later sync does not send them over the newer ones.
 * A join order stays. The confirm stays while the start failed or the join is not sent.
 */
export async function dropSent(recordingId, start, outbox) {
  for (const record of await outbox.all()) {
    if (record.recordingId !== recordingId || !record.metadata) continue;
    const { order, confirmed } = record.metadata;
    const left = { ...(order && { order }), ...(confirmed && (order || start === 'failed') && { confirmed }) };
    await outbox.setMetadata(record.localId, Object.keys(left).length ? left : null);
  }
}

/** The recording with the values that are kept for it and not sent yet, so the form shows what the next Save sends. */
export async function withKept(recordingId, recording, outbox) {
  const kept = (await outbox.all()).find((r) => r.recordingId === recordingId && r.metadata)?.metadata;
  if (!kept) return recording;
  const { confirmed, order, clearTypeId, clearRecordedAt, ...values } = kept;
  return { ...recording, ...values, ...(clearTypeId && { typeId: null }), ...(clearRecordedAt && { recordedAt: null }) };
}

/** The join of this recording that is not sent yet, as { lead, group } of outbox records, or null. */
export async function pendingJoin(recordingId, outbox) {
  const records = await outbox.all();
  const lead = records.find((r) => r.recordingId === recordingId && r.join?.lead === r.localId);
  if (!lead) return null;
  const group = records.filter((r) => r.join?.lead === lead.localId);
  return lead.metadata?.order || group.some((r) => !r.recordingId) ? { lead, group } : null;
}

/**
 * The confirm of a join that is not sent: the server does not know every part yet, so it goes out with the order.
 * Call it after the PATCH. Resolves to false while a part still uploads; sync.js then sends it later.
 */
export async function confirmJoin({ lead, group }, outbox, api) {
  const order = lead.metadata?.order ?? group.map((r) => r.join.part).sort((a, b) => a - b);
  await outbox.setMetadata(lead.localId, { order, confirmed: true });
  return (await sendJoin(lead.localId, outbox, api)) !== null;
}
