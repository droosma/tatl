// Save to Obsidian: one finished recording as a note in the inbox in OneDrive. The record says in `inbox` when it was saved
// (the key is absent without a client id), and `status` is the answer of GET /api/settings/onedrive.
import { recentWhen } from '/lib/status.js';
import { html } from '/lib/recording/dom.js';

export const WAIT = 60_000;
const SETTINGS = '/settings.html#connections';

const LOST = {
  'signed-out': 'Microsoft wants you to sign in to OneDrive again.',
  'not-connected': 'OneDrive is not connected any more.',
};
const UNSURE = 'I do not know if the note was saved. Try again.';
const FAILURES = {
  'not-done': 'This recording is not finished yet.',
  'no-text': 'This recording has no text to save.',
  'no-address': 'This Tatl has no public address for the note. The admin must set AllowedHosts.',
  refused: 'OneDrive refused the note.',
  full: 'Your OneDrive is full.',
  busy: 'OneDrive is busy. Wait a moment.',
  'out-of-reach': 'I could not reach OneDrive.',
  offline: 'I could not reach Tatl. Check your connection.',
  'no-answer': 'No answer came. Try again. You will not get two notes.',
  login: 'You are signed out. Reload the page and sign in.',
  gone: 'This recording or OneDrive is not there any more. Reload the page.',
  failed: 'The save failed.',
  unsure: UNSURE,
};
const EARLIER = {
  changed: 'You changed the earlier note, so I made a new one.',
  gone: 'The earlier note was gone, so I made a new one.',
};

/** Saves once: { saved: { date, earlier } } or { reason }. */
export async function saveNote(id, send = fetch) {
  let res;
  try {
    res = await send(`/api/recordings/${encodeURIComponent(id)}/inbox`, { method: 'POST', signal: AbortSignal.timeout(WAIT) });
  } catch (error) {
    return { reason: error?.name === 'TimeoutError' ? 'no-answer' : 'offline' };
  }
  const body = await res.json().catch(() => null);
  if (res.ok) return body?.date ? { saved: { date: body.date, earlier: body.earlier ?? null } } : { reason: 'unsure' };
  if (res.status === 401) return { reason: 'login' };
  if (res.status === 404) return { reason: 'gone' };
  const reason = body?.reason;
  return { reason: Object.hasOwn(LOST, reason) || Object.hasOwn(FAILURES, reason) ? reason : 'failed' };
}

/** "10:42" for today, else with the day. */
const when = (date, now) => recentWhen(date, { now }).replace(/^today, /, '');

/**
 * What shows. Pure. kind: hidden, connect (not connected), lost (a new sign-in is needed), ready, saving, saved, changed or
 * failed. `label` is the text of the button and `text` the line beside it.
 */
export function inboxView(record, status, { saving = false, reason = null, earlier = null, now = new Date() } = {}) {
  if (record.state !== 'Done' || record.artifacts?.output !== true || !('inbox' in record) || !status?.available) return { kind: 'hidden' };
  const saved = record.inbox;
  const said = saved ? `Saved to your inbox, ${when(saved.date, now)}` : '';
  const after = (sentence) => [sentence, said].filter(Boolean).join(' ');
  if (!status.connected) return saved ? { kind: 'connect', text: said } : { kind: 'connect' };
  if (status.trouble) return { kind: 'lost', text: after(Object.hasOwn(LOST, status.trouble) ? LOST[status.trouble] : LOST['signed-out']) };
  if (saving) return { kind: 'saving', label: 'Saving…', text: '' };
  if (Object.hasOwn(LOST, reason)) return { kind: 'lost', text: after(LOST[reason]) };
  if (reason) return { kind: 'failed', label: 'Try again', text: after(FAILURES[reason] ?? FAILURES.failed) };
  if (!saved) return { kind: 'ready', label: 'Save to Obsidian', text: '' };
  const note = EARLIER[earlier] ?? '';
  if (saved.changed) return { kind: 'changed', label: 'Save again', text: [said, note].filter(Boolean).join('. ') };
  return { kind: 'saved', label: said, text: note };
}

const MARKUP = `<span class="inbox" hidden>
  <button id="saveInbox" type="button" hidden><span class="glyph g-upload" aria-hidden="true"></span><span></span></button>
  <span class="inbox-says meta" role="status"></span>
  <a id="inboxSettings" class="btn" href="${SETTINGS}" hidden>Open Settings</a>
  <a id="inboxConnect" class="link" href="${SETTINGS}" hidden>Connect OneDrive to save to Obsidian</a>
  <span class="vh" role="status"></span>
</span>`;

export function inboxButton(recording, status) {
  const element = html(MARKUP);
  const [button, says, settings, connect, announce] = element.children;
  const label = button.lastElementChild;
  let record = recording, saving = false, reason = null, earlier = null;

  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const draw = () => {
    const view = inboxView(record, status, { saving, reason, earlier });
    const focused = element.contains(document.activeElement);
    element.hidden = view.kind === 'hidden';
    element.dataset.kind = view.kind;
    button.hidden = view.label === undefined;
    put(label, view.label ?? '');
    // Not `disabled`: the focus stays on the button.
    button.setAttribute('aria-disabled', String(view.kind === 'saving' || view.kind === 'saved'));
    put(says, view.text ?? '');
    settings.hidden = view.kind !== 'lost';
    connect.hidden = view.kind !== 'connect';
    if (focused && button.hidden && !settings.hidden) settings.focus();
  };

  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    saving = true;
    reason = null;
    put(announce, 'Saving…');
    draw();
    const result = await saveNote(record.id);
    saving = false;
    if (result.saved) {
      earlier = result.saved.earlier;
      record = { ...record, inbox: { date: result.saved.date, changed: false } };
    } else if (Object.hasOwn(LOST, result.reason)) status = { ...status, trouble: result.reason }; // a new text does not mend it
    else reason = result.reason;
    draw();
    put(announce, element.dataset.kind === 'saved' ? label.textContent : '');
  });

  const stamp = (r) => `${r.outputVersion}|${r.inbox?.date}|${r.inbox?.changed}`;
  draw();
  return {
    element,
    update(next) {
      // A new text or a new save makes the last result old.
      if (stamp(next) !== stamp(record)) { reason = null; earlier = null; put(announce, ''); }
      record = next;
      draw();
    },
  };
}
