import { formatWhen } from './status.js';
import { toPayload, localeChoices } from './recording-form.js';
import { sendJoin } from './sync.js';

/** The file name without its extension. */
export const defaultTitle = (name) => name.replace(/\.[^./]*$/, '');

/** Form values -> PATCH payload with only the fields the user filled in. recordedAt stays as the server has it. */
export function payloadOf(values) {
  const { clearRecordedAt, recordedAt, ...rest } = toPayload({ recordedAt: '', ...values });
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined && v !== '' && v.length !== 0));
}

export const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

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
  const state = record?.recordingId ? 'uploaded' : live.failed ? 'failed' : live.percent >= 100 ? 'uploaded' : live.percent > 0 ? 'uploading' : 'waiting';
  return {
    title: file?.name ?? 'Recording',
    size: file ? sizeText(file.size) : '',
    recorded: file?.lastModified ? formatWhen(file.lastModified) : '',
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
export const save = (values, ctx) => savePayload(payloadOf(values), ctx);

/** The same with a PATCH body that is ready. */
export async function savePayload(payload, { localId, outbox, api, nav }) {
  await outbox.setMetadata(localId, { ...payload, confirmed: true });
  const rec = await outbox.get(localId);
  if (rec.recordingId) {
    if (Object.keys(payload).length) await api.patch(rec.recordingId, payload);
    await api.confirm(rec.recordingId);
    return nav(`/recording.html?id=${rec.recordingId}`);
  }
  return nav(`/recording.html?local=${localId}`);
}

/** Files in join order: by recorded time (lastModified), then name. Returns a new array. */
export const joinOrder = (files) => [...files].sort((a, b) => (a.lastModified ?? 0) - (b.lastModified ?? 0) || a.name.localeCompare(b.name));

/** A new list with the item at index moved by delta (-1 up, +1 down). A move past either end changes nothing. */
export function move(list, index, delta) {
  const to = index + delta;
  if (to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** Why the Join switch is off-limits, or '' when it can be used. records are the outbox records of the files. */
export function joinBlock(records, on) {
  if (on) return records.some((r) => r.join?.part > 1 && r.recordingId) ? 'The parts are already uploaded as one recording.' : '';
  return records.some((r) => r.recordingId) ? 'A file already uploaded as its own recording.' : '';
}

/** Stores the details and the order (part numbers) on the lead, then sends them when every file is uploaded. */
export async function saveJoin(values, { lead, order, outbox, api, nav }) {
  await outbox.setMetadata(lead, { ...payloadOf(values), order, confirmed: true });
  const id = await sendJoin(lead, outbox, api);
  return nav(id ? `/recording.html?id=${id}` : `/recording.html?local=${lead}`);
}

const AUDIO_EXT = /\.(m4a|mp3|wav|aac)$/i;
const AUDIO_TYPES = ['audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/opus', 'audio/aac', 'audio/webm']; // as the accept list of the file picker

/** Splits dropped files into the audio types the picker accepts and the names that are refused. */
export function acceptFiles(files) {
  const list = [...files];
  const ok = (f) => AUDIO_EXT.test(f.name) || AUDIO_TYPES.includes(f.type);
  return { accepted: list.filter(ok), refused: list.filter((f) => !ok(f)).map((f) => f.name) };
}

const WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** "For all four": the count as a word up to ten. */
export const countWord = (n) => WORDS[n] || String(n);

/** The line of one row under its title. */
export const fileLine = (name, size) => `${name}, ${sizeText(size)}`;
