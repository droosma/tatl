import * as outbox from '/lib/outbox.js';
import { recordingApi } from '/lib/sync.js';
import { sync } from '/lib/sync-boot.js';
import { start, save } from '/lib/add-page.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import { fillTypes } from '/lib/recording-form.js';
const $ = (id) => document.getElementById(id);
const localId = new URLSearchParams(location.search).get('local');
const json = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); });
const api = recordingApi(json);
const doc = { fileName: $('fileName'), fileSize: $('fileSize'), title: $('title'), locales: $('locales') };
const upload = () => sync((id, sent, total) => {
  if (id !== localId) return;
  $('progress').value = Math.round((sent / total) * 100);
  $('uploadText').textContent = `Uploading ${Math.round((sent / total) * 100)}%`;
});

const chips = formEditors({ attendees: $('attendees-slot'), tags: $('tags-slot') }, loadSuggestions);
chips.set({});
await fillTypes($('type'));
// Only a browser with Background Sync can finish the upload with Tatl closed.
$('openHint').hidden = 'SyncManager' in window;
await start({ localId, outbox, upload, doc });
$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const values = { title: $('title').value, type: $('type').value, ...chips.get(), locales: $('locales').value };
  const known = (await outbox.get(localId))?.recordingId;
  try {
    await save(values, { localId, outbox, api, nav: (url) => { if (!known) $('status').textContent = 'Saved on this device. Tatl sends it when the upload is done.'; location.href = url; } });
  } catch {
    $('status').textContent = 'Save failed. The details are kept on this device. Try again.';
  }
});
