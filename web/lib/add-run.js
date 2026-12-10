import * as outbox from '/lib/outbox.js';
import { recordingApi } from '/lib/sync.js';
import { sync } from '/lib/sync-boot.js';
import { start, save, saveJoin, joinOrder, move, joinBlock, defaultTitle, parseLocalIds, cardModel } from '/lib/add-page.js';
import { abortUploads } from '/lib/upload.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import { mountFairy, celebrate } from '/lib/fairy.js';
import { fillTypes, localeChoices } from '/lib/recording-form.js';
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
  mountFairy(wrap.querySelector('.fairy-host'), { size: 40 });
  const doc = {};
  for (const id of ['fileName', 'fileSize', 'title', 'locales', 'type', 'badge', 'recorded', 'progress', 'uploadText', 'retry', 'form', 'voice', 'saved', 'savedName', 'savedTitle', 'reopen', 'status', 'attendees-slot', 'tags-slot']) doc[id] = root.querySelector(`#${CSS.escape(prefix + id)}`);
  document.getElementById('cards').append(root);
  const chips = formEditors({ attendees: doc['attendees-slot'], tags: doc['tags-slot'] }, loadSuggestions, prefix);
  chips.set({});
  await fillTypes(doc.type);
  await start({ localId, outbox, doc });
  const model = cardModel(await outbox.get(localId), index, ids.length);
  wrap.dataset.file = model.title;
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
      // The last card saved: nothing is left to fill in, so go back to the list.
      if ([...cards.values()].every((c) => !c.doc.saved.hidden)) location.href = '/';
    };
    try { await save(values, { localId, outbox, api, nav }); celebrate('saved', event.submitter ?? doc.form.querySelector('.primary')); } catch {
      doc.status.textContent = 'Save failed. The details are kept on this device. Try again.';
    }
  });
  cards.set(localId, { doc, index, wrap });
  await paint(localId);
}

async function paint(localId) {
  const { doc, index, wrap } = cards.get(localId);
  const m = cardModel(await outbox.get(localId), index, ids.length, live[localId]);
  doc.progress.value = m.percent;
  doc.progress.hidden = m.state === 'failed';
  doc.retry.hidden = m.state !== 'failed';
  doc.uploadText.textContent = { waiting: 'Waiting', uploading: `Uploading ${m.percent}%`, uploaded: 'Uploaded', failed: 'Upload failed' }[m.state];
  const li = document.querySelector(`#parts li[data-id="${localId}"] .state`);
  if (li) li.textContent = doc.uploadText.textContent;
  if (live[localId]?.percent >= 100 && !wrap.dataset.caught && !doc.voice.textContent) {
    doc.voice.textContent = 'Psst. Got it. I will listen now.';
    doc.voice.hidden = false;
    celebrate('caught', wrap);
  }
  refreshJoin();
}

// Join mode: one details card and an ordered list. order holds local ids; a file keeps its part number (join.part) when it moves.
let order = [];
let files = new Map(); // the files stay known after an upload clears them from the outbox
const joinSwitch = document.getElementById('join');
const records = () => Promise.all(ids.map((id) => outbox.get(id)));
async function refreshJoin() {
  const reason = joinBlock(await records(), joinSwitch.checked);
  joinSwitch.disabled = !!reason;
  document.getElementById('joinWhy').textContent = reason;
}

async function renderParts() {
  const list = document.querySelector('#parts');
  list.replaceChildren(...order.map((id, i) => {
    const m = cardModel({ file: files.get(id) }, i, order.length, live[id]);
    const li = document.createElement('li');
    li.dataset.id = id;
    const text = document.createElement('span');
    const name = document.createElement('strong');
    name.textContent = m.title;
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${m.size} · ${m.recorded} · `;
    const state = document.createElement('span');
    state.className = 'state meta';
    state.textContent = cards.get(id).doc.uploadText.textContent;
    text.append(name, meta, state);
    const buttons = [['Move up', -1], ['Move down', 1]].map(([label, delta]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.setAttribute('aria-label', `${label}: ${m.title}`);
      b.disabled = i + delta < 0 || i + delta >= order.length;
      b.addEventListener('click', () => { order = move(order, i, delta); renderParts(); });
      return b;
    });
    const row = document.createElement('span');
    row.className = 'row';
    row.append(...buttons);
    li.append(text, row);
    return li;
  }));
}

async function showJoin(on) {
  const holder = document.getElementById('joined');
  holder.hidden = !on;
  document.getElementById('cards').hidden = on;
  holder.replaceChildren();
  if (!on) return;
  const root = document.getElementById('card').content.cloneNode(true);
  for (const node of root.querySelectorAll('[id]')) node.id = `j-${node.id}`;
  for (const label of root.querySelectorAll('label[for]')) label.htmlFor = `j-${label.htmlFor}`;
  const get = (id) => holder.querySelector(`#j-${id}`);
  const head = root.querySelector('.head');
  head.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'One recording' }), Object.assign(document.createElement('ol'), { id: 'parts', className: 'parts' }));
  root.querySelector('#j-saved').remove();
  holder.append(root);
  const status = get('status');
  const chips = formEditors({ attendees: get('attendees-slot'), tags: get('tags-slot') }, loadSuggestions, 'j-');
  chips.set({});
  await fillTypes(get('type'));
  const { options, value } = localeChoices();
  get('locales').replaceChildren(...options.map((o) => new Option(o.text, o.value)));
  get('locales').value = value;
  get('title').value = defaultTitle(cards.get(order[0]).doc.fileName.textContent);
  await renderParts();
  get('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const values = { title: get('title').value, type: get('type').value, ...chips.get(), locales: get('locales').value };
    const parts = await Promise.all(order.map(async (id) => (await outbox.get(id)).join.part));
    const nav = (url) => { location.href = url; };
    try { await saveJoin(values, { lead: (await outbox.get(order[0])).join.lead, order: parts, outbox, api, nav }); } catch {
      status.textContent = 'Save failed. The details are kept on this device. Try again.';
    }
  });
}

// Part numbers follow the time order at the moment the switch goes on; a later Move only changes the order sent with Save.
joinSwitch.addEventListener('change', async () => {
  joinSwitch.disabled = true;
  const on = joinSwitch.checked;
  const recs = await records();
  const byFile = new Map(recs.map((r) => [r.file, r.localId]));
  files = new Map(recs.map((r) => [r.localId, r.file]));
  order = on ? joinOrder(recs.map((r) => r.file)).map((f) => byFile.get(f)) : [];
  for (const id of ids) await outbox.setJoin(id, on ? { lead: order[0], part: order.indexOf(id) + 1 } : null);
  await abortUploads();
  await showJoin(on);
  for (const id of ids) { live[id] = {}; paint(id); }
  upload();
  refreshJoin();
});

const upload = () => sync((id, sent, total) => {
  if (!cards.has(id)) return;
  live[id] = { percent: Math.round((sent / total) * 100) };
  paint(id);
}, (id) => { if (cards.has(id)) { live[id] = { failed: true }; paint(id); } });

// Only a browser with Background Sync can finish the upload with Tatl closed.
document.getElementById('openHint').hidden = 'SyncManager' in window;
document.getElementById('end').hidden = !many;
for (const [i, id] of ids.entries()) await addCard(id, i);
document.getElementById('joinRow').hidden = !many;
refreshJoin();
upload();
