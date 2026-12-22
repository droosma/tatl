// Remove a file that is not uploaded yet: the upload bar and the add sheet both use this.
import { stopUpload, finishJoin } from './upload.js';

/**
 * What must change in the other outbox records when this one goes. Returns null when there is nothing to remove
 * (no record, or the file is uploaded). Else { put: changed records, restart: ids whose upload metadata changed,
 * lead: the uploaded lead whose join may now be ready to send, or null }.
 */
export function withoutFile(records, localId) {
  const gone = records.find((r) => r.localId === localId);
  if (!gone?.file) return null;
  const change = { put: [], restart: [], lead: null };
  const rest = records.filter((r) => r.localId !== localId && gone.join && r.join?.lead === gone.join.lead);
  if (!rest.length) return change;
  const oldHead = rest.find((r) => r.localId === gone.join.lead);
  // Without its lead the group gets the lowest part as the new one: the uploaders start the parts in that order.
  const head = oldHead ?? rest.reduce((a, b) => (b.join.part < a.join.part ? b : a));
  const { order, ...details } = (oldHead ?? gone).metadata ?? {};
  const kept = order?.filter((n) => n !== gone.join.part).map((n) => (n === head.join.part ? 1 : n));

  if (rest.length === 1 && head.file) { // one file left: a normal recording again
    change.put.push({ ...head, join: null, uploadUrl: null, metadata: Object.keys(details).length ? details : null });
    if (oldHead) change.restart.push(head.localId); // it may upload as the lead of a join right now
    return change;
  }
  for (const r of rest) {
    const next = { ...r, join: { lead: head.localId, part: r === head ? 1 : r.join.part } };
    if (r === head) {
      // An uploaded lead needs an order: sending it makes the server forget the removed part, so it can queue.
      const parts = kept ?? (head.file ? null : rest.map((x) => x.join.part).sort((a, b) => a - b));
      next.metadata = parts ? { ...details, order: parts } : (Object.keys(details).length ? details : null);
      if (!head.file) change.lead = head.localId;
    }
    change.put.push(next);
  }
  return change;
}

/**
 * Stops the upload of the file (this page, other tabs, the service worker), deletes its record and repairs the join
 * of the other files. Returns false when there was nothing to remove. The caller starts the next sync.
 */
export async function discardUpload(localId, outbox) {
  const change = await outbox.discard(localId, withoutFile);
  if (!change) return false;
  stopUpload(localId);
  for (const id of change.restart) stopUpload(id, true);
  const channel = new BroadcastChannel('tatl-upload'); // the bar, the sheet and the other uploaders
  channel.postMessage({ localId, removed: true });
  for (const id of change.restart) channel.postMessage({ localId: id, restart: true });
  channel.close();
  if (change.lead) await finishJoin(change.lead, outbox);
  return true;
}

/** Asks in the page. Resolves true only for Remove; Cancel and Escape resolve false. */
export function confirmRemove(name) {
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const dialog = el('dialog', { className: 'confirm-remove' });
  const title = el('h2', { id: 'confirm-remove-title', textContent: 'Remove this file?' });
  const form = el('form', { method: 'dialog', className: 'actions' });
  form.append(el('button', { className: 'btn', value: 'keep', textContent: 'Cancel', autofocus: true }), el('button', { className: 'btn yes', value: 'remove', textContent: 'Remove' }));
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.append(title, el('p', { className: 'name', textContent: name }), el('p', { textContent: 'This device may hold the only copy of the recording. You cannot undo this.' }), form);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Escape closes the question, not the pane behind it
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'remove'); });
    document.body.append(dialog);
    dialog.showModal();
  });
}
