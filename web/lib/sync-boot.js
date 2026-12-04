import * as outbox from '/lib/outbox.js';
import { startSync } from '/lib/upload.js';

// A waiting worker means a new version is ready: offer a reload that activates it.
function offerReload(worker) {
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
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) location.reload(); });
}

/** Starts the outbox upload (on load and on "online"). Needs vendor/tus.min.js loaded first. */
export const sync = (onProgress) => startSync({ tus: window.tus, outbox, onProgress });
