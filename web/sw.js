import * as outbox from '/lib/outbox.js';
import { syncPending, recordingApi, uploadMetadata } from '/lib/sync.js';
import { tusUpload, check } from '/lib/tus-fetch.js';
import { withLock } from '/lib/lock.js';
import { fromShareSheet } from '/lib/share-origin.js';
const { addToOutbox } = outbox;

const channel = new BroadcastChannel('tatl-upload'); // the open pages show this progress in their upload bar
const VERSION = '__TATL_VERSION__';
const CACHE = `tatl-${VERSION}`;
// sw-shell.test.js keeps this list equal to the files under web/.
export const SHELL_FILES = [
  '/',
  '/add.html',
  '/index.html',
  '/recording.html',
  '/settings.html',
  '/lib/settings-data.js',
  '/lib/settings-onedrive.js',
  '/types.html',
  '/users.html',
  '/app.css',
  '/css/parts.css',
  '/css/menu.css',
  '/css/recording.css',
  '/css/who.css',
  '/css/work.css',
  '/css/progress.css',
  '/css/settings.css',
  '/css/users.css',
  '/lib/access.js',
  '/lib/users-page.js',
  '/lib/marker-svg.js',
  '/lib/walk.js',
  '/lib/wave.js',
  '/css/questions.css',
  '/css/read.css',
  '/css/words.css',
  '/lib/changed-words.js',
  '/lib/text-changes.js',
  '/manifest.webmanifest',
  '/lib/add-boot.js',
  '/lib/boot-guard.js',
  '/lib/recording/writing.js',
  '/lib/backdrop.js',
  '/lib/light.js',
  '/lib/light-boot.js',
  '/lib/light-body.js',
  '/lib/light-flight.js',
  '/lib/light-moods.js',
  '/lib/light-rounds.js',
  '/lib/light-wing.js',
  '/lib/add-page.js',
  '/lib/add-run.js',
  '/lib/add-resolve.js',
  '/lib/add-sheet.js',
  '/css/add.css',
  '/lib/bulk.js',
  '/lib/chip-editor.js',
  '/lib/chips.js',
  '/lib/clip-player.js',
  '/css/index.css',
  '/css/signin.css',
  '/lib/gate.js',
  '/css/bulk.css',
  '/lib/bulk-panel.js',
  '/lib/defer.js',
  '/lib/discard.js',
  '/lib/claude-expiry.js',
  '/lib/date-groups.js',
  '/lib/index-boot.js',
  '/lib/index-filters.js',
  '/lib/index-page.js',
  '/lib/index-select.js',
  '/lib/labels.js',
  '/lib/list-filter.js',
  '/lib/live.js',
  '/lib/outbox.js',
  '/lib/profile-menu.js',
  '/lib/questions.js',
  '/lib/work-pane.js',
  '/lib/row-text.js',
  '/lib/speakers.js',
  '/lib/recording-boot.js',
  '/lib/reporter.js',
  '/lib/recording-form.js',
  '/lib/recording-save.js',
  '/lib/recording-view.js',
  '/lib/recording/status.js',
  '/lib/recording/questions.js',
  '/lib/recording/speakers.js',
  '/lib/recording/files.js',
  '/lib/recording/read.js',
  '/lib/recording/edit-output.js',
  '/lib/recording/inbox.js',
  '/lib/recording/corrections.js',
  '/lib/recording/word-list.js',
  '/lib/recording/details.js',
  '/lib/recording/dom.js',
  '/lib/recording/joined.js',
  '/lib/recording/playback.js',
  '/lib/session.js',
  '/lib/top-title.js',
  '/lib/output-html.js',
  '/lib/settings-types.js',
  '/lib/settings-model-card.js',
  '/lib/settings-labels.js',
  '/lib/settings-dom.js',
  '/lib/settings-connections.js',
  '/lib/share-origin.js',
  '/lib/sync.js',
  '/lib/settings-boot.js',
  '/lib/settings-page.js',
  '/lib/settings-sections.js',
  '/lib/settings-seat.js',
  '/lib/settings-steps.js',
  '/lib/settings-version.js',
  '/lib/status.js',
  '/lib/types-page.js',
  '/lib/sync-boot.js',
  '/lib/upload-bar.js',
  '/lib/tus-fetch.js',
  '/lib/lock.js',
  '/lib/update-check.js',
  '/lib/upload.js',
  '/vendor/tus.min.js',
  '/icons/apple-touch-icon.png',
  '/icons/glyph-back.svg',
  '/icons/glyph-check.svg',
  '/icons/glyph-join.svg',
  '/icons/glyph-copy.svg',
  '/icons/glyph-cloud.svg',
  '/icons/glyph-expand.svg',
  '/icons/glyph-shrink.svg',
  '/icons/glyph-delete.svg',
  '/icons/glyph-chevron.svg',
  '/icons/glyph-chevron-dark.svg',
  '/icons/glyph-chevron-left.svg',
  '/icons/glyph-chevron-right.svg',
  '/icons/glyph-plus.svg', '/icons/glyph-search.svg', '/icons/glyph-filter.svg',
  '/icons/glyph-play.svg',
  '/icons/glyph-stop.svg',
  '/icons/glyph-ask.svg',
  '/icons/glyph-blocked.svg',
  '/icons/glyph-correcting.svg',
  '/icons/glyph-done.svg',
  '/icons/glyph-download.svg',
  '/icons/glyph-edit.svg',
  '/icons/glyph-keep.svg',
  '/icons/glyph-undo.svg',
  '/icons/glyph-failed.svg',
  '/icons/glyph-listening.svg',
  '/icons/glyph-profile.svg',
  '/icons/glyph-settings.svg',
  '/icons/glyph-signout.svg',
  '/icons/glyph-users.svg',
  '/icons/glyph-key.svg',
  '/icons/glyph-page.svg',
  '/icons/glyph-tag.svg',
  '/icons/glyph-tattling.svg',
  '/icons/glyph-transcribing.svg',
  '/icons/glyph-upload.svg',
  '/icons/glyph-waiting.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable.svg',
  '/icons/icon-mono.svg',
  '/icons/icon.svg',
  '/icons/maskable-192.png',
  '/icons/maskable-512.png',
  '/icons/mono-192.png',
];

