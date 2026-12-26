// Export and import on Settings. The browser does the download, so that it shows the progress and the file never is in the memory of
// the page. The download starts in a hidden frame: a file does not load the frame, an error does. Only then the page asks why.
import { sizeText as smallSize } from './add-page.js';
import { h, btn, recordings } from './settings-dom.js';

const EXPORT = '/api/export';
const GB = 1024 ** 3;
const RUNS = 'The download runs in your browser. Look in its downloads. If you do not see it there, press the button again.';
const NOT_STARTED = 'The export did not start. Try again in a moment.';

export const sizeText = (bytes) => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : smallSize(bytes));

/** Why the export did not start, with the way on. The question starts no download: the answer is cut as soon as it has a status. */
async function reason() {
  const stop = new AbortController();
  try {
    const response = await fetch(EXPORT, { signal: stop.signal });
    if (response.status === 401) return 'You are signed out. Sign in on the home page, then export again.';
    if (response.status === 403) return 'This user is not allowed to export.';
    if (response.status === 409 && (await response.json().catch(() => null))?.reason === 'export-running') {
      return 'An export of yours is still running. Wait until that download ends, then press again.';
    }
    if (response.status === 409) return 'Another change to your data is running. Try again in a moment.';
    return NOT_STARTED;
  } catch {
    return 'I could not reach Tatl. Check your connection, then press again.';
  } finally {
    stop.abort();
  }
}

export function exportCard() {
  const amount = h('p', { id: 'export-amount', role: 'status', textContent: 'Counting your recordings…' });
  const status = h('p', { id: 'export-status', role: 'status' });
  const error = h('p', { id: 'export-error', role: 'alert' });
  const button = btn('Export everything', start, 'primary');
  const root = h('section', { className: 'card set-card', id: 'export' },
    h('h2', { textContent: 'Export' }),
    h('p', { textContent: 'The file has your recordings with their texts, your types and your settings. Your Speech key and Claude token are not in it.' }),
    amount, button, status, error);

  let presses = 0;
  function start() {
    const mine = ++presses;
    error.textContent = '';
    status.textContent = RUNS;
    // A new frame for each press: taking an old one away could stop its download.
    const frame = h('iframe', { hidden: true, title: 'Export download', src: EXPORT });
    frame.addEventListener('load', async () => {
      const why = await reason();
      if (mine !== presses) return;
      status.textContent = '';
      error.textContent = why;
    });
    root.append(frame);
  }

  async function count() {
    const size = await fetch(`${EXPORT}/size`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!size) amount.textContent = 'I could not count your recordings. You can still export.';
    else if (!size.recordings) amount.textContent = 'You have no recordings yet. The file has your types and settings.';
    else amount.textContent = `${recordings(size.recordings)}, ${sizeText(size.bytes)}`;
  }
  count();
  return root;
}
