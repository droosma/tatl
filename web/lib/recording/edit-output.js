// The owner's own version of the final text: one large Markdown field in place of the formatted text, the "Edited by you" line
// with the way back, and the one question before a run replaces that version. The text goes in with `value` only.
import { html } from '/lib/recording/dom.js';
import { LOSE_TEXT } from '/lib/walk.js';
import { isPlainClick } from '/lib/work-pane.js';

export const REPLACE = 'Your own changes in the text will be replaced. Continue?';
export const CHANGED = 'The text changed meanwhile. Copy your text, then reload.';

/** What shows. phase: 'closed' | 'editing' | 'saving' | 'refused'. */
export function textView({ done, output, edited, phase }) {
  const open = phase !== 'closed';
  return {
    editButton: done && output && !open,
    field: open,
    mark: done && edited && !open,
    busy: phase === 'saving',
    message: phase === 'refused' ? CHANGED : '',
  };
}

/**
 * Starts a run that writes the text again. post(query) sends the request. With an own version the owner says yes first;
 * the server also refuses a run that would drop a version this page does not know about yet. null: the owner said no.
 */
export async function postRun(post, own, ask = confirm) {
  if (own && !ask(REPLACE)) return null;
  const res = await post(own ? '?replaceEdits=true' : '');
  if (own || res.status !== 409) return res;
  const body = await res.clone().json().catch(() => null);
  if (body?.reason !== 'output-edited') return res;
  return ask(REPLACE) ? post('?replaceEdits=true') : null;
}

const ACTIONS = '<div class="actions"><button type="button" class="primary" data-act="save">Save</button><button type="button" data-act="cancel">Cancel</button></div>';
const MARKUP = `<div class="edit-output">
  <p id="editedMark" class="edited-mark" hidden><span class="meta"></span> <button id="backToTatl" type="button">Back to Tatl’s version</button></p>
  <div id="editForm" hidden>
    ${ACTIONS}
    <div class="grow"><textarea id="editText" aria-label="Text in Markdown" spellcheck="true"></textarea></div>
    ${ACTIONS}
  </div>
  <p id="editStatus" role="alert"></p>
</div>`;

/** editButton opens the field. reload() draws the formatted text again. shown(open) tells the read view that the field opened or closed. */
export const editOutput = (ctx, { editButton, reload, shown }) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  const field = $('editText');
  let phase = 'closed', last = null, original = '', version = null;

  // The hidden copy behind the field gives it the height of its text (css/read.css).
  const grow = () => { field.parentElement.dataset.value = field.value; };
  const dirty = () => phase !== 'closed' && field.value !== original;
  const draw = () => {
    const view = textView({ done: last?.state === 'Done', output: last?.artifacts?.output === true, edited: last?.outputEdited === true, phase });
    editButton.hidden = !view.editButton;
    $('editForm').hidden = !view.field;
    $('editedMark').hidden = !view.mark;
    // Only while it shows: the lines of the transcript use the same words.
    $('editedMark').firstElementChild.textContent = view.mark ? 'Edited by you' : '';
    field.readOnly = view.busy;
    for (const b of $('editForm').querySelectorAll('button')) b.disabled = view.busy;
    // A poll must not say the alert again.
    if (view.message && $('editStatus').textContent !== view.message) $('editStatus').textContent = view.message;
  };
  const set = (next) => {
    const was = phase !== 'closed';
    phase = next;
    draw();
    if (was !== (next !== 'closed')) shown(next !== 'closed');
  };
  const discard = () => {
    if (phase === 'closed') return;
    $('editStatus').textContent = '';
    set('closed');
  };

  const open = async () => {
    editButton.disabled = true;
    $('editStatus').textContent = '';
    try {
      // The version first: a change between the two requests then refuses the save.
      const record = await ctx.fetch(ctx.url(), { cache: 'no-store' });
      const text = record.ok ? await ctx.fetch(ctx.url() + '/artifacts/output.md', { cache: 'no-store' }) : null;
      if (!text?.ok) throw new Error();
      version = (await record.json()).outputVersion;
      field.value = await text.text();
      original = field.value;
      grow();
      set('editing');
      field.setSelectionRange(0, 0);
      field.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
    } catch {
      $('editStatus').textContent = 'I could not read this output. Try again.';
    } finally {
      editButton.disabled = false;
    }
  };

  const close = async () => {
    discard();
    await ctx.poll().catch(() => {}); // a correction update that waited for the field can start now
  };

  const save = async () => {
    if (field.value === original) return close(); // no change: the text stays the one of Tatl
    $('editStatus').textContent = '';
    set('saving');
    const res = await ctx.fetch(ctx.url() + '/output', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: field.value, baseVersion: version }),
    }).catch(() => null);
    if (res?.status === 409) return set('refused');
    if (!res?.ok) {
      set('editing');
      $('editStatus').textContent = res?.status === 400 ? 'Not saved. The text is empty or too long.' : 'Not saved. Try again.';
      return;
    }
    await reload(); // before the field closes, so the old text does not show again
    await close();
  };

  const back = async () => {
    if (!confirm(REPLACE)) return;
    $('backToTatl').disabled = true;
    $('editStatus').textContent = '';
    try {
      const res = await ctx.fetch(ctx.url() + '/output/edit', { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) { $('editStatus').textContent = 'That did not work. Try again.'; return; }
      await reload();
      await ctx.poll().catch(() => {});
    } finally {
      $('backToTatl').disabled = false;
    }
  };

  editButton.addEventListener('click', open, { signal });
  $('backToTatl').addEventListener('click', back, { signal });
  field.addEventListener('input', grow, { signal });
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'save') save(); else if (act === 'cancel') close();
  }, { signal });
  addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } }, { signal });
  // Safari on iOS does not reliably ask at beforeunload, so a link that leaves the page asks here. In the work area the list
  // asks first: then the click is prevented, or the view is gone and this listener with it. A download stays on the page.
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href]');
    if (!link || link.matches('[download], [target="_blank"], [href*="/artifacts/"]')) return;
    if (e.defaultPrevented || !isPlainClick(e) || !dirty()) return;
    if (confirm(LOSE_TEXT)) discard(); else e.preventDefault(); // discarded: the page does not ask a second time
  }, { signal });

  return { el, update(r) { last = r; draw(); }, open: () => phase !== 'closed', dirty, discard };
};
