/** Wide screens only: CSS hides the pane below this width, and the list works as before. */
export const WIDE = '(min-width: 1024px)';

const enc = encodeURIComponent;

/**
 * The reading pane. `els` holds root, title, date, open, download, copy, body.
 * The server sends the HTML fragment; this is the only place where it goes into innerHTML.
 * A slow answer for an earlier choice never replaces the text of a later one.
 */
export function createReadingPane(els, { fetchImpl = (...a) => fetch(...a), onChange = () => {} } = {}) {
  let current = null;
  let seq = 0;

  async function load(id) {
    const mine = ++seq;
    const res = await fetchImpl(`/api/recordings/${enc(id)}/output-view`, { cache: 'no-store' }).catch(() => null);
    const html = res?.ok ? await res.text().catch(() => null) : null;
    if (mine !== seq) return; // a later choice or a clear took over
    if (html !== null) els.body.innerHTML = html;
    else els.body.textContent = res?.status === 404 ? 'This recording has no output.' : 'I could not read this output. Try again.';
    if (res?.status === 404) clear();
  }

  function show(record, whenText) {
    current = record.id;
    els.root.dataset.open = 'true';
    els.title.textContent = record.title;
    els.date.textContent = whenText;
    els.open.href = `/recording.html?id=${enc(record.id)}`;
    els.download.href = `/api/recordings/${enc(record.id)}/artifacts/output.md`;
    els.body.textContent = '';
    onChange(current);
    return load(record.id);
  }

  function refresh() { return current ? load(current) : undefined; }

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

  return { show, refresh, clear, get id() { return current; } };
}

/** A plain left click. Ctrl, Cmd, Shift, Alt and middle click keep the browser's own link behavior. */
export const isPlainClick = (e) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
