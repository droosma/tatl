// The details form (title, type, people, tags, recorded, language), the status line, the delete button and the Save bar.
// Save shows when something changed. A recording that waits for details shows it always and seats her at the first empty field.
import { viewModel, stageOf, NOT_SAVED } from '/lib/status.js';
import { toPayload, toForm, fieldErrors, localeChoices, typeChoices, fillTypes } from '/lib/recording-form.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import * as outbox from '/lib/outbox.js';
import { saveDetails, keepDetails, dropSent, withKept, pendingJoin, confirmJoin } from '/lib/recording-save.js';
import { html } from '/lib/recording/dom.js';
import { light } from '/lib/light-boot.js';

const PERCH = (id) => `<span class="field-perch" aria-hidden="true"><span id="${id}" class="perch" data-perch></span></span>`;

const MARKUP = `<div class="rec-details">
<h2 id="meanwhile" hidden>While I listen, tell me who was there</h2>
<form id="form">
  <div id="titleField" class="field">${PERCH('titlePerch')}<label for="title">Title</label><input id="title"> <span id="e-title" role="alert"></span></div>
  <p id="typeRow"><label for="type">Type</label><select id="type"></select> <span id="e-typeid" role="alert"></span></p>
  <div id="peopleField" class="field">${PERCH('peoplePerch')}<div id="attendees-slot"></div><span id="e-attendees" role="alert"></span></div>
  <div id="tagsField" class="field"><div id="tags-slot"></div><span id="e-tags" role="alert"></span></div>
  <div id="whenFields" class="details-two">
    <div><label for="recordedAt">Recorded</label><input id="recordedAt" type="datetime-local"></div>
    <div><label for="locales">Language</label><select id="locales"></select> <span id="e-locales" role="alert"></span><p id="localesHelp" class="meta"></p></div>
  </div>
</form>
<p id="recStatus" role="status"></p>
<section id="remove" class="details-end" hidden>
  <button id="deleteRecording" class="quiet" type="button">Delete recording</button>
  <div id="confirmDelete" class="confirm-inline" role="group" aria-label="Delete recording" hidden>
    <p id="confirmText" role="alert"></p>
    <div class="actions"><button id="confirmNo" type="button">Keep</button><button id="confirmYes" class="danger" type="button">Delete</button></div>
  </div>
</section>
<div id="saveRow" class="details-save" hidden>
  <span class="bar-says"><span id="savePerch" class="perch" data-perch aria-hidden="true"></span><span id="saveSays"></span></span>
  <button id="save" class="primary" type="submit" form="form">Save</button>
</div>
</div>`;

export const START_FAILED = 'The start failed. Press Save again.';

// While Tatl listens, who was there comes first. Else the title does.
const ORDER = { listens: ['peopleField', 'tagsField', 'typeRow', 'titleField', 'whenFields'], rests: ['titleField', 'typeRow', 'peopleField', 'tagsField', 'whenFields'] };

