// The add sheet: one sheet for all files of an upload. Text from files and the owner goes in with textContent.
import * as outbox from './outbox.js';
import { recordingApi } from './sync.js';
import { sync } from './sync-boot.js';
import { abortUploads } from './upload.js';
import { discardUpload, confirmRemove, tellUploaded } from './discard.js';
import { createChipEditor } from './chip-editor.js';
import { loadSuggestions, normalizeAttendee, normalizeTag } from './chips.js';
import { localeChoices } from './recording-form.js';
import { savePayload, saveJoin, defaultTitle, joinOrder, move, joinBlock, cardModel, fileLine, sizeText, countWord, acceptFiles } from './add-page.js';
import { resolve, peopleOf, togglePerson } from './add-resolve.js';
import { saved } from './light-boot.js';

const ACCEPT = '.m4a,.mp3,.wav,.aac,audio/mp4,audio/mpeg,audio/wav,audio/ogg,audio/opus,audio/aac,audio/webm';
const STATE_TEXT = { waiting: 'Waiting', uploaded: 'Uploaded', failed: 'Upload failed' };
const MOOD = { uploaded: ['done', 'g-check'], failed: ['trouble', 'g-failed'] }; // else listen, with sound bars
const light = () => import('./light.js'); // on demand: the fairy is no part of the first paint
const MOST_CHIPS = 6; // more types than this are a select
const json = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })
  .then((r) => { if (!r.ok) throw new Error(String(r.status)); });

const h = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k !== null && k !== undefined));
  return node;
};
const button = (text, onClick, props = {}) => h('button', { type: 'button', textContent: text, onclick: onClick, ...props });
const glyph = (name) => h('span', { className: `glyph ${name}`, ariaHidden: 'true' });
const iconButton = (name, label, onClick, className) => h('button', { type: 'button', onclick: onClick, className: `icon-btn ${className}`, ariaLabel: label, title: label }, glyph(name));

const DRAG_GONE_MS = 700; // dragover repeats at most 550 ms apart while files are over the window: when it stops, they are gone
const HOLD_MS = 600000; // she stays in the frame as long as it does: her seat leaves the page with it
const CATCH_MS = 1600; // at the first file, then she goes on to where the sheet wants her

/**
 * Calls onFiles(files, refusedNames) for files dropped anywhere on the page. While files are over the window, a frame
 * covers the page and she comes to the half of the pointer. takes() is false when a dropped file would not be taken.
 */
export function listenForDrops(onFiles, takes = () => true) {
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  let veil = null;
  let away = 0;
  const hide = () => { clearTimeout(away); veil?.remove(); veil = null; };
  let own = false; // a drag that starts in the page brings no file from outside, also when the browser says 'Files'
  document.addEventListener('dragstart', (e) => {
    if (e.defaultPrevented) return;
    own = true;
    e.target.addEventListener('dragend', () => { own = false; }, { once: true }); // on the node: it may have left the page
  });
  function show(x) {
    if (!veil) {
      const spot = () => { const e = h('span', { className: 'drop-spot', ariaHidden: 'true' }); e.dataset.perch = ''; return e; };
      veil = h('div', { className: 'drop-veil' }, spot(), spot(), h('p', { className: 'tattle', textContent: 'Let go. I catch it.' }), h('p', { className: 'meta', textContent: 'm4a, mp3, wav or aac' }));
      veil.dataset.mood = 'listen';
      document.body.append(veil);
    }
    const side = x < innerWidth / 2 ? '0' : '1';
    if (veil.dataset.side === side) return;
    veil.dataset.side = side;
    light().then(({ moment }) => { if (veil?.dataset.side === side) moment(veil.children[side], 'listen', HOLD_MS, { size: 88 }); });
  }
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (own || !takes()) return;
    show(e.clientX);
    clearTimeout(away);
    away = setTimeout(hide, DRAG_GONE_MS);
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hide();
    if (own) return;
    const { accepted, refused } = acceptFiles(e.dataTransfer.files);
    onFiles(accepted, refused);
  });
}

/** The line that names the refused files. */
export const refusedText = (names) => (names.length ? `Not added: ${names.join(', ')}. Only m4a, mp3, wav and aac.` : '');

