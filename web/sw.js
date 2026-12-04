import { addToOutbox } from '/lib/outbox.js';

const VERSION = '__TATL_VERSION__';
const CACHE = `tatl-${VERSION}`;
// sw-shell.test.js keeps this list equal to the files under web/.
export const SHELL_FILES = [
  '/',
  '/add.html',
  '/index.html',
  '/recording.html',
  '/settings.html',
  '/types.html',
  '/app.css',
  '/manifest.webmanifest',
  '/lib/add-boot.js',
  '/lib/add-page.js',
  '/lib/add-run.js',
  '/lib/claude-expiry.js',
  '/lib/index-boot.js',
  '/lib/index-page.js',
  '/lib/live.js',
  '/lib/outbox.js',
  '/lib/questions.js',
  '/lib/recording-boot.js',
  '/lib/recording-form.js',
  '/lib/recording-page.js',
  '/lib/session.js',
  '/lib/settings-boot.js',
  '/lib/settings-page.js',
  '/lib/status.js',
  '/lib/types-boot.js',
  '/lib/types-page.js',
  '/lib/types-ui.js',
  '/lib/sync-boot.js',
  '/lib/upload.js',
  '/vendor/tus.min.js',
  '/icons/apple-touch-icon.png',
  '/icons/fairy-trail.svg',
  '/icons/fairy.svg',
  '/icons/glyph-back.svg',
  '/icons/glyph-blocked.svg',
  '/icons/glyph-correcting.svg',
  '/icons/glyph-done.svg',
  '/icons/glyph-download.svg',
  '/icons/glyph-failed.svg',
  '/icons/glyph-listening.svg',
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
self.addEventListener('message', (event) => { if (event.data?.type === 'SKIP_WAITING') self.skipWaiting(); });

// Web Share Target: keep the shared file in the outbox, then open the add screen.
// Other same-origin GETs outside /api/ and /.auth/ come from the cache.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method === 'POST' && url.pathname === '/share') return event.respondWith(share(request));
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
  for (const file of files) ids.push(await addToOutbox(file));
  return Response.redirect(`/add.html?local=${ids[0]}`, 303);
}
