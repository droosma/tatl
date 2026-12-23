// The add sheet: one sheet for all files of an upload. Text from files and the owner goes in with textContent.
import * as outbox from './outbox.js';
import { recordingApi } from './sync.js';
import { sync } from './sync-boot.js';
import { abortUploads } from './upload.js';
import { discardUpload, confirmRemove, tellUploaded } from './discard.js';
import { createChipEditor } from './chip-editor.js';
import { loadSuggestions, normalizeAttendee, normalizeTag } from './chips.js';
import { localeChoices } from './recording-form.js';
import { savePayload, saveJoin, defaultTitle, joinOrder, move, joinBlock, cardModel, fileLine, countWord, acceptFiles } from './add-page.js';
import { resolve, peopleOf, togglePerson } from './add-resolve.js';
import { mountFairy, celebrate } from './fairy.js';

const ACCEPT = '.m4a,.mp3,.wav,.aac,audio/mp4,audio/mpeg,audio/wav,audio/ogg,audio/opus,audio/aac,audio/webm';
const STATE_TEXT = { waiting: 'Waiting', uploaded: 'Uploaded', failed: 'Upload failed' };
const json = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); });

const h = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k !== null && k !== undefined));
  return node;
};
const button = (text, onClick, props = {}) => h('button', { type: 'button', textContent: text, onclick: onClick, ...props });

/** Calls onFiles(files, refusedNames) for files dropped anywhere on the page. */
export function listenForDrops(onFiles) {
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  document.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const { accepted, refused } = acceptFiles(e.dataTransfer.files);
    onFiles(accepted, refused);
  });
}

/** The line that names the refused files. */
export const refusedText = (names) => (names.length ? `Not added: ${names.join(', ')}. Only audio files (m4a, mp3, wav, aac) work.` : '');

let uid = 0;

/**
 * Mounts the sheet in host. ids are the outbox ids of the files.
 * onIds(ids) tells the page which files the sheet holds. nav(url) leaves the sheet when one file is started.
 * Returns { addFiles(files, refusedNames), unmount(), ids, started }.
 */
