import { toPayload, localeChoices } from './recording-form.js';

/** The file name without its extension. */
export const defaultTitle = (name) => name.replace(/\.[^./]*$/, '');

/** Form values -> PATCH payload with only the fields the user filled in. recordedAt stays as the server has it. */
export function payloadOf(values) {
  const { clearRecordedAt, recordedAt, ...rest } = toPayload({ recordedAt: '', ...values });
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== '' && v.length !== 0));
}

const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Shows the file and the defaults, then starts the upload. The record has the file until the upload is done. */
export async function start({ localId, outbox, upload, doc }) {
  const record = await outbox.get(localId);
  const name = record?.file?.name ?? 'Recording';
  doc.fileName.textContent = name;
  doc.fileSize.textContent = record?.file ? sizeText(record.file.size) : '';
  doc.title.value = defaultTitle(name);
  const { options, value } = localeChoices();
  doc.locales.replaceChildren(...options.map((o) => new Option(o.text, o.value)));
  doc.locales.value = value;
  upload();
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
