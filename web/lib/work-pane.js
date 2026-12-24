/** A title with more characters than this takes the smaller size, so that the text stays high on the page. */
export const LONG_TITLE = 48;

/** Wide screens only: CSS hides the pane below this width, and the list works as before. */
export const WIDE = '(min-width: 1024px)';

const enc = encodeURIComponent;

/**
 * The work area frame: the head (title, date, link to the own page) of the recording view that the caller mounts in `els.body`.
 * `els` holds root, title, date, open, body.
 */
export function createWorkPane(els, { onChange = () => {} } = {}) {
  let current = null;

  function show(record, whenText) {
    current = record.id;
    els.root.dataset.open = 'true';
    els.title.textContent = record.title;
    els.date.textContent = whenText;
    els.open.href = `/recording.html?id=${enc(record.id)}`;
    els.body.textContent = '';
    onChange(current);
  }

  function clear() {
    current = null;
    delete els.root.dataset.open;
    els.body.textContent = '';
    onChange(null);
  }

  return { show, clear, get id() { return current; } };
}

/** A plain left click. Ctrl, Cmd, Shift, Alt and middle click keep the browser's own link behavior. */
export const isPlainClick = (e) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;
