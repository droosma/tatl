import { withLock } from './lock.js';
import { sendMetadata, recordingApi, pool, uploadMetadata } from './sync.js';
import { finishedRecording } from './tus-fetch.js';
const MB = 1024 * 1024;
let running = null;
let generation = 0;
const active = new Map(); // localId -> { upload, resolve } of the tus uploads in flight

/** Stops every running upload and removes it from the server, so the files can start again with new metadata. */
export async function abortUploads() {
  generation++;
  for (const { upload, resolve } of active.values()) { await upload.abort(true).catch(() => {}); resolve(); }
  active.clear();
  await running;
}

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
    if (!(await outbox.get(localId))?.file) return onProgress(localId, 1, 1);
    await tusOne({ localId, file }, { tus, outbox, onProgress, onError });
  }, { wait: true });
}

async function tusOne({ localId, file }, { tus, outbox, onProgress, onError }) {
  const started = generation;
  let metadata;
  while (!(metadata = await uploadMetadata((await outbox.get(localId)) ?? { file }, outbox))) {
    if (generation !== started) return; // the owner changed the join: the next run starts this file again
    await new Promise((r) => setTimeout(r, 500));
  }
  // The page can leave at 100% before the last answer: the server may have the recording already.
  const { uploadUrl } = (await outbox.get(localId)) ?? {};
  const done = uploadUrl && await finishedRecording(uploadUrl).catch(() => null);
  if (done) return finish(localId, done, outbox).then(() => onProgress(localId, 1, 1), () => {});
  return new Promise((resolve) => {
    const upload = new tus.Upload(file, {
      endpoint: '/api/uploads',
      chunkSize: 5 * MB,
      retryDelays: [0, 3000, 10000, 30000, 60000],
      storeFingerprintForResuming: true,
      metadata,
      onProgress: (sent, total) => onProgress(localId, sent, total),
      onUploadUrlAvailable: () => outbox.setUploadUrl?.(localId, upload.url),
      onSuccess: ({ lastResponse }) => { active.delete(localId); finish(localId, lastResponse.getHeader('X-Tatl-Recording'), outbox).finally(resolve); },
      onError: () => { active.delete(localId); onError(localId); resolve(); },
    });
    active.set(localId, { upload, resolve });
    upload.findPreviousUploads().then((previous) => {
      if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
      upload.start();
    });
  });
}

async function finish(localId, id, outbox) {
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

/** The home-page line for n files still in the outbox. Empty when there are none. */
export function uploadLine(n, running) {
  if (!n) return '';
  const files = n === 1 ? '1 file' : `${n} files`;
  return running ? `Uploading ${files}. You can leave this page.` : `${files} not uploaded yet. Tatl tries again when the connection returns.`;
}
