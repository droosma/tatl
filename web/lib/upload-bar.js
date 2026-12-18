// The upload bar: files in the outbox that are not uploaded yet, on every page.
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
  let text = `Uploading ${plural(left)} · ${percent}%`;
  let action = null;
  if (!online) text = `${plural(left)} ${left === 1 ? 'waits' : 'wait'} for a connection.`;
  else if (auth) { text = 'Sign in to continue the upload.'; action = 'login'; }
  else if (!running) { text = `${plural(left)} ${left === 1 ? 'is' : 'are'} not uploaded yet.`; action = 'retry'; }
  return { hidden: left === 0, text, percent, action, rows };
}



/** Mounts the bar after header.top and keeps it in step with the outbox, the channel and the service worker. */
export async function startUploadBar() {
  const header = document.querySelector('header.top');
  if (!header) return;
  const outbox = await import('/lib/outbox.js');
  const { sync } = await import('/lib/sync-boot.js'); // it also asks the service worker to upload
  const files = new Map();
  const state = { online: navigator.onLine, auth: false, running: true };

  const bar = document.createElement('section');
  bar.className = 'upload-bar';
  bar.hidden = true;
  bar.innerHTML = '<details><summary><span class="ub-text"></span><progress max="100"></progress></summary><ul></ul></details><p class="ub-act"></p><span class="vh" role="status"></span>';
  const slot = header.querySelector('[data-upload-slot]'); // the home page keeps the bar inside the top bar
  if (slot) slot.replaceWith(bar); else header.after(bar);
  const $ = (s) => bar.querySelector(s);
  let announced = '';

  function render() {
    const m = barModel(files, state);
    bar.hidden = m.hidden;
    $('.ub-text').textContent = m.text;
    $('summary progress').hidden = m.action !== null || !state.online;
    $('summary progress').value = m.percent;
    const label = m.text.replace(/ · \d+%$/, '');
    if (label !== announced) { announced = label; $('[role=status]').textContent = label; }
    const act = $('.ub-act');
    act.replaceChildren();
    if (m.action === 'login') {
      const a = Object.assign(document.createElement('a'), { textContent: 'Sign in', href: '/.auth/login/github?post_login_redirect_uri=' + encodeURIComponent(location.pathname + location.search) });
      act.append(a);
    } else if (m.action === 'retry') {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Try again', onclick: retry });
      act.append(b);
    }
    const list = $('ul');
    list.replaceChildren(...m.rows.map((r) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = r.name; // user input
      const p = Object.assign(document.createElement('progress'), { max: 100, value: r.percent });
      const t = document.createElement('span');
      t.textContent = r.text;
      li.append(name, p, t);
      return li;
    }));
    if (location.pathname !== '/add.html' && files.size) { // a press opens the sheet again
      const ids = [...files.keys()];
      const open = Object.assign(document.createElement('a'), { className: 'ub-open', textContent: 'Open the sheet', href: `/add.html?local=${ids.join(',')}` });
      open.addEventListener('click', (e) => { if (!dispatchEvent(new CustomEvent('tatl-open-sheet', { cancelable: true, detail: { ids } }))) e.preventDefault(); });
      const item = document.createElement('li');
      item.append(open);
      list.append(item);
    }
    if (m.hidden) files.clear(); // a new run starts counting again
  }

  async function refresh() {
    const records = (await outbox.all()).filter((r) => r.file);
    const lands = [];
    for (const r of records) if (!files.has(r.localId)) files.set(r.localId, { name: r.file.name, size: r.file.size, sent: 0, state: 'waiting' });
    const open = new Set(records.map((r) => r.localId));
    for (const [id, f] of files) if (!open.has(id) && f.state !== 'uploaded') { f.state = 'uploaded'; lands.push(id); }
    render();
    if (lands.length) dispatchEvent(new Event('tatl-uploaded')); // the home list adds each recording as its file lands
  }

  function onMessage({ localId, sent, total, failed }) {
    const f = files.get(localId);
    if (!f) return void refresh();
    if (failed) { f.state = 'failed'; state.running = false; } else { f.state = 'uploading'; f.sent = sent; f.size = total || f.size; state.running = true; state.auth = false; }
    render();
  }

  function retry() {
    state.running = true; state.auth = false;
    for (const f of files.values()) if (f.state === 'failed') f.state = 'waiting';
    render();
    if (window.tus) sync().then(refresh);
    else navigator.serviceWorker?.ready.then((reg) => reg.active?.postMessage({ type: 'sync' }));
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
