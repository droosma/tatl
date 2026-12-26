// Export and import on Settings. The browser does the download, so that it shows the progress and the file never is in the memory of
// the page. The download starts in a hidden frame: a file does not load the frame, an error does. Only then the page asks why.
import { sizeText as smallSize } from './add-page.js';
import { resumableUpload } from './upload.js';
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
    if (response.status === 403) return 'This user is not allowed to export. Ask an admin of this Tatl for access, or sign out and sign in as another user.';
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
  root.recount = count;
  count();
  return root;
}

const IMPORT = '/api/import';
const POLL = 2000;
const RETRY = 5000;
const NOT_TATL = 'This is not an export of Tatl. Choose the file that Export everything made.';
const DAMAGED = 'The file is damaged. Copy it again or make a new export, then choose it.';
const TOO_LARGE_VALUE = 'The file has a value that is larger than Tatl takes. Make a new export, then choose it.';
const DISK_FULL = 'The file is too large for the disk of the server. Make room on the server, then choose the file again.';
const FAILED = 'The import failed. Choose the file again. If it fails again, look at the log of the server.';
const REFUSED = {
  'not-a-zip': NOT_TATL, 'no-manifest': NOT_TATL, 'unknown-file': NOT_TATL, 'bad-path': NOT_TATL, 'duplicate-file': NOT_TATL, link: NOT_TATL,
  'newer-format': 'A newer Tatl made this file. Update this Tatl first, then choose the file again.',
  damaged: DAMAGED, 'content-mismatch': DAMAGED,
  'json-too-large': TOO_LARGE_VALUE, 'value-over-limit': TOO_LARGE_VALUE,
  'disk-full': DISK_FULL,
  'upload-expired': 'The upload waited too long and Tatl removed it. Choose the file again.',
  failed: FAILED,
};
const PROBLEMS = {
  damaged: 'its details are damaged',
  'missing-file': 'one of its files is missing',
  'hash-mismatch': 'one of its files is damaged',
  'bad-value': 'it has a value that Tatl does not take',
  'not-added': 'its parts or steps repeat, or its id is in use',
};
const SIGNED_OUT = 'You are signed out. Sign in on the home page, then come back.';
const NOT_ALLOWED = 'This user is not allowed to import. Ask an admin of this Tatl for access, or sign out and sign in as another user.';
const UNREADABLE = 'I can no longer read the file. Choose it again.';
const ACCESS = { 401: SIGNED_OUT, 403: NOT_ALLOWED };
const OTHER_UPLOAD = 'Another upload is waiting. Choose that same file on the device that sent it, or press Stop first.';
const NO_ANSWER = 'I could not reach Tatl. I try again by itself.';
const NOT_STOPPED = 'I could not stop the import. It goes on. Press Stop again.';

const summary = ({ added, alreadyThere }) => [
  added ? `${recordings(added)} added.` : 'No recordings added.',
  alreadyThere ? `${alreadyThere} ${alreadyThere === 1 ? 'was' : 'were'} already there.` : '',
].filter(Boolean).join(' ');

/** An upload error that the same file can get past later: no answer, a server error or a lock. */
const passing = (status, body) => !status || status >= 500 || status === 423 || (status === 409 && !body.includes('import-running'));
const answerOf = (error) => [error?.originalResponse?.getStatus() ?? 0, error?.originalResponse?.getBody() ?? ''];

