import { toPayload, localeChoices } from './recording-form.js';

/** The file name without its extension. */
export const defaultTitle = (name) => name.replace(/\.[^./]*$/, '');

/** Form values -> PATCH payload with only the fields the user filled in. recordedAt stays as the server has it. */
export function payloadOf(values) {
  const { clearRecordedAt, recordedAt, ...rest } = toPayload({ recordedAt: '', ...values });
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== '' && v.length !== 0));
}

const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** '?local=a,b,c' -> ['a','b','c']. The old single id works too. Empty parts and repeats drop out. */
export function parseLocalIds(search) {
  const raw = new URLSearchParams(search).get('local') ?? '';
  return [...new Set(raw.split(',').map((id) => id.trim()).filter((id) => /^[\w-]+$/.test(id)))];
}

/**
 * What one card shows. live is { percent, failed } from the running upload.
 * state: failed, uploaded (the record has a recording id), uploading (progress seen), else waiting.
 */
export function cardModel(record, index, count, live = {}) {
  const file = record?.file;
  const state = live.failed ? 'failed' : record?.recordingId || live.percent >= 100 ? 'uploaded' : live.percent > 0 ? 'uploading' : 'waiting';
  return {
    title: file?.name ?? 'Recording',
    size: file ? sizeText(file.size) : '',
    recorded: file?.lastModified ? new Date(file.lastModified).toLocaleString() : '',
    badge: count > 1 ? `${index + 1} of ${count}` : '',
    state,
    percent: state === 'uploaded' ? 100 : live.percent ?? 0,
  };
}

/** Shows the file and the defaults. The record has the file until the upload is done. */
export async function start({ localId, outbox, doc }) {
  const model = cardModel(await outbox.get(localId), 0, 1);
  doc.fileName.textContent = model.title;
  doc.fileSize.textContent = model.size;
  doc.title.value = defaultTitle(model.title);
  const { options, value } = localeChoices();
  doc.locales.replaceChildren(...options.map((o) => new Option(o.text, o.value)));
  doc.locales.value = value;
}

/** Stores the fields as confirmed. When the recording exists, sends them now; otherwise upload.js sends them later. */
export async function save(values, { localId, outbox, api, nav }) {
  const payload = payloadOf(values);
  await outbox.setMetadata(localId, { ...payload, confirmed: true });
  const rec = await outbox.get(localId);
  if (rec.recordingId) {
    await api.patch(rec.recordingId, payload);
    await api.confirm(rec.recordingId);
    return nav(`/recording.html?id=${rec.recordingId}`);
  }
  return nav(`/recording.html?local=${localId}`);
}
