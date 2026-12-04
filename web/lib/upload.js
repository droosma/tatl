import { withLock } from './lock.js';
const MB = 1024 * 1024;
let running = null;

/** Uploads every outbox file with tus. A failed upload stays in the outbox for the next call. */
export function uploadPending({ tus, outbox, onProgress = () => {} }) {
  running ??= (async () => {
    for (const item of (await outbox.pending()).filter((r) => r.file)) await uploadOne(item, { tus, outbox, onProgress });
  })().finally(() => { running = null; });
  return running;
}

// One uploader per file: the service worker takes the same lock. When it had the file, wait for it and show 100%.
function uploadOne({ localId, file }, { tus, outbox, onProgress }) {
  return withLock(localId, async () => {
    if (!(await outbox.get(localId))?.file) return onProgress(localId, 1, 1);
    await tusOne({ localId, file }, { tus, outbox, onProgress });
  }, { wait: true });
}

function tusOne({ localId, file }, { tus, outbox, onProgress }) {
  return new Promise((resolve) => {
    const upload = new tus.Upload(file, {
      endpoint: '/api/uploads',
      chunkSize: 5 * MB,
      retryDelays: [0, 3000, 10000, 30000, 60000],
      storeFingerprintForResuming: true,
      metadata: { filename: file.name, filetype: file.type, lastModified: String(file.lastModified) },
      onProgress: (sent, total) => onProgress(localId, sent, total),
      onSuccess: async ({ lastResponse }) => {
        try {
          const id = lastResponse.getHeader('X-Tatl-Recording');
          await outbox.markUploaded(localId, id);
          await sendMetadata(localId, id, outbox);
        } finally {
          resolve();
        }
      },
      onError: () => resolve(),
    });
    upload.findPreviousUploads().then((previous) => {
      if (previous.length) upload.resumeFromPreviousUpload(previous[0]);
      upload.start();
    });
  });
}

// Details typed before the recording existed: PATCH them, then confirm when the owner pressed Save.
async function sendMetadata(localId, id, outbox) {
  const { confirmed, ...payload } = (await outbox.get(localId))?.metadata ?? {};
  if (!Object.keys(payload).length) return;
  const url = `/api/recordings/${encodeURIComponent(id)}`;
  const send = (path, method, body) => fetch(url + path, { method, headers: { 'Content-Type': 'application/json' }, body });
  if (!(await send('', 'PATCH', JSON.stringify(payload))).ok) return;
  if (confirmed && !(await send('/confirm', 'POST')).ok) return;
  await outbox.setMetadata(localId, null);
}

let listening = false;

/** Retry the outbox now and whenever the connection returns. Registers one "online" listener, however often it is called. */
export function startSync({ tus, outbox, onProgress }) {
  const run = () => uploadPending({ tus, outbox, onProgress });
  if (!listening) { listening = true; addEventListener('online', run); }
  return run();
}
