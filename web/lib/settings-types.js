// "What I write": the list of types, and one editor at a time (#types/<id>, #types/new). "Try it" writes a finished recording with
// the text in the field, saved or not. The trial runs on the server: leaving does not stop it, and the result is there later.
import { save, copy, remove } from './types-page.js';
import { pollDelay } from './live.js';
import { reasonSentence, formatWhen } from './status.js';
import { setOutputHtml } from './output-html.js';
import { h, btn, field, recordings } from './settings-dom.js';

const NAME_MAX = 60;
const INSTR_MAX = 20000;
const STATUS_MAX = 80;
const TRIAL_KEY = 'tatl.trial'; // the id of the type that the last trial was for: not a secret
const api = (method, path, body) => fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });

const RULES = 'I always add my own rules: language, accuracy and questions.';
const glyph = (name) => h('span', { className: `glyph g-${name}`, ariaHidden: 'true' });
const firstLine = (text) => text.trim().split('\n')[0];

export function typesCard({ setTimer = (f, ms) => setTimeout(f, ms) } = {}) {
  let types = null; // in the order of the list, null until loaded
  let finished = []; // the finished recordings, newest first: the choices of "Try it"
  let noneFinished = false;
  let sub = ''; // the part of the address after "types/": '' is the list
  let editing = null; // the editor on screen: { key, trialHost, tryBtn, title }
  let seq = 0; // a new trial or a new poll replaces the earlier one
  let tied = null; // the type that the trial result is of
  let working = false; // a trial is running: one at a time
  const view = h('div', { className: 'set-types' });
  const status = h('p', { role: 'status', id: 'types-status' });
  const trialLine = h('p', { role: 'status', className: 'set-trial-line' });
  const perch = h('span', { className: 'set-trial-perch', ariaHidden: 'true' });
  perch.dataset.perch = '';
  const trialBody = h('div', { className: 'set-trial-body' });
  const trial = h('div', { className: 'set-trial', hidden: true }, h('div', { className: 'set-trial-now' }, perch, trialLine), trialBody);
  const root = h('section', { className: 'card set-card set-wide', id: 'types' }, h('h2', { textContent: 'What I write' }), view, status);

  const send = (name, detail) => root.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));
  const go = (route, how) => send('tatl:go', { route, ...how });
  const place = (key) => { tied = key; sessionStorage.setItem(TRIAL_KEY, key ?? ''); if (editing?.key === key) editing.trialHost.append(trial); };
  const showTrial = (line, { html, writing = false } = {}) => {
    trial.hidden = false;
    trial.dataset.state = writing ? 'testing' : 'idle'; // she sits at it while it is written
    perch.hidden = !writing;
    trialLine.textContent = line;
    if (html === undefined) trialBody.replaceChildren(); else setOutputHtml(trialBody, html);
    send('tatl:seat');
  };
  const busy = (on) => { working = on; if (editing?.tryBtn) editing.tryBtn.disabled = on; };
  const answer = (t) => {
    if (t.state === 'ready') showTrial(`A trial with ${t.title}. The recording did not change.`, { html: t.html });
    else showTrial(`The trial failed: ${reasonSentence(t.reason)} The recording did not change.`);
    busy(false);
  };

  async function poll(mine, titleOf) {
    const response = await api('GET', '/api/types/try').catch(() => null);
    if (mine !== seq) return;
    if (response?.ok) {
      const t = await response.json();
      if (mine !== seq) return;
      if (t.state === 'ready' || t.state === 'failed') return answer(t);
    } else if (!response || response.status !== 404) { showTrial('I could not read the trial. Try again.'); busy(false); return; }
    showTrial(`Writing a trial with ${titleOf}…`, { writing: true });
    setTimer(() => poll(mine, titleOf), pollDelay(false));
  }

  async function tryIt(key, text, recordingId) {
    const mine = ++seq;
    place(key);
    busy(true);
    showTrial('Starting the trial…', { writing: true });
    const response = await api('POST', '/api/types/try', { recordingId: recordingId || null, instructions: text }).catch(() => null);
    if (mine !== seq) return;
    if (response?.status === 202) { const t = await response.json(); poll(mine, t.title); return; }
    busy(false);
    showTrial(response?.status === 409 ? 'A trial needs a finished recording and a Claude token.' : response?.status === 400 ? 'Write some text first, at most 20000 characters.' : 'The trial did not start. Try again.');
  }

  function row(href, label, onPress, ...kids) {
    const link = h('a', { className: 'type-row list-row', href }, ...kids);
    link.setAttribute('aria-label', label);
    link.addEventListener('click', (event) => {
      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return; // a new tab
      event.preventDefault();
      onPress();
    });
    return link;
  }

  function list() {
    const rows = types.map((t) => row(`#types/${t.id}`, t.name, () => go(`types/${t.id}`),
      h('span', { className: 'type-text' }, h('strong', { textContent: t.name }), h('span', { textContent: firstLine(t.instructions) })), glyph('chevron-right')));
    const add = row('#types/new', 'Add a type', () => go('types/new'), glyph('plus'), h('span', { className: 'type-text' }, h('strong', { textContent: 'Add a type' })));
    add.classList.add('type-add');
    return [h('p', { className: 'muted', textContent: 'Each type is a kind of text that I can make from a recording.' }), h('div', { className: 'type-list' }, ...rows, add)];
  }

  function editor(type) {
    let id = type?.id ?? null;
    const dom = `type-${id ?? 'new'}`;
    const name = h('input', { id: `${dom}-name`, maxLength: NAME_MAX, required: true, value: type?.name ?? '' });
    const instr = h('textarea', { id: `${dom}-instr`, rows: 12, maxLength: INSTR_MAX, value: type?.instructions ?? '' });
    const line = h('input', { id: `${dom}-status`, maxLength: STATUS_MAX, value: type?.statusLine ?? '' });
    const fields = [name, instr, line];
    for (const el of fields) el.defaultValue = el.value;
    const errs = ['name', 'instr', 'status'].map((n) => h('p', { role: 'alert', id: `${dom}-${n}-err` }));
    const form = h('form', { id: `${dom}-form`, noValidate: true },
      field(name.id, 'Name', name), errs[0],
      field(instr.id, 'What should be in it?', instr, RULES), errs[1],
      field(line.id, 'What I say while I write', line), errs[2]);

    const self = { key: id ?? 'new', title: type?.name ?? 'A new type' };
    const trialHost = h('div');
    let tryPart;
    if (noneFinished) tryPart = h('p', { className: 'muted', textContent: 'You need one finished recording for this.' });
    else {
      const pick = h('select', { id: `${dom}-on` }, h('option', { value: '', textContent: 'The last finished recording' }),
        ...finished.map((r) => h('option', { value: r.id, textContent: `${r.title || 'Untitled'} (${formatWhen(r.recordedAt ?? r.uploadedAt, { time: false })})` })));
      pick.setAttribute('aria-label', 'Recording');
      self.tryBtn = btn('Try it', () => tryIt(self.key, instr.value, pick.value));
      self.tryBtn.disabled = working;
      tryPart = h('div', { className: 'set-trial-row' }, pick, self.tryBtn);
    }
    self.trialHost = trialHost;

    const note = h('p', { role: 'alert', className: 'type-note' });
    const unsaved = h('span', { className: 'type-unsaved', textContent: 'Not saved yet' });
    const saveBtn = h('button', { type: 'submit', className: 'primary', textContent: 'Save' });
    saveBtn.setAttribute('form', form.id);
    const reset = () => { for (const el of fields) el.value = el.defaultValue; };
    const close = () => { reset(); go('types', { up: true }); };
    const copyBtn = btn('Make a copy', async () => {
      if (!await new Promise((yes) => send('tatl:leave', yes))) return; // the copy is of the saved text
      const r = await copy(id, { api }).catch(() => ({ ok: false }));
      if (!r.ok) { note.textContent = 'Copy failed.'; return; }
      types.splice(types.findIndex((t) => t.id === id) + 1, 0, r.type);
      if (editing === self) go(`types/${r.type.id}`, { replace: true });
      else if (!sub) draw();
    }, 'quiet');
    const deleteBtn = btn('Delete', () => { ask(true); keep.focus(); }, 'quiet type-delete');
    const question = h('strong');
    const keep = btn('Keep', () => { ask(false); deleteBtn.focus(); });
    const yes = btn('Delete', async () => {
      const r = await remove(id, { api }).catch(() => ({ ok: false }));
      ask(false);
      if (r.inUse !== undefined) note.textContent = `${recordings(r.inUse)} still ${r.inUse === 1 ? 'waits' : 'wait'} for this type. It cannot go yet.`;
      else if (!r.ok) note.textContent = 'Delete failed.';
      else {
        if (tied === id) { seq++; trial.hidden = true; trial.remove(); busy(false); }
        types = types.filter((t) => t.id !== id);
        status.textContent = `${self.title} is deleted.`;
        if (editing === self) close();
        else if (!sub) draw();
      }
    }, 'danger');
    const confirmBox = h('div', { className: 'type-confirm', hidden: true }, question, keep, yes);
    const cancel = btn('Cancel', () => go('types', { up: true }), 'quiet'); // typed text: the page asks first
    const acts = h('div', { className: 'type-acts' }, deleteBtn, copyBtn, cancel, unsaved, saveBtn);
    const bar = h('div', { className: 'action-bar type-bar' }, note, status, confirmBox, acts); // the bar covers what comes after it
    function ask(on) { note.textContent = ''; question.textContent = `Delete ${self.title}?`; confirmBox.hidden = !on; acts.hidden = on; }

    const changed = () => {
      const dirty = fields.some((el) => el.value !== el.defaultValue);
      saveBtn.hidden = unsaved.hidden = !dirty;
      deleteBtn.hidden = copyBtn.hidden = !id;
      cancel.hidden = !!id;
      line.placeholder = `Writing ${name.value.trim() || 'it up'}`;
    };
    for (const el of fields) el.addEventListener('input', () => { errs[fields.indexOf(el)].textContent = ''; note.textContent = ''; status.textContent = ''; changed(); });
    changed();

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (saveBtn.disabled) return;
      saveBtn.disabled = true; // one POST for a new type
      const sent = fields.map((el) => el.value);
      const r = await save({ id, name: sent[0], instructions: sent[1], statusLine: sent[2] }, { api }).catch(() => ({ name: 'Save failed.' }));
      const created = r.ok && !id ? await r.response.json().catch(() => null) : null;
      saveBtn.disabled = false;
      errs[0].textContent = r.name ?? ''; errs[1].textContent = r.instructions ?? ''; errs[2].textContent = r.statusLine ?? '';
      if (!r.ok) return;
      fields.forEach((el, i) => { el.defaultValue = sent[i]; });
      const stored = { name: sent[0].trim(), instructions: sent[1], statusLine: sent[2] };
      if (id) Object.assign(types.find((t) => t.id === id) ?? {}, stored);
      else if (created?.id) {
        id = created.id;
        types.push({ ...stored, ...created });
        if (tied === 'new') place(self.key = id); else self.key = id;
        if (editing === self) { sub = id; go(`types/${id}`, { replace: true }); }
      }
      self.title = stored.name;
      status.textContent = `Saved ${stored.name}.`;
      if (editing === self) send('tatl:title', stored.name);
      else if (!sub) draw(); // the list came back while this was on its way
      changed();
    });

    const back = row('#types', 'All types', () => go('types', { up: true }), glyph('back'), h('span', { textContent: 'All types' }));
    back.className = 'type-back';
    editing = self;
    if (tied === self.key) trialHost.append(trial);
    return [h('div', { className: 'set-type' }, back, form,
      h('div', { className: 'type-try' }, h('h3', { textContent: 'Try it' }), noneFinished ? '' : h('p', { className: 'muted', textContent: 'I use the words above, saved or not.' }), tryPart, trialHost),
      bar)];
  }

  function draw() {
    editing = null;
    if (!types) return view.replaceChildren();
    if (!sub) {
      root.append(status); // out of the bar of the editor that closes, with its message
      return view.replaceChildren(...list());
    }
    const type = types.find((t) => t.id === sub);
    if (!type && sub !== 'new') return go('types', { replace: true }); // an old address
    status.textContent = ''; // the message was of the editor before
    view.replaceChildren(...editor(type));
  }

  /** The page shows the part of the address after "types/". Returns the heading of an editor. The same part keeps its typed text. */
  root.route = (part) => {
    if (part !== sub || !view.firstChild) {
      sub = part;
      draw();
    }
    return editing?.title;
  };

  (async () => {
    const [loaded, recs] = await Promise.all([api('GET', '/api/types').catch(() => null), api('GET', '/api/recordings').catch(() => null)]);
    if (recs?.ok) {
      finished = (await recs.json()).filter((r) => r.state === 'Done').sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''));
      noneFinished = !finished.length;
    }
    if (!loaded?.ok) { status.textContent = 'Could not load the types.'; return; }
    types = await loaded.json();
    draw();
    if (editing) send('tatl:title', editing.title);
    send('tatl:seat');
    // A trial that started earlier: show it in the editor that started it.
    const before = seq;
    const old = await api('GET', '/api/types/try').catch(() => null);
    if (!old?.ok || before !== seq) return;
    const t = await old.json();
    const stored = sessionStorage.getItem(TRIAL_KEY);
    const key = stored === 'new' || types.some((x) => x.id === stored) ? stored : types[0]?.id;
    if (!key) return;
    place(key);
    if (t.state === 'ready' || t.state === 'failed') answer(t);
    else { busy(true); poll(++seq, t.title); }
  })();
  return root;
}