export function importCard(changed = () => {}) {
  const file = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
  const choose = btn('Choose a file', () => file.click(), 'primary');
  const line = h('p', { id: 'import-line', hidden: true });
  const bar = h('progress', { id: 'import-progress', max: 100, hidden: true });
  bar.setAttribute('aria-label', 'Import progress');
  const note = h('p', { id: 'import-note', hidden: true });
  const error = h('p', { id: 'import-error', role: 'alert' });
  const heard = h('p', { id: 'import-heard', className: 'vh', role: 'status' });
  const result = h('div', { id: 'import-result', hidden: true });
  const keys = h('div', { id: 'import-keys', hidden: true });
  const stop = btn('Stop', ask, 'danger');
  stop.hidden = true;
  const actions = h('div', { className: 'actions' }, choose, stop);
  const root = h('section', { className: 'card set-card', id: 'import' },
    h('h2', { textContent: 'Import' }),
    h('p', { textContent: 'Adds what is in the file. Nothing that you have changes.' }),
    line, bar, note, result, keys, actions, error, heard, file);

  let job; // the answer of GET /api/import; undefined: not known, null: no import
  let unread = ''; // why the last read gave no answer
  let refused = ''; // why the server did not take the file
  let stopped = '';
  let unstopped = ''; // the last Stop did not reach the server
  let local = null; // the upload of this page: { upload, sent, total, waiting }
  let running = false; // an import was on its way at the last draw
  let reads = 0;
  let poll;
  let retry;

  const say = (text) => { if (heard.textContent !== text) heard.textContent = text; };
  const active = () => job?.phase === 'uploading' || job?.phase === 'reading';

  async function read(back) {
    const mine = ++reads;
    clearTimeout(poll);
    const response = await fetch(IMPORT).catch(() => null);
    const body = response?.ok ? await response.json().catch(() => null) : null;
    if (mine !== reads) return;
    unread = '';
    if (response?.status === 404) job = null;
    else if (['uploading', 'reading', 'done', 'refused'].includes(body?.phase)) job = body;
    else if (response?.status === 401) unread = SIGNED_OUT;
    else if (response?.status === 403) unread = NOT_ALLOWED;
    else unread = NO_ANSWER;
    if (!unread && job?.phase !== 'uploading' && refused === OTHER_UPLOAD) refused = '';
    if (!unread && !job && !local) unstopped = '';
    if (back === true && !unread) { // the person can have signed in meanwhile
      if (Object.values(ACCESS).includes(refused)) refused = '';
      if (Object.values(ACCESS).includes(unstopped)) unstopped = '';
    }
    draw();
    const again = unread ? unread === NO_ANSWER : active() && !local;
    if (again && !document.hidden) poll = setTimeout(read, POLL);
  }

  function draw() {
    const reading = !local && job?.phase === 'reading';
    const waiting = !local && job?.phase === 'uploading';
    const ended = !local && (job?.phase === 'done' || job?.phase === 'refused');
    const busy = !!local || reading || waiting;
    if (ended) unstopped = '';

    let text = '';
    let value = null;
    let hint = '';
    if (local) {
      value = local.total ? Math.floor((local.sent / local.total) * 100) : 0;
      text = `Uploading ${value}%`;
      hint = local.waiting || 'Keep this page open until the upload is done.';
    } else if (reading) {
      text = job.total ? `${job.done} of ${job.total} ${job.total === 1 ? 'recording' : 'recordings'}` : 'Reading the file…';
      if (job.total) value = Math.floor((job.done / job.total) * 100);
      hint = 'You can close this page. The import goes on.';
    } else if (waiting) {
      hint = 'An upload is not finished. Choose the same file again to go on. If another device sends it, wait.';
    }
    line.textContent = text;
    line.hidden = !text;
    bar.hidden = !local && !reading;
    if (value === null) bar.removeAttribute('value');
    else bar.value = value;
    note.textContent = hint || stopped;
    note.hidden = !note.textContent;
    choose.hidden = !!local || reading;
    stop.hidden = !busy;
    actions.hidden = choose.hidden && stop.hidden;

    const why = ended && job.phase === 'refused' ? REFUSED[job.reason] ?? FAILED : '';
    const message = refused || unstopped || why || unread;
    if (error.textContent !== message) error.textContent = message;
    drawResult(ended);
    drawKeys();

    if (ended && running) {
      say(job.phase === 'done' ? `Import finished. ${summary(job)}` : 'The import stopped.');
      changed();
    }
    else if (busy && !running) say('Import started.');
    running = busy;
  }

  let shownResult = '';
  function drawResult(ended) {
    const show = ended && (job.phase === 'done' || job.added + job.alreadyThere + job.problems.length > 0);
    result.hidden = !show;
    const key = show ? JSON.stringify([job.phase, job.total, job.added, job.alreadyThere, job.problems]) : '';
    if (key === shownResult) return; // a new read must not take the focus away
    shownResult = key;
    result.replaceChildren();
    if (!show) return;
    const head = job.phase === 'done' && !job.total ? 'The file has no recordings. Its types and settings are added.' : summary(job);
    result.append(h('p', { textContent: head }));
    const bad = job.problems.length;
    if (bad) {
      result.append(h('p', { textContent: `${recordings(bad)} could not be read:` }),
        h('ul', {}, ...job.problems.map((p) => h('li', { textContent: `${p.folder}: ${PROBLEMS[p.reason] ?? 'it could not be read'}` }))),
        h('p', { textContent: 'To get what is missing, make a new export and import it again. Recordings that are already there are skipped.' }));
    }
    result.append(h('p', {}, h('a', { className: 'btn', href: '/', textContent: 'See your recordings' })));
  }

  let shownKeys = '';
  function drawKeys() {
    const missing = local || !job ? [] : [job.speechKeyMissing && 'Speech key', job.claudeTokenMissing && 'Claude token'].filter(Boolean);
    keys.hidden = !missing.length;
    const key = missing.length ? JSON.stringify([missing, job.speechEndpoint]) : '';
    if (key === shownKeys) return;
    shownKeys = key;
    keys.replaceChildren();
    if (!missing.length) return;
    keys.append(h('p', { textContent: `Your ${missing.join(' and ')} ${missing.length > 1 ? 'are' : 'is'} missing. Add ${missing.length > 1 ? 'them' : 'it'}, so that Tatl can work on your recordings.` }));
    if (job.speechEndpoint) {
      const address = job.speechEndpoint;
      const copied = h('span', { role: 'status' });
      const copy = btn('Copy the address', async () => {
        copied.textContent = await navigator.clipboard.writeText(address).then(() => 'Copied.', () => 'I could not copy. Select the address and copy it.');
      });
      keys.append(h('p', {}, 'Speech address in the file: ', h('code', { textContent: address })), h('p', {}, copy, ' ', copied));
    }
    keys.append(h('p', {}, btn('Go to Connections', () => keys.dispatchEvent(new CustomEvent('tatl:go', { bubbles: true, detail: { route: 'connections' } })))));
  }

  function send(chosen) {
    reads++; // an older read must not draw over this upload
    clearTimeout(poll);
    refused = stopped = unstopped = unread = '';
    job = null; // an earlier import is not the end of this one
    const mine = local = { sent: 0, total: chosen.size, waiting: '' };
    mine.upload = resumableUpload(globalThis.tus, chosen, {
      endpoint: `${IMPORT}/upload`,
      removeFingerprintOnSuccess: true,
      retryDelays: null,
      onProgress: (sent, total) => {
        if (local !== mine) return;
        Object.assign(mine, { sent, total, waiting: '' });
        draw();
      },
      onSuccess: () => {
        if (local !== mine) return;
        local = null;
        job = { phase: 'reading', done: 0, total: 0, added: 0, alreadyThere: 0, problems: [] };
        draw();
        read();
      },
      onError: (failure) => {
        if (local !== mine) return;
        const [status, body] = answerOf(failure);
        if (passing(status, body)) {
          later(mine, status);
          // A file that was moved or changed also gives no answer. No retry can send it.
          if (!status) chosen.slice(0, 1).arrayBuffer().catch(() => giveUp(mine, UNREADABLE));
          return;
        }
        giveUp(mine, status === 413 ? DISK_FULL : status === 409 ? OTHER_UPLOAD : ACCESS[status]
          ?? (status === 404 || status === 410 ? 'The upload was stopped or is too old. Choose the file again.' : 'Tatl did not take the file. Try again in a moment.'));
      },
    }, () => local === mine);
    draw();
  }

  function giveUp(mine, why) {
    if (local !== mine) return;
    clearTimeout(retry);
    local = null;
    mine.upload.abort().catch(() => {});
    unstopped = '';
    refused = why;
    running = false; // a read during this upload can have brought an earlier end back
    draw();
    read();
  }

  function later(mine, status) {
    mine.waiting = status ? 'Tatl could not take the file just now. The upload goes on by itself.' : 'No connection. The upload goes on by itself.';
    say(mine.waiting);
    draw();
    clearTimeout(retry);
    retry = setTimeout(goOn, RETRY);
  }

  function goOn() {
    clearTimeout(retry);
    if (!local?.waiting) return;
    local.waiting = '';
    draw();
    local.upload.start();
  }

  async function ask() {
    if (!confirm('Stop the import? The recordings that are already added stay.')) return;
    const mine = local;
    unstopped = error.textContent = ''; // a second failure is said again
    clearTimeout(retry);
    local = null; // the upload says nothing more to this page
    mine?.upload.abort().catch(() => {});
    reads++;
    clearTimeout(poll);
    const response = await fetch(IMPORT, { method: 'DELETE' }).catch(() => null);
    if (!response?.ok) {
      unstopped = ACCESS[response?.status] ?? NOT_STOPPED;
      if (mine) {
        local = mine;
        mine.waiting = '';
        mine.upload.start();
        draw();
      } else await read();
      return;
    }
    job = null;
    running = false;
    refused = unread = '';
    stopped = 'Import stopped. The recordings that are already added stay.';
    say(stopped);
    changed();
    draw();
    choose.focus();
  }

  file.addEventListener('change', () => {
    const chosen = file.files[0];
    file.value = ''; // the same file can be chosen again
    if (chosen) send(chosen);
  });
  addEventListener('online', goOn);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) read(true); else clearTimeout(poll); });
  document.addEventListener('tatl:settings', read); // a key was saved
  read();
  return root;
}
