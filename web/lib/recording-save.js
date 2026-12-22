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
 */
export async function keepDetails(localId, typed, outbox) {
  const lead = (await outbox.get(localId))?.join?.lead ?? localId;
  // An empty field is "not filled in", never "clear it".
  const { clearTypeId, clearRecordedAt, ...filled } = typed;
  const metadata = { ...(await outbox.get(lead))?.metadata, ...filled, confirmed: true };
  if (filled.typeId) delete metadata.clearTypeId;
  await outbox.setMetadata(lead, metadata);
}
