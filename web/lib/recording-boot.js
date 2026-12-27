import { guard } from '/lib/session.js';
import { topTitle } from '/lib/top-title.js';
import { stateView, formatWhen } from '/lib/status.js';
import { userKey } from '/lib/profile-menu.js';
import { nextNeeding, thanks, LOSE_TEXT } from '/lib/walk.js';
import { LONG_TITLE, WIDE, isPlainClick } from '/lib/work-pane.js';
import { backdrop, groundLoaded } from '/lib/backdrop.js';
import '/lib/light-boot.js';
const PHONE_LONG_TITLE = 28; // about two lines of a 27 px title on a phone
// What has the Escape for itself: a menu, a dialog, a tip, or a clip that loads or sounds.
const HOLDS_ESCAPE = 'details.profile[open], .upload-bar details[open], dialog[open], [popover]:popover-open, .play[data-on], .play[aria-busy]';
backdrop();
// The recording request starts with the sign-in check; load() takes this promise. A 401 is still decided by guard().
const id = new URLSearchParams(location.search).get('id');
if (id) globalThis.tatlEarly = { id, response: fetch('/api/recordings/' + encodeURIComponent(id)).catch(() => null) };
if (await guard()) {
  // From 1024 px: back to the list with this recording open, the opposite of the button in the work area.
  const zoomOut = document.getElementById('zoomOut');
  let shownId = id;
  const leadTo = (recordingId) => {
    shownId = recordingId;
    zoomOut.href = recordingId ? '/?open=' + encodeURIComponent(recordingId) : '/';
  };
  leadTo(id);
  // The list asked for the focus when the keyboard zoomed in.
  const zoomed = sessionStorage.getItem('tatl.zoom');
  sessionStorage.removeItem('tatl.zoom');
  if (id && zoomed === id) zoomOut.focus();
  let view = null;
  zoomOut.addEventListener('click', (e) => {
    if (!isPlainClick(e)) return;
    if (view?.dirty()) {
      if (!confirm(LOSE_TEXT)) { e.preventDefault(); return; }
      view.unmount(); // the page does not ask a second time
    }
    if (e.detail === 0 && shownId) sessionStorage.setItem('tatl.zoom', shownId); // the keyboard goes on in the list
  });
  // Escape does the same. The capture phase looks first: a menu closes itself at this key before the handler below runs.
  let held = false;
  document.addEventListener('keydown', (e) => { held = !!document.querySelector(HOLDS_ESCAPE); }, true);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || held || e.defaultPrevented || e.repeat || e.isComposing || !matchMedia(WIDE).matches) return;
    if (!e.target.closest?.('input, textarea, select, [contenteditable], .asking')) zoomOut.click();
  });
  topTitle(document.querySelector('#heading'), document.querySelector('.top-title'));
  // The list wrote what it knows for this id and user. It paints the head only, after the sign-in check named the same
  // user; the real answer replaces it. textContent only.
  let peek = null;
  try { peek = JSON.parse(sessionStorage.getItem('tatl.peek')); sessionStorage.removeItem('tatl.peek'); } catch { /* no peek */ }
  if (id && globalThis.tatlUser && peek?.user === userKey(globalThis.tatlUser) && peek.id === id && typeof peek.state === 'string') {
    document.getElementById('heading').textContent = peek.title || 'Recording';
    document.getElementById('when').textContent = peek.at ? formatWhen(peek.at) : '';
    document.getElementById('peekState').textContent = stateView(peek.state).label;
    document.body.classList.add('peeked');
  }
  import('/lib/upload-bar.js').then((m) => m.startUploadBar());
  await import('/lib/sync-boot.js');
  const { mountRecording } = await import('/lib/recording-view.js');
  let recordingTitle = 'Recording';
  view = mountRecording(document.getElementById('recording'), {
    id,
    actionsHost: document.getElementById('titleActions'),
    head: { title: document.getElementById('heading'), meta: document.getElementById('when') },
    localId: new URLSearchParams(location.search).get('local'),
    onRecord: (record) => leadTo(record.id),
    onTitle(title, when) {
      recordingTitle = title;
      document.getElementById('heading').textContent = title;
      document.getElementById('heading').classList.toggle('long', title.length > (matchMedia('(max-width: 699px)').matches ? PHONE_LONG_TITLE : LONG_TITLE));
      document.title = `${title} · Tatl`;
      document.getElementById('when').textContent = when;
    },
    onReady: () => {
      document.body.classList.remove('booting');
      groundLoaded();
      const thanked = sessionStorage.getItem('tatl.thanks'); // the save on the page before this one
      sessionStorage.removeItem('tatl.thanks');
      if (thanked) document.getElementById('recStatus').textContent = thanked;
    },
    // After a save the next recording that needs the owner opens; nobody needs the owner: this one stays and shows its progress.
    async onSaved() {
      const res = await fetch('/api/recordings').catch(() => null);
      const next = res?.ok ? nextNeeding(await res.json(), id) : null;
      if (!next) return;
      sessionStorage.setItem('tatl.thanks', thanks(next));
      location.href = '/recording.html?id=' + encodeURIComponent(next.id);
    },
    // Save on the details form: back to the list, which shows the text.
    onDetailsSaved(text) {
      sessionStorage.setItem('tatl.saved', text);
      location.href = '/';
    },
    // Processed goes back to the list, which offers Undo. Back to open stays here.
    async onProcessed(processed) {
      const res = await fetch('/api/recordings/' + encodeURIComponent(id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ processed }) }).catch(() => null);
      if (!res?.ok) return 'Update failed.';
      if (!processed) {
        await view.refresh();
        return `${recordingTitle} is open again.`;
      }
      sessionStorage.setItem('tatl.processed', JSON.stringify({ id, title: recordingTitle }));
      location.href = '/';
    },
    onDeleted({ title }) {
      sessionStorage.setItem('tatl.deleted', title);
      location.href = '/';
    },
  });
}
