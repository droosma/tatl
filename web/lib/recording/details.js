// The details form (title, type, attendees, tags, language), the status line and the delete card.
import { viewModel } from '/lib/status.js';
import { toPayload, toForm, fieldErrors, localeChoices, typeChoices, fillTypes } from '/lib/recording-form.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import * as outbox from '/lib/outbox.js';
import { saveDetails, keepDetails, dropSent, withKept, pendingJoin, confirmJoin } from '/lib/recording-save.js';
import { html } from '/lib/recording/dom.js';

const MARKUP = `<div class="rec-details">
<form id="form" class="card">
  <h2>Details</h2>
  <p><label for="recordedAt">Recorded at</label><input id="recordedAt" type="datetime-local" step="1"></p>
  <p><label for="title">Title</label><input id="title"> <span id="e-title" role="alert"></span></p>
  <p id="typeRow"><label for="type">Output type</label><select id="type"></select> <span id="e-typeid" role="alert"></span></p>
  <div id="attendees-slot"></div><p><span id="e-attendees" role="alert"></span></p>
  <div id="tags-slot"></div><p><span id="e-tags" role="alert"></span></p>
  <div class="label-row"><label for="locales">Language</label><button type="button" class="info" aria-label="About Language" popovertarget="tip-locales"><span aria-hidden="true">i</span></button></div>
  <p><select id="locales"></select> <span id="e-locales" role="alert"></span></p>
  <p class="tip" id="tip-locales" popover>Auto-detect lets Azure pick the language from the list. Pick one language when you know it.</p>
  <div class="actions"><button class="primary" type="submit" form="form">Save</button></div>
</form>
<p id="recStatus" role="status"></p>
<section id="remove" class="card" hidden>
  <div class="actions"><button id="deleteRecording" class="danger" type="button">Delete recording</button></div>
  <div id="confirmDelete" hidden>
    <p id="confirmText" role="alert"></p>
    <div class="actions"><button id="confirmYes" class="danger" type="button">Delete</button><button id="confirmNo" type="button">Cancel</button></div>
  </div>
</section>
</div>`;

export const START_FAILED = 'The start failed. Press Save again.';

const FIELDS = ['recordedAt', 'title', 'type', 'attendees', 'tags', 'locales'];
const PLAIN = ['recordedAt', 'title', 'type', 'locales']; // the chips tell their own changes: typing a name picks nothing
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const details = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  const changed = new Set(); // the fields that a person changed and no Save has taken: a fill leaves them
  let typed = false; // the owner changed something that no Save has taken yet
  // A pick or a removal of a chip. A fill by the page does not come here.
  const picked = (name) => { typed = true; changed.add(name); };
  const chips = formEditors({ attendees: $('attendees-slot'), tags: $('tags-slot') }, loadSuggestions, '', picked);
  chips.set({});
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
  const touch = (e) => { typed = true; if (PLAIN.includes(e?.target?.id)) changed.add(e.target.id); };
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
    if (deletedTypeId && p.typeId === deletedTypeId) { delete p.typeId; delete p.clearTypeId; }
    return p;
  };
  // Only fields the user filled in: an empty title or locale would fail validation.
  const patchOf = () => Object.fromEntries(Object.entries(payload()).filter(([, v]) => v != null && v !== '' && v.length !== 0));

  // fill: the first show and a save put the recording's values into the form; a poll must not wipe what the owner types.
  const update = (r, { fill = false } = {}) => {
    state = r.state;
    $('form').hidden = viewModel(r).showQuestions;
    $('typeRow').hidden = r.state === 'AwaitingType'; // the status card already asks for the type
    if (!fill) return;
    recordingTitle = r.title;
    $('remove').hidden = false;
    deletedTypeId = r.typeDeleted ? r.typeId : null;
    return withKept(ctx.id(), r, outbox).catch(() => r).then((shown) => { if (!signal.aborted) fillForm(shown); });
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
    const free = (f) => !changed.has(f);
    const form = toForm(r);
    for (const f of ['recordedAt', 'title']) if (free(f)) $(f).value = form[f];
    chips.set(form, ['attendees', 'tags'].filter(free));
    if (free('locales')) setLocales(form.locales);
    if (free('type') && document.activeElement !== $('type')) fillTypes($('type'), form.type);
  };

  // The phone page leaves for the list, which shows the text; the work pane stays and shows it here.
  const done = (text) => (ctx.detailsSaved ? ctx.detailsSaved(text) : ctx.toast(text));

  const saveRecording = async () => {
    const was = state;
    const clicked = values(), body = payload();
    typed = false; // before the write: what is typed during it stays unsaved
    writing = true;
    const failed = () => { held ||= typed && differs(clicked); typed = true; };
    // A recording on the server does not need the outbox: storage that fails must not stop the Save.
    const join = await pendingJoin(ctx.id(), outbox).catch(() => null);
    let waits = false; // a part of the join still uploads
    const confirm = join ? async () => { waits = !(await confirmJoin(join, outbox, ctx.api)); } : () => ctx.api.confirm(ctx.id());
    const { res, saved, start } = await saveDetails({ state: was, payload: body, patch: ctx.patch, confirm }).catch((e) => { failed(); throw e; });
    if (saved) { typed &&= differs(clicked); held = typed; } // typed and removed again is no change
    else failed();
    writing = false;
    const errors = res.status === 400 ? fieldErrors(await res.json()) : {};
    for (const f of FIELDS) if ($('e-' + f)) $('e-' + f).textContent = errors[f.toLowerCase()] ?? '';
    if (!saved) return ctx.toast(res.status === 400 ? 'Fix the errors above.' : 'Save failed.');
    await dropSent(ctx.id(), start, outbox).catch(() => {});
    sent = clicked;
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

  const button = $('form').querySelector('[type=submit]');
  const saveRow = button.parentElement; // on a phone it stands in the bar, outside the form
  button.addEventListener('click', (e) => { e.preventDefault(); $('form').requestSubmit(); }, { signal });
  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ctx.id()) {
      const patch = patchOf();
      typed = false; // before the write: what is typed during it is not kept
      const taken = [...changed];
      changed.clear();
      await keepDetails(ctx.localId, patch, outbox, kept).catch((e) => { typed = true; taken.forEach((f) => changed.add(f)); throw e; });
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
    }
  }, { signal });

  $('deleteRecording').addEventListener('click', () => {
    $('confirmText').textContent = `Delete "${recordingTitle}"? The audio, the transcript and the output are removed. This cannot be undone.`;
    $('confirmDelete').hidden = false;
    $('deleteRecording').hidden = true;
    $('confirmNo').focus();
  }, { signal });
  $('confirmNo').addEventListener('click', () => {
    $('confirmDelete').hidden = true;
    $('deleteRecording').hidden = false;
    $('deleteRecording').focus();
  }, { signal });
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
    el, update, destroy() {},
    barNode: () => ($('form').hidden ? null : saveRow),
    dirty: () => (typed || writing) && !$('form').hidden,
    focusAttendees: () => $('attendees').focus(),
    setEnabled(on) { for (const f of $('form').elements) f.disabled = !on; },
  };
};
