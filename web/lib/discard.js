// Remove a file that is not uploaded yet: the upload bar and the add sheet both use this.
import { stopUpload, finish, finishJoin } from './upload.js';
import { finishedRecording } from './tus-fetch.js';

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

// The recording id when the server has the whole file (the last answer was lost). No answer in time counts as
// no: without a connection, or with an earlier server, the owner must still be able to remove the file.
const onServer = (uploadUrl, wait) => new Promise((resolve) => {
  const timer = setTimeout(resolve, wait, null);
  finishedRecording(uploadUrl).catch(() => null).then((id) => { clearTimeout(timer); resolve(id); });
});

const announce = (...messages) => {
  const channel = new BroadcastChannel('tatl-upload'); // the bar, the sheet and the other uploaders
  for (const message of messages) channel.postMessage(message);
  channel.close();
};

/**
 * Stops the upload of the file (this page, other tabs, the service worker), deletes its record and repairs the join
 * of the other files. Returns true, or false when there is no record. When the file is uploaded already (before the
 * call or during the wait), or the server has it, nothing is removed and it returns 'uploaded'. In the second case it
 * marks the file uploaded. A lead that would upload again and that the server has is marked uploaded too, and the
 * file is removed. The caller starts the next sync.
 */
export async function discardUpload(localId, outbox, wait = 5000) {
  const record = await outbox.get(localId);
  const recordingId = record?.file && record.uploadUrl && await onServer(record.uploadUrl, wait);
  if (recordingId) {
    await finish(localId, recordingId, outbox);
    stopUpload(localId); // a retry of the lost answer would upload the file again
    announce({ localId, removed: true }); // the same for the other uploaders
    return 'uploaded';
  }
  // A restart forgets the upload url, so a lead that the server has would upload a second time.
  const records = await outbox.all();
  for (const id of withoutFile(records, localId)?.restart ?? []) {
    const { uploadUrl } = records.find((r) => r.localId === id);
    const leadId = uploadUrl && await onServer(uploadUrl, wait);
    if (!leadId) continue;
    await outbox.markUploaded(id, leadId); // its details go after the removal, without the removed part
    stopUpload(id);
    announce({ localId: id, removed: true }); // a retry of the lost answer would upload it again
  }
  const change = await outbox.discard(localId, withoutFile);
  if (!change) return (await outbox.get(localId)) ? 'uploaded' : false; // a record without a file is uploaded
  stopUpload(localId);
  for (const id of change.restart) stopUpload(id, true);
  announce({ localId, removed: true }, ...change.restart.map((id) => ({ localId: id, restart: true })));
  if (change.lead) await finishJoin(change.lead, outbox);
  return true;
}

// A question or a notice in the page. Resolves the value of the pressed button, '' for Escape.
function ask(title, lines, buttons) {
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const dialog = el('dialog', { className: 'confirm-remove' });
  const heading = el('h2', { id: 'confirm-remove-title', textContent: title });
  const form = el('form', { method: 'dialog', className: 'actions' });
  form.append(...buttons.map((props) => el('button', props)));
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.append(heading, ...lines.map((props) => el('p', props)), form);
  dialog.addEventListener('keydown', (e) => e.stopPropagation()); // Escape closes the dialog, not the pane behind it
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue); });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Asks in the page. Resolves true only for Remove; Cancel and Escape resolve false. */
export const confirmRemove = async (name) => 'remove' === await ask('Remove this file?',
  [{ className: 'name', textContent: name }, { textContent: 'This device may hold the only copy of the recording. You cannot undo this.' }],
  [{ className: 'btn', value: 'keep', textContent: 'Cancel', autofocus: true }, { className: 'btn yes', value: 'remove', textContent: 'Remove' }]);

/** Says why a file was not removed: discardUpload returned 'uploaded'. */
export const tellUploaded = (name) => ask('This file is already uploaded. You can delete it in the list.',
  [{ className: 'name', textContent: name }], [{ className: 'btn', value: 'ok', textContent: 'OK', autofocus: true }]);
