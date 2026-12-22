// The details form (title, type, attendees, tags, language), the status line and the delete card.
import { viewModel } from '/lib/status.js';
import { toPayload, toForm, fieldErrors, localeChoices, typeChoices, fillTypes } from '/lib/recording-form.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import * as outbox from '/lib/outbox.js';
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
  <div class="actions"><button class="primary" type="submit">Save</button></div>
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

const FIELDS = ['recordedAt', 'title', 'type', 'attendees', 'tags', 'locales'];

export const details = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  const chips = formEditors({ attendees: $('attendees-slot'), tags: $('tags-slot') }, loadSuggestions);
  chips.set({});
  const setLocales = (stored) => {
    const { options, value } = localeChoices(stored);
    $('locales').replaceChildren(...options.map((o) => new Option(o.text, o.value)));
    $('locales').value = value;
  };
  setLocales();
  let deletedTypeId = null, recordingTitle = '', shownState = null;
  const values = () => ({ ...Object.fromEntries(['recordedAt', 'title', 'type', 'locales'].map((f) => [f, $(f).value])), ...chips.get() });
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
    $('form').hidden = viewModel(r).showQuestions;
    $('typeRow').hidden = r.state === 'AwaitingType'; // the status card already asks for the type
    if (!fill) return;
    shownState = r.state;
    recordingTitle = r.title;
    $('remove').hidden = false;
    const form = toForm(r);
    for (const f of ['recordedAt', 'title']) $(f).value = form[f];
    chips.set(form);
    setLocales(form.locales);
    deletedTypeId = r.typeDeleted ? r.typeId : null;
    if (document.activeElement !== $('type')) fillTypes($('type'), form.type);
  };

  // The phone page leaves for the list, which shows the text; the work pane stays and shows it here.
  const done = (text) => (ctx.detailsSaved ? ctx.detailsSaved(text) : ctx.toast(text));

  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ctx.id()) {
      await outbox.setMetadata(ctx.localId, patchOf());
      done('Kept. It is saved when the upload is done.');
      return;
    }
    const res = await ctx.patch(payload());
    const errors = res.status === 400 ? fieldErrors(await res.json()) : {};
    for (const f of FIELDS) if ($('e-' + f)) $('e-' + f).textContent = errors[f.toLowerCase()] ?? '';
    const was = shownState;
    if (res.ok) ctx.apply(await res.json(), { fill: true });
    // A Done recording that the save put in the queue starts the who-is-who step (#435).
    const asks = res.ok && was === 'Done' && shownState === 'Queued';
    if (res.ok) done(asks ? 'Saved. I look who is who, then I ask you.' : 'Saved.');
    else ctx.toast(res.status === 400 ? 'Fix the errors above.' : 'Save failed.');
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
      if (!signal.aborted) ctx.deleted(recordingTitle);
    } finally {
      $('confirmYes').disabled = false;
    }
  }, { signal });

  return {
    el, update, destroy() {},
    focusAttendees: () => $('attendees').focus(),
    setEnabled(on) { for (const f of $('form').elements) f.disabled = !on; },
  };
};
