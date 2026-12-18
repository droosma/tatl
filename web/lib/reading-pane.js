import { setOutputHtml } from './output-html.js';

/** Wide screens only: CSS hides the pane below this width, and the list works as before. */
export const WIDE = '(min-width: 1024px)';

const enc = encodeURIComponent;

/**
 * The reading pane. `els` holds root, title, date, open, download, copy, body.
 * The server sends the HTML fragment; `setOutputHtml` puts it in.
 * A slow answer for an earlier choice never replaces the text of a later one.
 */
export function createReadingPane(els, { fetchImpl = (...a) => fetch(...a), onChange = () => {} } = {}) {
  let current = null;
  let seq = 0, output = true;

  async function load(id) {
    const mine = ++seq;
    const res = await fetchImpl(`/api/recordings/${enc(id)}/output-view`, { cache: 'no-store' }).catch(() => null);
    const html = res?.ok ? await res.text().catch(() => null) : null;
    if (mine !== seq) return; // a later choice or a clear took over
    if (html !== null) setOutputHtml(els.body, html);
    else els.body.textContent = res?.status === 404 ? 'This recording has no output.' : 'I could not read this output. Try again.';
    if (res?.status === 404) clear();
  }

  // output false: the work area shows the recording view; the caller fills the body, and Copy and Download hide.
  function show(record, whenText, { output: wantOutput = true } = {}) {
    current = record.id;
    output = wantOutput;
    for (const b of [els.copy, els.download, els.next]) if (b) b.hidden = !output;
    els.root.dataset.open = 'true';
    els.title.textContent = record.title;
    els.date.textContent = whenText;
    els.open.href = `/recording.html?id=${enc(record.id)}`;
    els.download.href = `/api/recordings/${enc(record.id)}/artifacts/output.md`;
    els.body.textContent = '';
    onChange(current);
    if (!output) { seq++; return Promise.resolve(); }
    return load(record.id);
  }

  function refresh() { return current && output ? load(current) : undefined; }

  function clear() {
    seq++;
    current = null;
    delete els.root.dataset.open;
    els.body.textContent = '';
    onChange(null);
  }

  els.copy.addEventListener('click', async () => {
    if (!current) return;
    const res = await fetchImpl(`/api/recordings/${enc(current)}/artifacts/output.md`).catch(() => null);
    const ok = res?.ok && (await navigator.clipboard?.writeText(await res.text()).then(() => true, () => false));
    els.copy.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { els.copy.textContent = 'Copy'; }, 2000);
  });

  return { show, refresh, clear, get id() { return current; }, get output() { return output; } };
}

/** A plain left click. Ctrl, Cmd, Shift, Alt and middle click keep the browser's own link behavior. */
export const isPlainClick = (e) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
