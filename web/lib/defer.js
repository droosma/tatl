// Waits before it sends, so Undo never has to stop a request. One change waits at a time:
// a new one sends the one before it. send({ keepalive }) runs once, or never when undone.
let current = null;

export function defer({ apply, send, revert, ms = 8000, onEnd = () => {} }) {
  current?.flush();
  apply();
  let open = true;
  let timer = 0;
  let left = ms;
  let since = 0;
  const run = () => { since = Date.now(); timer = setTimeout(() => handle.flush(), left); };
  const close = () => {
    open = false;
    clearTimeout(timer);
    if (current === handle) current = null;
    onEnd();
  };
  const handle = {
    get waiting() { return open; },
    flush(options) { if (!open) return; close(); return send(options); },
    undo() { if (!open) return; close(); revert(); },
    pause() { if (!open || !timer) return; clearTimeout(timer); timer = 0; left -= Date.now() - since; },
    resume() { if (open && !timer) run(); },
  };
  current = handle;
  run();
  return handle;
}

/** Sends what waits now: a new action, or the page that closes (keepalive). */
export const flushPending = (options) => current?.flush(options);
