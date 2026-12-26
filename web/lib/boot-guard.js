(() => {
  const KEY = 'tatl.reloaded';
  const AGAIN_AFTER_MS = 60_000;
  const NOT_SHOWN = 'body[hidden], body.booting, [data-view="wait"]:not([hidden]), #settings[hidden], #sheet:empty';
  let lost = false;

  const reloadOnce = () => {
    try {
      if (Date.now() - Number(sessionStorage.getItem(KEY)) < AGAIN_AFTER_MS) return false;
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch { return false; }
    setTimeout(() => location.reload(), 1000);
    return true;
  };

  const tell = () => {
    const text = document.createElement('p');
    text.setAttribute('role', 'alert');
    text.textContent = 'The page did not load.';
    const again = document.createElement('button');
    again.type = 'button';
    again.textContent = 'Reload';
    again.onclick = () => location.reload();
    document.body.replaceChildren(text, again);
    document.body.removeAttribute('data-view');
    document.body.className = '';
    document.body.hidden = false;
  };

  const recover = () => {
    if (lost) return;
    lost = true;
    if (reloadOnce()) return;
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', tell, { once: true });
    else tell();
  };

  const part = (reason) => {
    if (document.querySelector(NOT_SHOWN) && /dynamically imported module|module script failed/i.test(reason?.message ?? '')) recover();
  };

  addEventListener('error', (e) => { if (e.target instanceof HTMLScriptElement) recover(); else part(e.error); }, true);
  addEventListener('unhandledrejection', (e) => part(e.reason));
})();