self.addEventListener('install', (event) => event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL_FILES))));
self.addEventListener('activate', (event) => event.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()),
));
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  if (event.data?.type === 'sync') event.waitUntil(syncAll());
});
// Background Sync: throwing tells the browser to fire this event again later.
self.addEventListener('sync', (event) => {
  if (event.tag === 'tatl-upload') event.waitUntil(syncAll().then((r) => { if (r.retry) throw new Error('retry'); }));
});

// Web Share Target: keep the shared file in the outbox, then open the add screen.
// Other same-origin GETs outside /api/ and /.auth/ come from the cache.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method === 'POST' && url.pathname === '/share') return event.respondWith(fromShareSheet(request) ? share(request) : new Response('Forbidden', { status: 403 }));
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.auth/')) return;
  event.respondWith(serve(request, url));
});

const versionKnown = !VERSION.startsWith('__'); // the host replaces the placeholder; a raw file has none

async function serve(request, url) {
  const cache = await caches.open(CACHE);
  // Navigations match without the query string, so /recording.html?id=x finds /recording.html.
  const key = request.mode === 'navigate' ? url.pathname : request;
  const cached = await cache.match(key);
  if (versionKnown && cached) return cached;
  try {
    const response = await Promise.race([
      fetch(request),
      new Promise((_, reject) => setTimeout(reject, 3000, new Error('timeout'))),
    ]);
    if (response.ok && request.mode !== 'navigate') cache.put(request, response.clone());
    return response;
  } catch (error) {
    if (cached) return cached;
    throw error;
  }
}

async function share(request) {
  const files = (await request.formData()).getAll('audio').filter((f) => f instanceof File);
  if (!files.length) return Response.redirect('/', 303);
  const ids = [];
  for (const file of files) ids.push(await addToOutbox(file, 'share'));
  return Response.redirect(`/add.html?local=${ids.join(',')}`, 303);
}

// A page removed a file, or changed how it must upload: stop it. The run in progress read the records before that,
// so one more run follows it.
const stops = new Map(); // localId -> AbortController of the upload in flight
let running = null;
let again = false;
channel.onmessage = ({ data }) => {
  if (!data?.removed && !data?.restart) return;
  again = !!running;
  stops.get(data.localId)?.abort();
};

const json = (method, path, body) => fetch(path, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(check);
const api = recordingApi(json);
const upload = ({ localId }) => withLock(localId, async () => {
  const stop = new AbortController();
  stops.set(localId, stop); // before the read, so no removal is missed
  const record = (await outbox.get(localId)) ?? {};
  const { file, uploadUrl } = record;
  if (!file) return null; // the page uploaded it meanwhile
  const metadata = await uploadMetadata(record, outbox);
  if (!metadata) return null; // a part waits for its lead
  const sent = await tusUpload({
    file, endpoint: '/api/uploads', metadata, uploadUrl, fetchFn: (url, init) => fetch(url, { ...init, signal: stop.signal }), onUrl: (url) => outbox.setUploadUrl(localId, url),
    onProgress: (done, total) => channel.postMessage({ localId, sent: done, total }),
  }).catch((e) => {
    if (stop.signal.aborted) return null;
    channel.postMessage({ localId, failed: true });
    throw e;
  });
  if (!sent) return null;
  // Inside the lock: once it is free the page checks the file, and a file that is still there is uploaded twice.
  await outbox.markUploaded(localId, sent.recordingId);
  return sent;
});

async function syncOnce() {
  const result = await syncPending({ outbox, upload, api });
  if (result.retry) await self.registration.sync?.register('tatl-upload');
  for (const client of await self.clients.matchAll({ includeUncontrolled: true })) {
    client.postMessage({ type: 'sync-result', uploaded: result.uploaded, failed: result.failed, auth: result.auth });
  }
  return result;
}

/** One run at a time; a call during a run joins it. */
export const syncAll = () => (running ??= (async () => {
  let result;
  do {
    again = false;
    result = await syncOnce();
  } while (again);
  return result;
})().finally(() => { running = null; }));
