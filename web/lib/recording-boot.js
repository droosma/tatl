import { guard } from '/lib/session.js';
import { stateView, formatWhen } from '/lib/status.js';
import { userKey } from '/lib/profile-menu.js';
// The recording request starts with the sign-in check; load() takes this promise. A 401 is still decided by guard().
const id = new URLSearchParams(location.search).get('id');
if (id) globalThis.tatlEarly = { id, response: fetch('/api/recordings/' + encodeURIComponent(id)).catch(() => null) };
if (await guard()) {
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
  mountRecording(document.getElementById('recording'), {
    id,
    localId: new URLSearchParams(location.search).get('local'),
    onTitle(title, when) {
      document.getElementById('heading').textContent = title;
      document.title = `${title} · Tatl`;
      document.getElementById('when').textContent = when;
    },
    onReady: () => document.body.classList.remove('booting'),
    onDeleted({ title }) {
      sessionStorage.setItem('tatl.deleted', title);
      location.href = '/';
    },
  });
}