let uid = 0;
const KEEP_OPEN = 'Keep Tatl open until the upload is done.'; // without SyncManager only the open page uploads, also after Start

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

  // --- layout: the files first, then what is true for all of them, then the bar that stays in sight
  const root = h('div', { className: 'sheet' });
  const heading = h('h1', { tabIndex: -1 }); // takes the focus when the owner removed the last row
  const pickInput = h('input', { type: 'file', multiple: true, accept: ACCEPT, className: 'vh', id: `sheet-pick-${n}`, tabIndex: -1, ariaHidden: 'true' });
  const pickButton = h('button', { type: 'button', className: 'btn text add-more', onclick: () => pickInput.click() }, glyph('g-plus'), 'Add more');
  const head = h('div', { className: 'sheet-head' }, heading, pickInput, pickButton);
  const refused = h('p', { className: 'meta refused', role: 'status' });
  const nonePerch = h('span', { className: 'add-perch', ariaHidden: 'true' });
  nonePerch.dataset.perch = '';
  const none = h('div', { className: 'add-none', hidden: true }, nonePerch,
    h('p', { className: 'tattle', textContent: 'Bring me a recording.' }),
    h('button', { type: 'button', className: 'primary add-choose', onclick: () => pickInput.click() }, glyph('g-plus'), 'Choose files'),
    h('p', { className: 'meta' }, h('span', { className: 'wide-only', textContent: 'or drop them anywhere: m4a, mp3, wav, aac' }), h('span', { className: 'phone-only', textContent: 'm4a, mp3, wav or aac' })));

  const list = h('div', { className: 'sheet-list' });
  const joined = h('div', { className: 'joined', hidden: true });
  const joinBox = h('input', { type: 'checkbox', role: 'switch', id: 'join' });
  const joinWhy = h('span', { className: 'meta' });
  const joinRow = h('p', { className: 'join-row', hidden: true }, h('label', { className: 'switch', htmlFor: joinBox.id }, joinBox, ' Join into one recording'), ' ', joinWhy);
  const oneTitle = h('p', { className: 'sheet-one', hidden: true }); // one file: its title, above the people
  const oneExtra = h('div', { className: 'sheet-extra', hidden: true }); // one file: when and in which language

  // --- people: one block, its choice fills every file
  const peopleInput = h('input', { type: 'text', autocomplete: 'off', enterKeyHint: 'done', maxLength: 50, placeholder: 'Add a name' });
  peopleInput.setAttribute('aria-label', 'Add a name');
  const peopleChips = h('div', { className: 'chips' });
  function addName() {
    const name = normalizeAttendee(peopleInput.value);
    if (!name) return;
    peopleInput.value = '';
    if (!state.shared.attendees.some((a) => a.toLowerCase() === name.toLowerCase())) state.shared.attendees = [...state.shared.attendees, name];
    sharedChanged();
  }
  peopleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addName(); } });
  peopleInput.addEventListener('blur', addName);
  function paintPeople() {
    const have = state.shared.attendees;
    const names = [...have, ...top.filter((t) => !have.some((a) => a.toLowerCase() === t.toLowerCase()))];
    peopleChips.replaceChildren(...names.map((name) => {
      const on = have.some((a) => a.toLowerCase() === name.toLowerCase());
      return button(name, () => {
        state.shared.attendees = on ? have.filter((a) => a.toLowerCase() !== name.toLowerCase()) : [...have, name];
        sharedChanged();
        peopleChips.querySelector(`[data-name="${CSS.escape(name)}"]`)?.focus();
      }, { className: 'chip-btn person', ariaPressed: String(on) });
    }));
    peopleChips.querySelectorAll('button').forEach((b) => { b.dataset.name = b.textContent; });
  }

  let tagsEditor;
  const typeSelect = h('select', { id: `sheet-type-${n}` });
  typeSelect.addEventListener('change', () => { state.shared.typeId = typeSelect.value; persistAll(); });
  const typeField = h('div', { className: 'type-field' });
  // One press per type, up to six. With two types or more, "Choose later" is a chip of its own and the start choice.
  function mountType() {
    typeSelect.replaceChildren(new Option('Choose later', ''), ...types.map((t) => new Option(t.name, t.id)));
    typeSelect.value = state.shared.typeId;
    if (types.length > MOST_CHIPS) return typeField.replaceChildren(h('p', {}, h('label', { htmlFor: typeSelect.id, textContent: 'Type' }), typeSelect));
    const chips = [...(types.length === 1 ? [] : [{ id: '', name: 'Choose later' }]), ...types].map(({ id, name }) => {
      const chip = button(name, () => { state.shared.typeId = id; paintType(); persistAll(); }, { className: 'chip-btn' });
      chip.dataset.type = id;
      return chip;
    });
    typeField.replaceChildren(h('div', { className: 'type-block', role: 'group', ariaLabel: 'Type' }, h('h3', { textContent: 'Type' }), h('div', { className: 'chips' }, ...chips)));
    paintType();
  }
  function paintType() {
    typeSelect.value = state.shared.typeId;
    for (const chip of typeField.querySelectorAll('[data-type]')) chip.ariaPressed = String(chip.dataset.type === state.shared.typeId);
  }
  const allTitle = h('h2');
  const later = h('p', { className: 'meta', textContent: 'You can also do this later.' });
  const forAll = h('section', { className: 'for-all' }, allTitle,
    h('div', { className: 'people-block', role: 'group', ariaLabel: 'Who was there?' }, h('h3', { textContent: 'Who was there?' }), peopleChips, peopleInput),
    h('div', { className: 'tags-slot' }),
    typeField,
    later);

  function mountTags() { // again after a draft is read
    tagsEditor = createChipEditor({ id: `sheet-tags-${n}`, label: 'Tags', normalize: normalizeTag, max: 20, maxLength: 50, values: state.shared.tags, onChange: () => { state.shared.tags = tagsEditor.peek(); persistAll(); } });
    forAll.querySelector('.tags-slot').replaceChildren(tagsEditor.element);
  }

  const startButton = button('Start', () => startAll(), { className: 'primary start' });
  const perch = h('span', { className: 'sheet-perch', ariaHidden: 'true' }); // the fairy waits here, at Start
  perch.dataset.perch = '';
  const doneLink = h('a', { className: 'btn', href: '/', textContent: 'Done', hidden: true });
  const startNote = h('span', { className: 'meta sheet-note' });
  const status = h('p', { role: 'status', className: 'sheet-status' });
  const body = h('div', { className: 'sheet-body' }, list, joined, joinRow, oneTitle, forAll, oneExtra);
  const actions = h('div', { className: 'sheet-actions' }, perch, startButton, doneLink);
  const foot = h('div', { className: 'sheet-foot' }, actions, status); // stays in view
  // Under 700 px the bar has only her seat and the buttons: the sentence stands above it, in the page.
  const phone = matchMedia('(max-width: 699px)');
  const placeNote = () => { if (phone.matches) body.append(startNote); else actions.prepend(startNote); };
  placeNote();
  phone.addEventListener('change', placeNote);
  mountTags();
  root.append(head, refused, none, body, foot);
  host.replaceChildren(root);

  function sharedChanged() {
    paintPeople();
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

  // What one file can have of its own: when and in which language, and with more files also people, tags and type.
  function whenFields(id) {
    const row = rows.get(id);
    const p = `sheet-${n}-${id.slice(0, 8)}`;
    const date = h('input', { type: 'datetime-local', id: `${p}-date`, value: row.own.recordedAt ?? '' });
    date.addEventListener('change', () => { row.own.recordedAt = date.value || undefined; persist(id); });
    const { options, value } = localeChoices(row.own.locales);
    const lang = h('select', { id: `${p}-lang` }, ...options.map((o) => new Option(o.text, o.value)));
    lang.value = row.own.locales ?? value;
    lang.addEventListener('change', () => { row.own.locales = lang.value; persist(id); });
    return [h('p', {}, h('label', { htmlFor: date.id, textContent: 'Recorded' }), date), h('p', {}, h('label', { htmlFor: lang.id, textContent: 'Language' }), lang)];
  }

  function moreFields(id) {
    const row = rows.get(id);
    const p = `sheet-${n}-${id.slice(0, 8)}`;
    const type = h('select', { id: `${p}-type` }, new Option('Choose later', ''), ...types.map((t) => new Option(t.name, t.id)));
    type.value = row.own.typeId ?? state.shared.typeId ?? '';
    type.addEventListener('change', () => { row.own.typeId = type.value; persist(id); });
    const tags = createChipEditor({ id: `${p}-tags`, label: 'Tags of this one', noun: 'tags', normalize: normalizeTag, max: 20, maxLength: 50, values: row.own.tags ?? state.shared.tags, onChange: () => { row.own.tags = tags.peek(); persist(id); } });
    const others = createChipEditor({ id: `${p}-people`, label: 'Other people for this file', noun: 'people', normalize: normalizeAttendee, max: 30, maxLength: 50, values: row.own.attendees?.on ?? [], onChange: () => { row.own.attendees = { off: row.own.attendees?.off ?? [], on: others.peek() }; paintChips(id); persist(id); } });
    row.editors = [tags, others];
    return h('div', { className: 'more-fields' },
      h('div', { className: 'row-people' }, h('p', { className: 'field-label', textContent: 'Who was there in this one' }), row.chips),
      others.element, tags.element,
      h('p', {}, h('label', { htmlFor: type.id, textContent: 'Type' }), type),
      ...whenFields(id));
  }

  function closeMore(row) {
    row.more.hidden = true;
    row.more.replaceChildren();
    row.editors = [];
    row.moreButton.setAttribute('aria-expanded', 'false');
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
    row.title = h('input', { className: 'row-title', id: `sheet-title-${n}-${id.slice(0, 8)}`, value: row.own.title ?? defaultTitle(name) });
    row.title.addEventListener('input', () => { row.own.title = row.title.value.trim() === defaultTitle(name) ? undefined : row.title.value; persist(id); });
    row.chips = h('div', { className: 'chips' });
    row.progress = h('progress', { max: 100, value: 0, className: 'vh' });
    row.progress.setAttribute('aria-label', `Upload progress of ${name}`);
    row.icon = glyph('g-listening');
    row.ring = h('span', { className: 'ring' }, row.icon, row.progress);
    row.state = h('span', { className: 'state', textContent: 'Waiting' });
    row.retry = button('Try again', () => { live[id] = {}; paint(id); upload(); }, { hidden: true, className: 'btn text retry-btn', ariaLabel: `Try again: ${name}` });
    row.remove = iconButton('g-delete', `Remove ${name}`, () => askRemove(id), 'remove-btn');
    row.voice = h('span', { className: 'file-name', textContent: name }); // instead of the title input, when that stands on its own
    row.line = h('span', { className: 'meta file-line' });
    row.main = h('div', { className: 'row-name' });
    row.more = h('div', { className: 'row-more', hidden: true });
    row.spot = h('span', { className: 'row-spot', ariaHidden: 'true' }); // she catches the file here
    row.spot.dataset.perch = '';
    row.moreButton = iconButton('g-chevron-right', `More for ${name}`, () => {
      if (!row.more.hidden) return closeMore(row);
      row.more.replaceChildren(moreFields(id));
      row.more.hidden = false;
      row.moreButton.setAttribute('aria-expanded', 'true');
    }, 'more');
    row.moreButton.setAttribute('aria-expanded', 'false');
    row.el = h('section', { className: 'sheet-row', ariaLabel: name },
      row.ring, row.main, row.spot, h('div', { className: 'row-state' }, row.state, row.retry), h('div', { className: 'row-ends' }, row.moreButton, row.remove), row.more);
    row.el.dataset.file = name;
    list.append(row.el);
    paintChips(id);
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
    const [mood, icon] = MOOD[m.state] ?? ['listen', 'g-listening'];
    row.el.dataset.mood = mood;
    row.icon.className = `glyph ${icon}`;
    row.ring.style.setProperty('--p', m.state === 'failed' ? 0 : m.percent);
    row.retry.hidden = m.state !== 'failed';
    row.state.textContent = { ...STATE_TEXT, uploading: `Uploading ${m.percent}%` }[m.state];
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
  // With one file left, the shared fields are its fields: what it had for itself moves there, so the page shows what is sent.
  function foldOwn({ own }) {
    if (own.attendees) state.shared.attendees = peopleOf(state.shared, own);
    if (own.tags) { state.shared.tags = own.tags; mountTags(); }
    if (own.typeId !== undefined) { state.shared.typeId = own.typeId; paintType(); }
    delete own.attendees;
    delete own.tags;
    delete own.typeId;
  }

  async function relayout() {
    const count = rows.size;
    const one = count === 1;
    const caught = one && await sourceIsShare();
    const [onlyId] = ids();
    const only = rows.get(onlyId);
    if (one) foldOwn(only);
    if (!count) state.started = false;
    root.classList.toggle('without-files', !count);
    none.hidden = count > 0;
    body.hidden = foot.hidden = !count;
    (count ? foot : root).append(status);
    paintPeople();
    heading.textContent = caught ? 'Caught it' : count > 1 ? (state.join ? `One recording, ${count} parts` : `${count} recordings`) : one ? 'Add a recording' : 'No recordings here';
    forAll.hidden = count === 0;
    allTitle.hidden = later.hidden = count < 2;
    allTitle.textContent = state.join ? 'About the whole' : count === 2 ? 'For both' : `For all ${countWord(count)}`;
    for (const row of rows.values()) {
      if (one) closeMore(row);
      row.moreButton.hidden = one;
      row.line.textContent = one ? sizeText(row.size) : fileLine(row.name, row.size);
      const lead = one ? row.voice : row.title;
      if (row.main.firstChild !== lead) row.main.replaceChildren(lead, row.line); // a moved input loses the focus and what is being typed
      if (!one) row.title.setAttribute('aria-label', `Title of ${row.name}`);
    }
    oneTitle.hidden = oneExtra.hidden = !one;
    if (one) {
      only.title.removeAttribute('aria-label'); // the label names it
      if (only.title.parentElement !== oneTitle) {
        oneTitle.replaceChildren(h('label', { htmlFor: only.title.id }), only.title);
        oneExtra.replaceChildren(...whenFields(onlyId));
      }
      oneTitle.firstChild.textContent = caught ? 'What was it?' : 'Title';
    } else { oneTitle.replaceChildren(); oneExtra.replaceChildren(); }
    startButton.textContent = count === 2 ? 'Start both' : count > 2 ? `Start all ${count}` : 'Start';
    startButton.disabled = count === 0 || state.started;
    startNote.textContent = !count ? ''
      : !('SyncManager' in window) ? KEEP_OPEN
        : state.started ? '' : `${one ? 'It keeps' : 'They keep'} uploading while you do something else.`;
    joinRow.hidden = count < 2;
    for (const e of root.querySelectorAll('.sheet-body :is(input, select, button):not(.retry-btn, .remove-btn)')) { // Retry and Remove stay
      if (state.started || !e.closest('.parts')) e.disabled = state.started; // Move up and Move down know their own ends
    }
    pickInput.disabled = state.started;
    pickButton.hidden = !count || state.started;
    doneLink.hidden = !state.started || one;
    const seated = count > 0 && !state.started;
    const [at, mood, size] = !count ? [nonePerch, 'rest', 88] : seated ? [perch, 'ask'] : [null, 'rest'];
    light().then(({ seat }) => { if (alive) seat(at, mood, size && { size }); });
    refreshJoin();
  }

  function catchFile(id) {
    light().then(({ moment }) => { const row = rows.get(id); if (alive && row && !state.started && !state.join) moment(row.spot, 'listen', CATCH_MS); });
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
      const li = h('li', { }, h('span', {}, h('strong', { textContent: row.name }), h('span', { className: 'meta', textContent: ` ${sizeText(row.size)} · ` }), h('span', { className: 'state meta', textContent: row.state.textContent })), h('span', { className: 'row' }, ...buttons, iconButton('g-delete', `Remove ${row.name}`, () => askRemove(id), 'remove-btn')));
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
    joined.append(h('p', {}, h('label', { htmlFor: title.id, textContent: 'Title' }), title), h('p', {}, h('label', { htmlFor: lang.id, textContent: 'Language' }), lang), h('ol', { id: 'parts', className: 'parts' }));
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
    await relayout();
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
      if (!single()) startNote.textContent = 'SyncManager' in window ? 'Started. You can leave this page. The progress stays in the top bar.' : `Started. ${KEEP_OPEN}`;
      if (single()) status.textContent = 'Saved on this device. Tatl sends it when the upload is done.';
      saved(startButton);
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
    catchFile(newIds[0]);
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
  if (!first.length) relayout();
  (async () => {
    const [, typeRes, names] = await Promise.all([
      Promise.all(first.map((id) => addRow(id))),
      fetch('/api/types').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      loadSuggestions('attendees'),
    ]);
    if (!alive) return;
    types = typeRes;
    top = [...names].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)).slice(0, 6).map((s) => s.value);
    if (!state.shared.typeId && types.length === 1) state.shared.typeId = types[0].id;
    mountType();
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
    if (first.length) catchFile(first[0]); // files that came with the page, as after a drop on a narrow home page
    sharedChanged();
    onIds(ids());
    upload();
  })();

  return {
    addFiles,
    ids,
    get started() { return state.started; },
    unmount: () => { alive = false; phone.removeEventListener('change', placeNote); channel.close(); clearInterval(tick); host.replaceChildren(); },
  };
}
