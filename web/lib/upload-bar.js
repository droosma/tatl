// The upload status in the header: one label for the files in the outbox that are not uploaded yet, on every page but add.
const plural = (n) => `${n} file${n === 1 ? '' : 's'}`;
const pct = (sent, size) => (size ? Math.min(100, Math.floor((sent / size) * 100)) : 0);
const ROW_TEXT = { waiting: 'Waiting', uploaded: 'Uploaded', failed: 'Upload failed' };

/**
 * files: Map(localId -> { name, size, sent, state }), state 'waiting' | 'uploading' | 'uploaded' | 'failed'.
 * The percentage counts every file seen, so a file that lands does not lower it.
 */
export function barModel(files, { online = true, auth = false, running = true } = {}) {
  const all = [...files].map(([localId, f]) => ({ localId, ...f }));
  const left = all.filter((f) => f.state !== 'uploaded').length;
  const size = all.reduce((sum, f) => sum + f.size, 0);
  const sent = all.reduce((sum, f) => sum + (f.state === 'uploaded' ? f.size : Math.min(f.sent, f.size)), 0);
  const percent = pct(sent, size);
  const rows = all.map((f) => {
    const p = f.state === 'uploaded' ? 100 : pct(f.sent, f.size);
    return { localId: f.localId, name: f.name, percent: p, text: f.state === 'uploading' ? `Uploading ${p}%` : ROW_TEXT[f.state] };
  });
  let text = `${plural(left)}, ${percent}%`;
  let spoken = `Uploading ${plural(left)}`; // without the number: a screen reader hears it once
  let action = null;
  if (!online) text = `${plural(left)} ${left === 1 ? 'waits' : 'wait'} for a connection.`;
  else if (auth) { text = 'Sign in to continue the upload.'; action = 'login'; }
  else if (!running) { text = `${plural(left)} ${left === 1 ? 'is' : 'are'} not uploaded yet.`; action = 'retry'; }
  if (action || !online) spoken = text;
  return { hidden: left === 0, text, spoken, percent, action, rows };
}
/**
 * Brings files in step with the outbox records. A record without a file is uploaded. A file whose record is gone
 * was removed: it leaves the list and counts as nothing. Returns the ids that landed now.
 */
export function settle(files, records) {
  const byId = new Map(records.map((r) => [r.localId, r]));
  const lands = [];
  for (const r of records) if (r.file && !files.has(r.localId)) files.set(r.localId, { name: r.file.name, size: r.file.size, sent: 0, state: 'waiting' });
  for (const [id, f] of files) {
    const record = byId.get(id);
    if (!record) files.delete(id);
    else if (!record.file && f.state !== 'uploaded') { f.state = 'uploaded'; lands.push(id); }
  }
  return lands;
}

