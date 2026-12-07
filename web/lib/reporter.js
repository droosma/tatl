// Reports script errors, rejections and stuck uploads to the host. No page text: only kind, message, script file and line, app version.
const MAX_REPORTS = 10;
const STUCK_MS = 10 * 60 * 1000;
const defaultPost = (body) => fetch('/api/telemetry/client', { method: 'POST', body, headers: { 'content-type': 'application/json' } });

/** The app version is the suffix of the service worker cache name (tatl-<version>). */
export async function appVersion(cacheStorage = globalThis.caches) {
  try { return (await cacheStorage.keys()).find((k) => k.startsWith('tatl-'))?.slice(5) ?? 'unknown'; } catch { return 'unknown'; }
}

/** Offline or failed posts are dropped, never queued. hello:true also counts this page load as a session. */
export function startReporter({ version, post = defaultPost, target = globalThis, outbox, hello = false, now = Date.now, checkEveryMs = 60000 }) {
  let sent = 0;
  const send = (kind, message, source, line) => {
    if (sent >= MAX_REPORTS) return;
    sent++;
    const body = JSON.stringify({ kind, message: String(message ?? '').slice(0, 300), source: source || null, line: line || null, version });
    Promise.resolve().then(() => post(body)).catch(() => {});
  };
  if (hello) Promise.resolve().then(() => post(JSON.stringify({ kind: 'start', message: '', source: null, line: null, version }))).catch(() => {});
  target.addEventListener('error', (e) => send('error', e.message, e.filename, e.lineno));
  target.addEventListener('unhandledrejection', (e) => send('rejection', e.reason?.message ?? e.reason));
  if (outbox) {
    const told = new Set();
    const check = async () => {
      for (const r of await outbox.pending().catch(() => [])) {
        if (r.file && now() - r.createdAt > STUCK_MS && !told.has(r.localId)) { told.add(r.localId); send('outbox_stuck', 'upload waiting over 10 minutes'); }
      }
    };
    setInterval(check, checkEveryMs).unref?.(); // unref: lets the node test exit
  }
}