const FIELDS = ['recordedAt', 'title', 'type', 'attendees', 'tags', 'locales'];
const PLAIN = ['recordedAt', 'title', 'type', 'locales']; // the chips tell their own changes: typing a name picks nothing
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const details = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  // Held by reference: on a phone the Save row stands in the bar, outside el.
  const saveRow = $('saveRow'), button = $('save'), says = $('saveSays'), savePerch = $('savePerch');
  const { signal } = ctx;
  const changed = new Set(); // the fields that a person changed and no Save has taken: a fill leaves them
  let typed = false; // the owner changed something that no Save has taken yet
  // A pick or a removal of a chip. A fill by the page does not come here.
  const picked = (name) => { typed = true; changed.add(name); paint(); };
  let unsent = false; // the form shows kept values that are not on the server yet
  let startFailed = null; // saved, but the start failed: the state it failed in. Save stays there, to try again
  let unsaved = false; // the last Save did not arrive: the button offers it again
  let filled = false; // the form has the recording's values: before that she cannot tell which field is empty
  let recordedIso = '', recordedText = ''; // the field has no seconds: an untouched time keeps them
  let storedLocales, seated = null;
  const chips = formEditors({ attendees: $('attendees-slot'), tags: $('tags-slot') }, loadSuggestions, '', picked);
  chips.set({});
  // Her seat while the recording waits for details: the first empty field, then Save.
  const seat = (spot) => {
    if (spot === seated) return;
    seated = spot;
    light.then((l) => { if (seated === spot && (!spot || !signal.aborted)) l.seat(spot, 'ask', { size: 36 }); });
  };
  // Tatl works and has no transcript yet: the heading asks who was there. A field with the focus is not moved.
  let asksFirst = false; // the order of the fields
  const listen = (on) => {
    $('meanwhile').hidden = !on || $('form').hidden;
    if (on === asksFirst || $('form').contains(document.activeElement)) return;
    asksFirst = on;
    el.classList.toggle('listening', on);
    $('form').append(...ORDER[on ? 'listens' : 'rests'].map($));
  };
  const paint = () => {
    const shown = !$('form').hidden, waits = shown && state === 'AwaitingDetails';
    const changes = typed || unsent;
    saveRow.hidden = !(shown && (waits || changes || startFailed || saving));
    says.textContent = changes ? 'Not saved yet' : startFailed ? 'Saved, but not started.' : waits ? 'I start when you save.' : '';
    button.textContent = unsaved ? 'Save again' : waits ? 'Save and start' : 'Save';
    $('localesHelp').textContent = state === 'Done' && storedLocales !== undefined && $('locales').value !== storedLocales
      ? 'After Save I ask if I should listen again in this language.' : 'Choose one when you know it. Else I find out by myself.';
    seat(!waits || !filled ? null : !$('title').value.trim() ? $('titlePerch') : !chips.peek().attendees.length ? $('peoplePerch') : savePerch);
  };
  const setLocales = (stored) => {
    const { options, value } = localeChoices(stored);
    $('locales').replaceChildren(...options.map((o) => new Option(o.text, o.value)));
    $('locales').value = value;
  };
  setLocales();
  let deletedTypeId = null, recordingTitle = '', state = null;
  let kept = {}; // what the last Save during the upload kept
  let sent = null; // the form values of the Save whose answer fills the form
  let held = false; // the unsaved text was typed during a Save: recording.html asks before it goes
  let saving = false; // a Save of a recording on the server runs: a second one does nothing
  let writing = false; // its write has no answer yet: what it sent is not saved
  const touch = (e) => { typed = true; if (PLAIN.includes(e?.target?.id)) changed.add(e.target.id); paint(); };
  $('form').addEventListener('input', touch, { signal });
  $('form').addEventListener('change', touch, { signal });
  // The work area asks through dirty(); this covers recording.html, where a Save would have left with the text saved.
  addEventListener('beforeunload', (e) => { if ((held || saving) && typed && !$('form').hidden) { e.preventDefault(); e.returnValue = ''; } }, { signal });
  const values = (lists = chips.get()) => ({ ...Object.fromEntries(PLAIN.map((f) => [f, $(f).value])), ...lists });
  // Does a field of the form differ from what a Save sent? A half-typed name or tag counts.
  const differs = (from) => { const now = values(chips.peek()); return FIELDS.some((f) => !same(now[f], from[f])); };
  // A deleted type is not a valid typeId: leave the type as it is.
  const payload = () => {
    const p = toPayload(values());
    if (recordedText && $('recordedAt').value === recordedText) p.recordedAt = recordedIso;
    if (deletedTypeId && p.typeId === deletedTypeId) { delete p.typeId; delete p.clearTypeId; }
    return p;
  };
  // Only fields the user filled in: an empty title or locale would fail validation.
  const patchOf = () => Object.fromEntries(Object.entries(payload()).filter(([, v]) => v != null && v !== '' && v.length !== 0));

  // fill: the first show and a save put the recording's values into the form; a poll must not wipe what the owner types.
  const update = (r, { fill = false } = {}) => {
    state = r.state;
    if (startFailed && r.state !== startFailed) startFailed = null; // the recording moved on
    $('form').hidden = viewModel(r).showQuestions;
    $('typeRow').hidden = r.state === 'AwaitingType'; // the status card already asks for the type
    listen(stageOf(r) !== null && r.artifacts?.raw !== true);
    if (!fill) return paint();
    recordingTitle = r.title;
    $('remove').hidden = false;
    deletedTypeId = r.typeDeleted ? r.typeId : null;
    storedLocales = localeChoices(r.locales).value;
    paint();
    return withKept(ctx.id(), r, outbox).catch(() => r).then((shown) => {
      if (signal.aborted) return;
      unsent = shown !== r;
      fillForm(shown);
    });
  };
  const fillForm = (r) => {
    // The fill after a Save: only what differs from what was sent is still changed. A half-typed name or tag counts.
    if (sent) {
      const now = typed && values(chips.peek());
      changed.clear();
      if (now) for (const f of FIELDS) if (!same(now[f], sent[f])) changed.add(f);
    }
    typed = changed.size > 0;
    held = typed && (held || !!sent);
    sent = null;
    filled = true;
    const free = (f) => !changed.has(f);
    const form = toForm(r);
    for (const f of ['recordedAt', 'title']) if (free(f)) $(f).value = form[f];
    if (free('recordedAt')) { recordedIso = r.recordedAt; recordedText = form.recordedAt; }
    chips.set(form, ['attendees', 'tags'].filter(free));
    if (free('locales')) setLocales(form.locales);
    if (free('type') && document.activeElement !== $('type')) fillTypes($('type'), form.type);
    paint();
  };

  // The phone page leaves for the list, which shows the text; the work pane stays and shows it here.
  const done = (text) => (ctx.detailsSaved ? ctx.detailsSaved(text) : ctx.toast(text));

  const saveRecording = async () => {
    const was = state;
    const clicked = values(), body = payload();
    typed = false; // before the write: what is typed during it stays unsaved
    writing = true;
    unsaved = false;
    const failed = () => { held ||= typed && differs(clicked); typed = true; paint(); };
    // A recording on the server does not need the outbox: storage that fails must not stop the Save.
    const join = await pendingJoin(ctx.id(), outbox).catch(() => null);
    let waits = false; // a part of the join still uploads
    const confirm = join ? async () => { waits = !(await confirmJoin(join, outbox, ctx.api)); } : () => ctx.api.confirm(ctx.id());
    const notSaved = () => { unsaved = true; ctx.toast(NOT_SAVED); };
    const answer = await saveDetails({ state: was, payload: body, patch: ctx.patch, confirm }).catch((e) => { console.error(e); return null; });
    if (!answer) { failed(); writing = false; return notSaved(); } // no connection
    const { res, saved, start } = answer;
    if (saved) { typed &&= differs(clicked); held = typed; } // typed and removed again is no change
    else failed();
    writing = false;
    const errors = res.status === 400 ? fieldErrors(await res.json()) : {};
    for (const f of FIELDS) if ($('e-' + f)) $('e-' + f).textContent = errors[f.toLowerCase()] ?? '';
    if (!saved) return res.status === 400 ? ctx.toast('Fix the errors above.') : notSaved();
    await dropSent(ctx.id(), start, outbox).catch(() => {});
    sent = clicked;
    startFailed = start === 'failed' ? saved.state : null;
    ctx.apply(saved, { fill: true });
    if (start === 'failed') return ctx.toast(START_FAILED);
    if (waits) return ctx.toast('Saved. It starts when all files are uploaded.');
    if (start === 'ok') await ctx.poll().catch(() => {}); // confirm has no body: read the new state
    held ||= typed; // typed while the new state was read
    // The save started a recording that waited for it: this page stays and shows the progress.
    if (start === 'ok' && was === 'AwaitingDetails') return ctx.toast('Saved.');
    // A Done recording that the save put in the queue starts the who-is-who step (#435).
    // Something changed during the Save: stay, so that the owner can save it too.
    (typed ? ctx.toast : done)(was === 'Done' && saved.state === 'Queued' ? 'Saved. I look who is who, then I ask you.' : 'Saved.');
  };

  if (ctx.localId) listen(true); // the file is on its way from this device: there is no record yet

  button.addEventListener('click', (e) => { e.preventDefault(); $('form').requestSubmit(); }, { signal });
  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ctx.id()) {
      const patch = patchOf();
      typed = false; // before the write: what is typed during it is not kept
      const taken = [...changed];
      changed.clear();
      paint();
      await keepDetails(ctx.localId, patch, outbox, kept).catch((e) => { typed = true; taken.forEach((f) => changed.add(f)); paint(); throw e; });
      kept = patch;
      done('Kept. It is saved when the upload is done.');
      return;
    }
    // A second answer would overwrite what was typed after the first click, or leave before its own write is done.
    if (saving) return;
    saving = true;
    button.ariaDisabled = 'true';
    try {
      await saveRecording();
    } finally {
      saving = writing = false;
      button.ariaDisabled = null;
      paint();
    }
  }, { signal });

  $('deleteRecording').addEventListener('click', () => {
    $('confirmText').textContent = `Delete “${recordingTitle}”? The audio, the transcript and the text go. This cannot be undone.`;
    $('confirmDelete').hidden = false;
    $('deleteRecording').hidden = true;
    $('confirmNo').focus();
  }, { signal });
  const keep = () => {
    $('confirmDelete').hidden = true;
    $('deleteRecording').hidden = false;
    $('deleteRecording').focus();
  };
  $('confirmNo').addEventListener('click', keep, { signal });
  $('confirmDelete').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); keep(); } }, { signal });
  $('confirmYes').addEventListener('click', async () => {
    $('confirmYes').disabled = true;
    try {
      const res = await ctx.fetch(ctx.url(), { method: 'DELETE' });
      if (!res.ok && res.status !== 404) { ctx.toast('Delete failed.'); return; }
      await outbox.removeForRecording(ctx.id());
      typed = false; // the recording is gone: nothing to ask about
      if (!signal.aborted) ctx.deleted(recordingTitle);
    } finally {
      $('confirmYes').disabled = false;
    }
  }, { signal });

  return {
    el, update, destroy() { seat(null); },
    barNode: () => ($('form').hidden ? null : saveRow),
    dirty: () => (typed || writing) && !$('form').hidden,
    busy: () => !$('form').hidden && (typed || $('form').contains(document.activeElement)),
    focusAttendees: () => $('attendees').focus(),
    notSaved: () => { unsaved = true; ctx.toast(NOT_SAVED); paint(); },
    setEnabled(on) { for (const f of $('form').elements) f.disabled = !on; },
  };
};
