import * as outbox from '/lib/outbox.js';
import { recordingApi } from '/lib/sync.js';
import { sync } from '/lib/sync-boot.js';
import { start, save, parseLocalIds, cardModel } from '/lib/add-page.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import { fillTypes } from '/lib/recording-form.js';
const ids = parseLocalIds(location.search);
const many = ids.length > 1;
const json = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); });
const api = recordingApi(json);
const cards = new Map();
const live = {};

// One card per id. Ids get a "c<n>-" prefix when there are several cards; one card keeps the plain ids.
async function addCard(localId, index) {
  const prefix = many ? `c${index + 1}-` : '';
  const root = document.getElementById('card').content.cloneNode(true);
  for (const node of root.querySelectorAll('[id]')) node.id = prefix + node.id;
  for (const label of root.querySelectorAll('label[for]')) label.htmlFor = prefix + label.htmlFor;
  const wrap = root.querySelector('.file');
  const doc = {};
  for (const id of ['fileName', 'fileSize', 'title', 'locales', 'type', 'badge', 'recorded', 'progress', 'uploadText', 'retry', 'form', 'saved', 'savedName', 'savedTitle', 'reopen', 'status', 'attendees-slot', 'tags-slot']) doc[id] = root.querySelector(`#${CSS.escape(prefix + id)}`);
  document.getElementById('cards').append(root);
  const chips = formEditors({ attendees: doc['attendees-slot'], tags: doc['tags-slot'] }, loadSuggestions, prefix);
  chips.set({});
  await fillTypes(doc.type);
  await start({ localId, outbox, doc });
  const model = cardModel(await outbox.get(localId), index, ids.length);
  doc.badge.hidden = !model.badge;
  doc.badge.textContent = model.badge;
  doc.recorded.textContent = model.recorded;
  const collapse = (saved) => { doc.form.hidden = wrap.querySelector('.head').hidden = saved; doc.saved.hidden = !saved; };
  doc.reopen.addEventListener('click', () => collapse(false));
  doc.retry.addEventListener('click', () => { live[localId] = {}; paint(localId); upload(); });
  doc.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = { title: doc.title.value, type: doc.type.value, ...chips.get(), locales: doc.locales.value };
    const known = (await outbox.get(localId))?.recordingId;
    const nav = (url) => {
      if (!many) { if (!known) doc.status.textContent = 'Saved on this device. Tatl sends it when the upload is done.'; location.href = url; return; }
      doc.savedName.textContent = doc.fileName.textContent;
      doc.savedTitle.textContent = doc.title.value.trim();
      doc.status.textContent = '';
      collapse(true);
    };
    try { await save(values, { localId, outbox, api, nav }); } catch {
      doc.status.textContent = 'Save failed. The details are kept on this device. Try again.';
    }
  });
  cards.set(localId, { doc, index });
  await paint(localId);
}

async function paint(localId) {
  const { doc, index } = cards.get(localId);
  const m = cardModel(await outbox.get(localId), index, ids.length, live[localId]);
  doc.progress.value = m.percent;
  doc.progress.hidden = m.state === 'failed';
  doc.retry.hidden = m.state !== 'failed';
  doc.uploadText.textContent = { waiting: 'Waiting', uploading: `Uploading ${m.percent}%`, uploaded: 'Uploaded', failed: 'Upload failed' }[m.state];
}

const upload = () => sync((id, sent, total) => {
  if (!cards.has(id)) return;
  live[id] = { percent: Math.round((sent / total) * 100) };
  paint(id);
}, (id) => { if (cards.has(id)) { live[id] = { failed: true }; paint(id); } });

// Only a browser with Background Sync can finish the upload with Tatl closed.
document.getElementById('openHint').hidden = 'SyncManager' in window;
document.getElementById('end').hidden = !many;
for (const [i, id] of ids.entries()) await addCard(id, i);
upload();
