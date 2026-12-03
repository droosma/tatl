const MB = 1024 * 1024;
let running = null;

/** Uploads every outbox file with tus. A failed upload stays in the outbox for the next call. */
export function uploadPending({ tus, outbox, onProgress = () => {} }) {
  running ??= (async () => {
    for (const item of await outbox.pending()) await uploadOne(item, { tus, outbox, onProgress });
  })().finally(() => { running = null; });
  return running;
}

function uploadOne({ localId, file }, { tus, outbox, onProgress }) {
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
          await outbox.markUploaded(localId, lastResponse.getHeader('X-Tatl-Recording'));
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

let listening = false;

/** Retry the outbox now and whenever the connection returns. Registers one "online" listener, however often it is called. */
export function startSync({ tus, outbox, onProgress }) {
  const run = () => uploadPending({ tus, outbox, onProgress });
  if (!listening) { listening = true; addEventListener('online', run); }
  return run();
}
