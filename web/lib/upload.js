import { withLock } from './lock.js';
import { sendMetadata, sendJoin, recordingApi, pool, uploadMetadata } from './sync.js';
import { finishedRecording } from './tus-fetch.js';
const MB = 1024 * 1024;
let running = null;
let generation = 0;
const active = new Map(); // localId -> { upload, resolve } of the tus uploads in flight

export function resumableUpload(tus, file, options, wanted = () => true) {
  const upload = new tus.Upload(file, { chunkSize: 5 * MB, retryDelays: [0, 3000, 10000, 30000, 60000], storeFingerprintForResuming: true, ...options });
  upload.findPreviousUploads().then((previous) => {
    if (!wanted(upload)) return; // stopped meanwhile
    if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
    upload.start();
  });
  return upload;
}

/** Stops every running upload and removes it from the server, so the files can start again with new metadata. */
export async function abortUploads() {
  generation++;
  for (const { upload, resolve } of active.values()) { await upload.abort(true).catch(() => {}); resolve(); }
  active.clear();
  await running;
}

/** Stops the running upload of one file. With again, its uploader starts it once more from the current record. */
export function stopUpload(localId, again = false) {
  const current = active.get(localId);
  if (!current) return;
  active.delete(localId);
  // abort() stops the requests at once; the end of the server upload can take long without a connection.
  current.upload.abort(true).catch(() => {}).then(() => current.resolve(again));
}

/** Sends the order and details of a joined recording when every file is uploaded. A failure stays for the next sync. */
export const finishJoin = (lead, outbox) => sendJoin(lead, outbox, recordingApi(send)).catch(() => null);

/** Uploads every outbox file with tus. A failed upload stays in the outbox for the next call. */
export function uploadPending({ tus, outbox, onProgress = () => {}, onError = () => {} }) {
  running ??= (async () => {
    // Joined parts wait for their lead: start the other files first so they never fill every slot.
    await pool((await outbox.pending()).filter((r) => r.file).sort((a, b) => !!a.join?.lead - !!b.join?.lead || (a.join?.part ?? 0) - (b.join?.part ?? 0)), 3, (item) => uploadOne(item, { tus, outbox, onProgress, onError }));
  })().finally(() => { running = null; });
  return running;
}

// One uploader per file: the service worker takes the same lock. When it had the file, wait for it and show 100%.
function uploadOne({ localId, file }, { tus, outbox, onProgress, onError }) {
  return withLock(localId, async () => {
    let again = true;
    while (again) {
      const record = await outbox.get(localId);
      if (!record) return; // removed by the owner
      if (!record.file) return onProgress(localId, 1, 1);
      again = await tusOne({ localId, file }, { tus, outbox, onProgress, onError });
    }
  }, { wait: true });
}

async function tusOne({ localId, file }, { tus, outbox, onProgress, onError }) {
  const started = generation;
  let metadata;
  for (;;) {
    const record = await outbox.get(localId); // read again: a removed lead gives this file a new join
    if (!record) return;
    if ((metadata = await uploadMetadata({ ...record, file }, outbox))) break;
    if (generation !== started) return; // the owner changed the join: the next run starts this file again
    await new Promise((r) => setTimeout(r, 500));
  }
  // The page can leave at 100% before the last answer: the server may have the recording already.
  const { uploadUrl } = (await outbox.get(localId)) ?? {};
  const done = uploadUrl && await finishedRecording(uploadUrl).catch(() => null);
  if (done) return finish(localId, done, outbox).then(() => onProgress(localId, 1, 1), () => {});
  if (!(await outbox.get(localId))) return; // removed meanwhile; from here on stopUpload finds it
  return new Promise((resolve) => {
    const upload = resumableUpload(tus, file, {
      endpoint: '/api/uploads',
      metadata,
      onProgress: (sent, total) => onProgress(localId, sent, total),
      onUploadUrlAvailable: () => outbox.setUploadUrl?.(localId, upload.url),
      onSuccess: ({ lastResponse }) => { active.delete(localId); finish(localId, lastResponse.getHeader('X-Tatl-Recording'), outbox).finally(resolve); },
      onError: () => { active.delete(localId); onError(localId); resolve(); },
    }, (mine) => active.get(localId)?.upload === mine);
    active.set(localId, { upload, resolve });
  });
}

/** Marks the file uploaded as recording id and sends the details that wait for it. */
export async function finish(localId, id, outbox) {
  try {
    await outbox.markUploaded(localId, id);
    await sendMetadata(localId, id, outbox, recordingApi(send));
  } catch { /* the details stay in the outbox; the next sync sends them */ }
}

const send = (method, path, body) => fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); });

let listening = false;

/** Retry the outbox now and whenever the connection returns. Registers one "online" listener, however often it is called. */
export function startSync({ tus, outbox, onProgress, onError }) {
  const run = () => uploadPending({ tus, outbox, onProgress, onError });
  if (!listening) { listening = true; addEventListener('online', run); }
  return run();
}