export function mountSheet(host, { ids: first, onIds = () => {}, nav = (url) => { location.href = url; } }) {
  const n = ++uid;
  const api = recordingApi(json);
  const state = { shared: { attendees: [], tags: [], typeId: '' }, started: false, join: false, order: [], joinTitle: '', joinLocales: '' };
  const rows = new Map(); // localId -> { own, name, size, el, ... }
  const live = {};
  let types = [];
  let top = []; // the names the owner used most
  let queue = Promise.resolve();
  let alive = true;

  const ids = () => [...rows.keys()];
  const single = () => rows.size === 1;
  const sourceIsShare = async () => (await outbox.get(ids()[0]))?.source === 'share';

  // --- persistence: everything typed goes to the outbox record, so a reload keeps it
  const persist = (id) => {
    const row = rows.get(id);
    if (!row) return;
    const draft = { name: row.name, size: row.size, own: row.own, shared: state.shared, started: state.started };
    queue = queue.then(() => outbox.setDraft(id, draft)).catch(() => {});
  };
  const persistAll = () => ids().forEach(persist);

  // --- layout
  const root = h('div', { className: 'sheet' });
  const fairyHost = h('span', { className: 'fairy-host' });
  const heading = h('h1', { tabIndex: -1 }); // takes the focus when the owner removed the last row
  const subline = h('p', { className: 'meta' });
  const pickInput = h('input', { type: 'file', multiple: true, accept: ACCEPT, className: 'vh', id: `sheet-pick-${n}` });
  const pickLabel = h('label', { className: 'btn dashed', htmlFor: pickInput.id, textContent: 'Drop more here, or choose files' });
  const head = h('div', { className: 'sheet-head' }, fairyHost, h('div', {}, heading, subline), pickInput, pickLabel);
  const refused = h('p', { className: 'meta', role: 'status' });

  const allPeople = h('div', { className: 'sheet-people' });
  const allTitle = h('h2');
  let tagsEditor;
  const typeSelect = h('select', { id: `sheet-type-${n}` });
  typeSelect.addEventListener('change', () => { state.shared.typeId = typeSelect.value; persistAll(); });
  const forAll = h('fieldset', { className: 'for-all', hidden: true },
    h('div', { className: 'for-all-head' }, allTitle, h('span', { className: 'meta', textContent: 'Who was there? One choice fills every recording below.' })),
    allPeople,
    h('div', { className: 'tags-slot' }),
    h('p', {}, h('label', { htmlFor: typeSelect.id, textContent: 'Output type' }), typeSelect));

  function mountTags() { // again after a draft is read
    tagsEditor = createChipEditor({ id: `sheet-tags-${n}`, label: 'Tags', normalize: normalizeTag, max: 20, maxLength: 50, values: state.shared.tags, onChange: () => { state.shared.tags = tagsEditor.peek(); persistAll(); } });
    forAll.querySelector('.tags-slot').replaceChildren(tagsEditor.element);
  }
  const list = h('div', { className: 'sheet-list' });
  const joined = h('div', { className: 'joined', hidden: true });
  const joinBox = h('input', { type: 'checkbox', role: 'switch', id: 'join' });
  const joinWhy = h('span', { className: 'meta' });
  const joinRow = h('p', { className: 'join-row', hidden: true }, h('label', { className: 'switch', htmlFor: joinBox.id }, joinBox, ' Join into one recording'), ' ', joinWhy);
  const startButton = button('Start', () => startAll(), { className: 'primary start' });
  const doneLink = h('a', { className: 'btn', href: '/', textContent: 'Done', hidden: true });
  const startNote = h('span', { className: 'meta' });
  const status = h('p', { role: 'status', className: 'sheet-status' });
  const actions = h('div', { className: 'actions sheet-actions' }, startButton, doneLink, startNote);
  const openHint = h('p', { className: 'meta', hidden: 'SyncManager' in window, textContent: 'Keep Tatl open until the upload is done.' });
  const body = h('div', { className: 'sheet-body' }, forAll, list, joined);
  const foot = h('div', { className: 'sheet-foot' }, joinRow, actions, status); // stays in view in the work area
  mountTags();
  root.append(head, refused, body, foot, openHint);
  host.replaceChildren(root);
  mountFairy(fairyHost, { size: 48 });

  // --- people chips: one block for the choice for all
  function peopleBlock(label) {
    const input = h('input', { type: 'text', autocomplete: 'off', enterKeyHint: 'done', maxLength: 50, placeholder: 'Another name' });
    input.setAttribute('aria-label', `${label}: another name`);
    const add = () => {
      const name = normalizeAttendee(input.value);
      if (!name) return;
      input.value = '';
      if (!state.shared.attendees.some((a) => a.toLowerCase() === name.toLowerCase())) state.shared.attendees = [...state.shared.attendees, name];
      sharedChanged();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    input.addEventListener('blur', add);
    const chips = h('div', { className: 'chips' });
    const node = h('div', { className: 'people-block' }, chips, input);
    node.paint = () => {
      const have = state.shared.attendees;
      const names = [...have, ...top.filter((t) => !have.some((a) => a.toLowerCase() === t.toLowerCase()))];
      chips.replaceChildren(...names.map((name) => {
        const on = have.some((a) => a.toLowerCase() === name.toLowerCase());
        return button(name, () => {
          state.shared.attendees = on ? have.filter((a) => a.toLowerCase() !== name.toLowerCase()) : [...have, name];
          sharedChanged();
          node.querySelector(`[data-name="${CSS.escape(name)}"]`)?.focus();
        }, { className: 'chip-btn person', ariaPressed: String(on) });
      }));
      chips.querySelectorAll('button').forEach((b) => { b.dataset.name = b.textContent; });
    };
    return node;
  }
  const allBlock = peopleBlock('For all');
  allPeople.append(allBlock);
  const blocks = [allBlock];

  function sharedChanged() {
    for (const b of blocks) b.paint();
    for (const id of ids()) paintChips(id);
    persistAll();
  }

  // --- one row per file
  function paintChips(id) {
    const row = rows.get(id);
    const names = peopleOf(state.shared, row.own);
    const mine = row.own.attendees?.on ?? [];
    const all = [...state.shared.attendees, ...mine.filter((m) => !state.shared.attendees.some((a) => a.toLowerCase() === m.toLowerCase()))]; // every chip keeps its place
    row.chips.replaceChildren(...all.map((name) => {
      const on = names.some((x) => x.toLowerCase() === name.toLowerCase());
      return button(name, () => {
        row.own.attendees = togglePerson(state.shared, row.own, name);
        paintChips(id);
        persist(id);
        [...row.chips.children].find((b) => b.dataset.name === name)?.focus();
      }, { className: 'chip-btn person', ariaPressed: String(on) });
    }));
    [...row.chips.children].forEach((b, i) => { b.dataset.name = all[i]; });
  }

  function moreFields(id) {
    const row = rows.get(id);
    const p = `sheet-${n}-${id.slice(0, 8)}`;
    const date = h('input', { type: 'datetime-local', id: `${p}-date`, value: row.own.recordedAt ?? '' });
    date.addEventListener('change', () => { row.own.recordedAt = date.value || undefined; persist(id); });
    const { options, value } = localeChoices(row.own.locales);
    const lang = h('select', { id: `${p}-lang` }, ...options.map((o) => new Option(o.text, o.value)));
    lang.value = row.own.locales ?? value;
    lang.addEventListener('change', () => { row.own.locales = lang.value; persist(id); });
    const type = h('select', { id: `${p}-type` }, new Option('Choose later', ''), ...types.map((t) => new Option(t.name, t.id)));
    type.value = row.own.typeId ?? state.shared.typeId ?? '';
    type.addEventListener('change', () => { row.own.typeId = type.value; persist(id); });
    const tags = createChipEditor({ id: `${p}-tags`, label: 'Tags', normalize: normalizeTag, max: 20, maxLength: 50, values: row.own.tags ?? state.shared.tags, onChange: () => { row.own.tags = tags.peek(); persist(id); } });
    const others = createChipEditor({ id: `${p}-people`, label: 'Other people for this file', noun: 'people', normalize: normalizeAttendee, max: 30, maxLength: 50, values: row.own.attendees?.on ?? [], onChange: () => { row.own.attendees = { off: row.own.attendees?.off ?? [], on: others.peek() }; paintChips(id); persist(id); } });
    row.editors = [tags, others];
    return h('div', { className: 'more-fields' },
      h('p', {}, h('label', { htmlFor: date.id, textContent: 'Recorded' }), date),
      h('p', {}, h('label', { htmlFor: lang.id, textContent: 'Language' }), lang),
      h('p', {}, h('label', { htmlFor: type.id, textContent: 'Output type' }), type),
      tags.element, others.element);
  }

  async function addRow(id) {
    const record = await outbox.get(id);
    if (!record || rows.has(id)) return;
    const draft = record.draft;
    const name = draft?.name ?? record.file?.name ?? 'Recording';
    const size = draft?.size ?? record.file?.size ?? 0;
    const row = { own: draft?.own ?? {}, name, size, editors: [] };
    if (draft?.started) state.started = true;
    if (draft?.shared && rows.size === 0) state.shared = { attendees: [], tags: [], typeId: '', ...draft.shared };
    rows.set(id, row);
    const title = h('input', { className: 'row-title', value: row.own.title ?? defaultTitle(name) });
    title.setAttribute('aria-label', `Title of ${name}`);
    title.addEventListener('input', () => { row.own.title = title.value.trim() === defaultTitle(name) ? undefined : title.value; persist(id); });
    row.chips = h('div', { className: 'chips' });
    const solo = peopleBlock('Who was there?');
    blocks.push(solo);
    row.block = solo;
    row.solo = h('div', { className: 'solo-people' }, h('p', { className: 'solo-label', textContent: 'Who was there?' }), solo);
    row.progress = h('progress', { max: 100, value: 0 });
    row.progress.setAttribute('aria-label', `Upload progress of ${name}`);
    row.state = h('span', { className: 'state', textContent: 'Waiting' });
    row.retry = button('Retry', () => { live[id] = {}; paint(id); upload(); }, { hidden: true, className: 'retry-btn', ariaLabel: `Retry ${name}` });
    row.remove = button('Remove', () => askRemove(id), { className: 'remove-btn', ariaLabel: `Remove ${name}` });
    row.voice = h('p', { className: 'tattle', hidden: true });
    const more = h('div', { hidden: true });
    const moreButton = button('More', () => {
      if (more.hidden) { more.replaceChildren(moreFields(id)); more.hidden = false; } else { more.hidden = true; row.editors = []; }
      moreButton.setAttribute('aria-expanded', String(!more.hidden));
    }, { className: 'more', ariaExpanded: 'false', ariaLabel: `More for ${name}` });
    row.el = h('section', { className: 'sheet-row', ariaLabel: name },
      h('div', { className: 'row-main' }, h('div', { className: 'row-name' }, title, h('span', { className: 'meta file-line', textContent: fileLine(name, size) })),
        h('div', { className: 'row-people' }, row.chips), h('div', { className: 'row-state' }, row.state, row.progress, row.retry, row.remove), moreButton),
      row.solo, row.voice, more);
    row.el.dataset.file = name;
    list.append(row.el);
    paintChips(id);
    solo.paint();
    row.more = more;
    await paint(id);
  }

  async function paint(id) {
    const row = rows.get(id);
    if (!row) return;
    const record = await outbox.get(id);
    if (!record) return dropRow(id); // removed here or in another tab
    const m = cardModel(record, 0, 1, live[id]);
    row.remove.hidden = !record.file;
    row.progress.value = m.percent;
    row.progress.hidden = m.state === 'failed';
    row.retry.hidden = m.state !== 'failed';
    row.state.textContent = { ...STATE_TEXT, uploading: `Uploading ${m.percent}%` }[m.state];
    if (live[id]?.percent >= 100 && row.voice.hidden) {
      row.voice.textContent = 'Psst. Got it. I will listen now.';
      row.voice.hidden = false;
    }
    const li = joined.querySelector(`li[data-id="${id}"] .state`);
    if (li) li.textContent = row.state.textContent;
    const partRemove = joined.querySelector(`li[data-id="${id}"] .remove-btn`);
    if (partRemove) partRemove.hidden = !record.file;
    refreshJoin();
  }

  async function askRemove(id) {
    const row = rows.get(id);
    if (!row || !(await confirmRemove(row.name))) return;
    // Set before the removal: the outbox or the channel can take the row away before discardUpload returns.
    const order = state.join ? state.order : ids();
    const at = order.indexOf(id);
    row.focusNext = [...order.slice(at + 1), ...order.slice(0, at).reverse()]; // the next rows, then the earlier ones
    const removed = await discardUpload(id, outbox);
    if (removed !== true) {
      delete row.focusNext;
      await paint(id); // uploaded while the question was open, or before it
      if (removed === 'uploaded') await tellUploaded(row.name);
      return;
    }
    await dropRow(id);
    status.textContent = `Removed ${row.name}.`;
    upload();
  }

  // Takes a removed file off the sheet and reads the join of the others again.
  async function dropRow(id) {
    const row = rows.get(id);
    if (!row) return;
    rows.delete(id);
    delete live[id];
    row.el.remove();
    blocks.splice(blocks.indexOf(row.block), 1);
    state.order = state.order.filter((x) => x !== id);
    if (state.join) {
      state.join = (await records()).some((r) => r?.join);
      joinBox.checked = state.join;
      await showJoin(state.join);
    }
    await relayout();
    persistAll();
    onIds(ids());
    if (row.focusNext) await focusAfterRemove(row.focusNext);
  }

  // The pressed button is gone: go to the Remove button of the next row that still has one, or to the heading.
  async function focusAfterRemove(next) {
    let target = heading;
    for (const id of next) {
      if (!rows.has(id) || !(await outbox.get(id))?.file) continue; // an uploaded file has no Remove button
      target = state.join ? joined.querySelector(`li[data-id="${id}"] .remove-btn`) : rows.get(id).remove;
      break;
    }
    if (document.activeElement === document.body) target.focus(); // not when the owner moved on meanwhile
  }

  // --- layout that depends on the number of files
  async function relayout() {
    const count = rows.size;
    const caught = count === 1 && await sourceIsShare();
    forAll.hidden = count < 2;
    allTitle.textContent = `For all ${countWord(count)}`;
    for (const row of rows.values()) { row.chips.parentElement.hidden = count < 2; row.solo.hidden = count > 1; }
    heading.textContent = caught ? 'Caught it' : count > 1 ? `${count} recordings coming in` : count === 1 ? 'Add a recording' : 'No recordings here';
    subline.textContent = count === 1 ? fileLine(rows.get(ids()[0]).name, rows.get(ids()[0]).size) : count === 0 ? 'Choose audio files to start.' : '';
    subline.hidden = !subline.textContent;
    root.classList.toggle('caught', caught);
    for (const row of rows.values()) {
      row.el.querySelector('.row-name .meta').hidden = count === 1;
      row.el.querySelector('input.row-title').setAttribute('aria-label', caught ? 'What was it?' : `Title of ${row.name}`);
    }
    list.classList.toggle('solo', count === 1);
    if (count === 1) { // the label of the title in the single sheet
      let label = list.querySelector('.title-label');
      label ??= h('p', { className: 'title-label' });
      label.textContent = caught ? 'What was it?' : 'Title';
      list.prepend(label);
    } else list.querySelector('.title-label')?.remove();
    startButton.textContent = count > 1 ? `Start all ${countWord(count)}` : 'Start';
    startButton.disabled = count === 0 || state.started;
    startNote.textContent = state.started ? '' : count > 1 ? 'They keep uploading while you do something else.' : '';
    joinRow.hidden = count < 2;
    for (const e of root.querySelectorAll('.sheet-body :is(input, select, button):not(.retry-btn, .remove-btn)')) e.disabled = state.started; // Retry and Remove stay
    pickInput.disabled = state.started;
    pickLabel.hidden = state.started;
    doneLink.hidden = !state.started || count === 1;
    refreshJoin();
  }

  // --- join: one recording from several parts, as before
  const records = () => Promise.all(ids().map((id) => outbox.get(id)));
  async function refreshJoin() {
    if (joinRow.hidden && rows.size < 2) return;
    const reason = joinBlock((await records()).filter(Boolean), joinBox.checked);
    joinBox.disabled = !!reason || state.started;
    joinWhy.textContent = reason;
  }

  function renderParts() {
    const ol = joined.querySelector('ol');
    ol.replaceChildren(...state.order.map((id, i) => {
      const row = rows.get(id);
      const buttons = [['Move up', -1], ['Move down', 1]].map(([label, delta]) => button(label, () => { state.order = move(state.order, i, delta); renderParts(); }, {
        ariaLabel: `${label}: ${row.name}`, disabled: i + delta < 0 || i + delta >= state.order.length,
      }));
      const li = h('li', { }, h('span', {}, h('strong', { textContent: row.name }), h('span', { className: 'meta', textContent: ` ${fileLine(row.name, row.size).slice(row.name.length)} · ` }), h('span', { className: 'state meta', textContent: row.state.textContent })), h('span', { className: 'row' }, ...buttons, button('Remove', () => askRemove(id), { className: 'remove-btn', ariaLabel: `Remove ${row.name}` })));
      li.dataset.id = id;
      return li;
    }));
  }

  async function showJoin(on) {
    joined.hidden = !on;
    list.hidden = on;
    joined.replaceChildren();
    if (!on) return;
    const title = h('input', { id: `sheet-jt-${n}`, value: state.joinTitle });
    title.addEventListener('input', () => { state.joinTitle = title.value; });
    const { options, value } = localeChoices();
    const lang = h('select', { id: `sheet-jl-${n}` }, ...options.map((o) => new Option(o.text, o.value)));
    lang.value = state.joinLocales || value;
    lang.addEventListener('change', () => { state.joinLocales = lang.value; });
    state.joinLocales = lang.value;
    joined.append(h('h2', { textContent: 'One recording' }), h('p', {}, h('label', { htmlFor: title.id, textContent: 'Title' }), title), h('p', {}, h('label', { htmlFor: lang.id, textContent: 'Language' }), lang), h('ol', { id: 'parts', className: 'parts' }));
    renderParts();
    state.order.forEach(paint);
  }

  // Part numbers follow the time order at the moment the switch goes on; a later Move only changes the order sent with Start.
  async function applyJoin(on) {
    joinBox.disabled = true;
    const recs = (await records()).filter(Boolean);
    const byFile = new Map(recs.map((r) => [r.file, r.localId]));
    state.join = on;
    state.order = on ? joinOrder(recs.map((r) => r.file)).map((f) => byFile.get(f)) : [];
    if (on) state.joinTitle = defaultTitle(rows.get(state.order[0]).name);
    for (const id of ids()) await outbox.setJoin(id, on ? { lead: state.order[0], part: state.order.indexOf(id) + 1 } : null);
    await abortUploads();
    await showJoin(on);
    joinBox.checked = on;
    for (const id of ids()) { live[id] = {}; paint(id); }
    upload();
    refreshJoin();
  }
  joinBox.addEventListener('change', () => applyJoin(joinBox.checked));

  // --- start
  async function startAll() {
    startButton.disabled = true;
    status.textContent = '';
    try {
      for (const row of rows.values()) for (const e of row.editors) e.getValues(); // a half-typed chip counts
      state.shared.tags = tagsEditor.getValues();
      if (state.join) {
        const values = { title: state.joinTitle, attendees: state.shared.attendees, tags: state.shared.tags, locales: state.joinLocales, type: state.shared.typeId };
        const parts = await Promise.all(state.order.map(async (id) => (await outbox.get(id)).join.part));
        await saveJoin(values, { lead: (await outbox.get(state.order[0])).join.lead, order: parts, outbox, api, nav });
      } else {
        for (const id of ids()) await savePayload(resolve(state.shared, rows.get(id).own), { localId: id, outbox, api, nav: single() ? nav : () => {} });
      }
      state.started = true;
      persistAll();
      await relayout();
      startNote.textContent = single() ? '' : 'Started. You can leave this page. The progress stays in the top bar.';
      if (single()) status.textContent = 'Saved on this device. Tatl sends it when the upload is done.';
      celebrate('saved', startButton);
    } catch {
      startButton.disabled = false;
      status.textContent = 'Start failed. The details are kept on this device. Try again.';
    }
  }

  // --- uploads
  // The page uploader and the service worker both report on this channel, also when another uploader had the file first.
  const upload = () => sync();
  const channel = new BroadcastChannel('tatl-upload');
  channel.onmessage = ({ data: { localId, sent, total, failed, removed, restart } }) => {
    if (!rows.has(localId)) return;
    if (removed || restart) { live[localId] = {}; return void paint(localId); }
    live[localId] = failed ? { failed: true } : { percent: Math.round((sent / total) * 100) };
    paint(localId);
  };
  const tick = setInterval(() => ids().forEach(paint), 2000); // the outbox is the truth for "uploaded"

  // --- more files
  async function add(newIds, refusedNames = []) {
    refused.textContent = refusedText(refusedNames);
    if (!newIds.length) return;
    if (state.join) { joinBox.checked = false; await applyJoin(false); }
    for (const id of newIds) await addRow(id);
    await relayout();
    onIds(ids());
    sharedChanged();
    upload();
  }
  async function addFiles(files, refusedNames = []) {
    const newIds = [];
    for (const file of files) newIds.push(await outbox.addToOutbox(file));
    await add(newIds, refusedNames);
  }
  pickInput.addEventListener('change', async () => {
    const { accepted, refused: no } = acceptFiles(pickInput.files);
    pickInput.value = '';
    await addFiles(accepted, no);
  });

  // --- start up
  (async () => {
    const [, typeRes, names] = await Promise.all([
      Promise.all(first.map((id) => addRow(id))),
      fetch('/api/types').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      loadSuggestions('attendees'),
    ]);
    if (!alive) return;
    types = typeRes;
    top = [...names].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)).slice(0, 6).map((s) => s.value);
    typeSelect.replaceChildren(new Option('Choose later', ''), ...types.map((t) => new Option(t.name, t.id)));
    if (!state.shared.typeId && types.length === 1) state.shared.typeId = types[0].id;
    typeSelect.value = state.shared.typeId;
    mountTags();
    const recs = (await records()).filter(Boolean);
    // One part of a larger join is no join: the sheet would send an order with only that part.
    const [only] = recs;
    const partial = recs.length === 1 && only.join
      && (only.join.lead !== only.localId || (await outbox.all()).some((r) => r.localId !== only.localId && r.join?.lead === only.join.lead));
    if (recs.length && !partial && recs.every((r) => r.join)) { // a reload keeps the join
      state.join = true;
      joinBox.checked = true;
      state.order = recs.sort((a, b) => a.join.part - b.join.part).map((r) => r.localId);
      state.joinTitle = defaultTitle(rows.get(state.order[0]).name);
      await showJoin(true);
    }
    await relayout();
    sharedChanged();
    onIds(ids());
    upload();
  })();

  return {
    addFiles,
    ids,
    get started() { return state.started; },
    unmount: () => { alive = false; channel.close(); clearInterval(tick); host.replaceChildren(); },
  };
}
