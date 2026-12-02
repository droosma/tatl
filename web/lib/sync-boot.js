import * as outbox from '/lib/outbox.js';
import { startSync } from '/lib/upload.js';

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { type: 'module' });

/** Starts the outbox upload (on load and on "online"). Needs vendor/tus.min.js loaded first. */
export const sync = (onProgress) => startSync({ tus: window.tus, outbox, onProgress });
