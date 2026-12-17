import { sync } from '/lib/sync-boot.js';
import * as outbox from '/lib/outbox.js';
import { uploadLine } from '/lib/upload.js';

// Files still in the outbox are not in the list yet: show how many, and reload the list when one finishes.
// Polls because the service worker can upload too, and it sends no progress to this page.
let running = false;
let last = Infinity;
let timer;
async function watch() {
  clearTimeout(timer);
  const n = (await outbox.all()).filter((r) => r.file).length;
  if (n < last && last !== Infinity) dispatchEvent(new Event('tatl-uploaded'));
  last = n;
  const line = document.getElementById('uploading');
  const text = uploadLine(n, running);
  if (line.textContent !== text) line.textContent = text; // the same text again would make a screen reader repeat it
  line.hidden = !n;
  if (n && running) timer = setTimeout(watch, 2000);
}

// An upload that ends here adds a recording, and no state message comes for it until the worker runs.
// sync() joins a run that is in progress, so the "online" retry of startSync is the same run.
const run = () => {
  running = true;
  watch();
  return sync().then(() => { running = false; dispatchEvent(new Event('tatl-uploaded')); watch(); });
};
run();
addEventListener('online', run);
