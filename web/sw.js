import { addToOutbox } from '/lib/outbox.js';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Web Share Target: keep the shared file in the outbox, then open the form.
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'POST' && new URL(request.url).pathname === '/share') event.respondWith(share(request));
});

async function share(request) {
  const files = (await request.formData()).getAll('audio').filter((f) => f instanceof File);
  if (!files.length) return Response.redirect('/', 303);
  const ids = [];
  for (const file of files) ids.push(await addToOutbox(file));
  return Response.redirect(`/recording.html?local=${ids[0]}`, 303);
}
