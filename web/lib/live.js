export const pollDelay = (liveOpen) => (liveOpen ? 30000 : 5000);

/** The live socket of /api/live. Reconnects with backoff, and sleeps while the page is hidden. */
export function connectLive(onMessage, { onOpen, WebSocketImpl = WebSocket, doc = document, delays = [1000, 2000, 5000, 15000] } = {}) {
  let ws, timer, attempt = 0, open = false, stopped = false;
  const url = `${doc.location.protocol === 'https:' ? 'wss' : 'ws'}://${doc.location.host}/api/live`;
  const drop = () => {
    clearTimeout(timer);
    const old = ws;
    ws = undefined;
    open = false;
    if (old) { old.onclose = null; old.close(); }
  };
  const connect = () => {
    const mine = (ws = new WebSocketImpl(url));
    mine.onopen = () => { open = true; attempt = 0; onOpen?.(); };
    mine.onmessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      onMessage(message);
    };
    mine.onclose = () => {
      open = false;
      ws = undefined;
      timer = setTimeout(connect, delays[Math.min(attempt++, delays.length - 1)]);
    };
  };
  const onVisibility = () => {
    if (stopped) return;
    drop();
    if (!doc.hidden) { attempt = 0; connect(); }
  };
  doc.addEventListener('visibilitychange', onVisibility);
  if (!doc.hidden) connect();
  return {
    isOpen: () => open,
    close() { stopped = true; doc.removeEventListener('visibilitychange', onVisibility); drop(); },
  };
}
