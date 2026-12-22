import * as outbox from '/lib/outbox.js';
import { startSync, stopUpload } from '/lib/upload.js';
import { startReporter, appVersion } from '/lib/reporter.js';
import { updateChecker } from '/lib/update-check.js';

appVersion().then((version) => startReporter({ version, outbox, hello: true }));

// A waiting worker means a new version is ready: offer a reload that activates it.
const offered = new WeakSet();
function offerReload(worker) {
  if (offered.has(worker)) return;
  offered.add(worker);
  const bar = document.createElement('div');
  bar.setAttribute('role', 'status');
  bar.className = 'update-bar';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.onclick = () => worker.postMessage({ type: 'SKIP_WAITING' });
  bar.append('A new version is ready ', button);
  document.body.append(bar);
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js', { type: 'module', scope: '/', updateViaCache: 'none' }).then((reg) => {
    if (reg.waiting && hadController) offerReload(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker?.addEventListener('statechange', () => { if (worker.state === 'installed' && navigator.serviceWorker.controller) offerReload(worker); });
    });
    // Ask the browser for a new sw.js when the app comes back, not only on a full page load.
    const check = updateChecker({ update: () => reg.update() });
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    addEventListener('focus', check);
    addEventListener('online', check);
    setInterval(() => { if (document.visibilityState === 'visible') check(); }, 15 * 60_000);
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) location.reload(); });
}

// Ask the worker to upload what is waiting: on load, when the page shows, gets focus or the network returns.
// Without a service worker the page uploader below does the work as before.
if ('serviceWorker' in navigator) {
  const ping = () => navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: 'sync' }));
  setTimeout(ping, 1000); // let this page's own uploader take the file lock first: it shows the progress
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') ping(); });
  addEventListener('focus', ping);
  addEventListener('online', ping);
}

/** Starts the outbox upload (on load and on "online"). Needs vendor/tus.min.js loaded first. */
const channel = new BroadcastChannel('tatl-upload'); // every open page shows this progress in its upload bar
// Another tab removed a file, or changed how it must upload: stop it here too.
channel.onmessage = ({ data }) => { if (data?.removed || data?.restart) stopUpload(data.localId, !!data.restart); };
export const sync = (onProgress, onError) => startSync({
  tus: window.tus, outbox,
  onProgress: (localId, sent, total) => { channel.postMessage({ localId, sent, total }); onProgress?.(localId, sent, total); },
  onError: (localId) => { channel.postMessage({ localId, failed: true }); onError?.(localId); },
});
