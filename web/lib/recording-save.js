// Save on the recording page (#537): what goes to the server, or into the outbox while the file still uploads.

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
