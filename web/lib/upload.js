import { withLock } from './lock.js';
import { sendMetadata, recordingApi, pool } from './sync.js';
import { finishedRecording } from './tus-fetch.js';
const MB = 1024 * 1024;
let running = null;

/** Uploads every outbox file with tus. A failed upload stays in the outbox for the next call. */
export function uploadPending({ tus, outbox, onProgress = () => {}, onError = () => {} }) {
  running ??= (async () => {
    await pool((await outbox.pending()).filter((r) => r.file), 3, (item) => uploadOne(item, { tus, outbox, onProgress, onError }));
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
      metadata: { filename: file.name, filetype: file.type, lastModified: String(file.lastModified) },
      onProgress: (sent, total) => onProgress(localId, sent, total),
      onUploadUrlAvailable: () => outbox.setUploadUrl?.(localId, upload.url),
      onSuccess: ({ lastResponse }) => finish(localId, lastResponse.getHeader('X-Tatl-Recording'), outbox).finally(resolve),
      onError: () => { onError(localId); resolve(); },
    });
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