/** Mounts the label in header.top and keeps it in step with the outbox, the channel and the service worker. */
export async function startUploadBar() {
  const header = document.querySelector('header.top');
  if (!header) return;
  const outbox = await import('/lib/outbox.js');
  const { sync } = await import('/lib/sync-boot.js'); // it also asks the service worker to upload
  const { discardUpload, confirmRemove, tellUploaded } = await import('/lib/discard.js');
  const files = new Map();
  const state = { online: navigator.onLine, auth: false, running: true };

  const bar = document.createElement('section');
  bar.className = 'upload-bar';
  bar.hidden = true;
  bar.innerHTML = '<details><summary><span class="ub-text"></span></summary><ul></ul></details><p class="ub-act"></p><span class="vh" role="status"></span>';
  const slot = header.querySelector('[data-upload-slot]'); // the home page names its place; elsewhere it stands before the profile
  if (slot) slot.replaceWith(bar); else header.insertBefore(bar, header.querySelector('.profile'));
  const onAdd = location.pathname === '/add.html'; // the rows of the sheet say it there; only the way to sign in stays
  const $ = (s) => bar.querySelector(s);
  let announced = '';
  const rows = new Map(); // localId -> the nodes of its row
  const open = Object.assign(document.createElement('a'), { className: 'ub-open', textContent: 'Open the sheet' });
  open.addEventListener('click', (e) => { if (!dispatchEvent(new CustomEvent('tatl-open-sheet', { cancelable: true, detail: { ids: [...files.keys()] } }))) e.preventDefault(); });
  const openItem = document.createElement('li');
  openItem.append(open);

  function render() {
    const m = barModel(files, state);
    bar.hidden = m.hidden || (onAdd && m.action !== 'login');
    $('.ub-text').textContent = m.text;
    bar.toggleAttribute('data-progress', state.online && !m.action); // only the short "2 files, 40%" stays on one line
    if (m.spoken !== announced) { announced = m.spoken; $('[role=status]').textContent = m.spoken; }
    const act = $('.ub-act');
    act.replaceChildren();
    if (m.action === 'login') {
      const a = Object.assign(document.createElement('a'), { textContent: 'Sign in', href: '/.auth/login/github?post_login_redirect_uri=' + encodeURIComponent(location.pathname + location.search) });
      act.append(a);
    } else if (m.action === 'retry') {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Try again', onclick: retry });
      act.append(b);
    }
    renderList(m.rows);
    if (m.hidden) { files.clear(); state.running = true; } // a new run starts counting again
  }

  // The rows stay in the page while the numbers change, so a press on Remove or focus is not lost.
  function renderList(models) {
    const list = $('ul');
    for (const [id, row] of rows) if (!models.some((m) => m.localId === id)) { row.li.remove(); rows.delete(id); }
    for (const m of models) {
      let row = rows.get(m.localId);
      if (!row) {
        const li = document.createElement('li');
        const name = Object.assign(document.createElement('span'), { textContent: m.name }); // user input
        const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'btn quiet ub-remove', textContent: 'Remove', ariaLabel: `Remove ${m.name}`, onclick: () => ask(m.localId, m.name) });
        const progress = Object.assign(document.createElement('progress'), { max: 100 });
        const text = document.createElement('span');
        li.append(name, remove, progress, text);
        list.insertBefore(li, openItem.parentNode === list ? openItem : null);
        rows.set(m.localId, row = { li, remove, progress, text });
      }
      row.progress.value = m.percent;
      row.text.textContent = m.text;
      row.remove.hidden = files.get(m.localId)?.state === 'uploaded';
    }
    if (!onAdd && files.size) { // a press opens the sheet again
      open.href = `/add.html?local=${[...files.keys()].join(',')}`;
      if (openItem.parentNode !== list) list.append(openItem);
    } else openItem.remove();
  }

  async function ask(localId, name) {
    const removed = (await confirmRemove(name)) && (await discardUpload(localId, outbox));
    if (!removed) return refresh();
    await refresh();
    if (removed === 'uploaded') await tellUploaded(name); // the bar hides when this was the last file
    $('summary').focus();
    upload();
  }

  // Settings and Users have no tus: there the service worker uploads.
  function upload() {
    if (window.tus) sync().then(refresh);
    else navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage({ type: 'sync' }));
  }

  async function refresh() {
    const records = await outbox.all().catch(() => null);
    if (!records) return; // storage that cannot be read: keep what shows, the next refresh reads again
    const lands = settle(files, records);
    render();
    if (lands.length) dispatchEvent(new Event('tatl-uploaded')); // the home list adds each recording as its file lands
  }

  function onMessage({ localId, sent, total, failed, removed, restart }) {
    const f = files.get(localId);
    if (!f || removed) return void refresh();
    if (restart) { f.state = 'waiting'; f.sent = 0; return render(); }
    if (failed) { f.state = 'failed'; state.running = false; } else { f.state = 'uploading'; f.sent = sent; f.size = total || f.size; state.running = true; state.auth = false; }
    render();
  }

  function retry() {
    state.running = true; state.auth = false;
    for (const f of files.values()) if (f.state === 'failed') f.state = 'waiting';
    render();
    upload();
  }

  const channel = new BroadcastChannel('tatl-upload'); // a separate instance: a channel does not hear its own posts
  channel.onmessage = (e) => onMessage(e.data);
  navigator.serviceWorker?.addEventListener('message', ({ data }) => {
    if (data?.type !== 'sync-result') return;
    state.auth = !!data.auth;
    state.running = !(data.auth || data.failed);
    refresh();
  });
  addEventListener('online', () => { state.online = true; render(); });
  addEventListener('offline', () => { state.online = false; render(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  // The outbox is the truth for "uploaded": a lost message must not leave the bar visible.
  setInterval(() => { if (files.size) refresh(); }, 2000);
  await refresh();
}
