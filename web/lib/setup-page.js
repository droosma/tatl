import { backdrop, groundLoaded } from './backdrop.js';
import { light } from './light-boot.js';

// The setup of a new Tatl (setup.html). The server says which step is next (GET /setup/state); the page draws that step.
export const STEPS = ['address', 'github', 'probe', 'signin'];
const NAMES = { address: 'Address', github: 'GitHub', probe: 'Does it arrive?', signin: 'Sign in' };

/** The view for a state of the server. No state: the setup is locked. */
export function stepOf(state) {
  if (!state) return 'key';
  return STEPS.includes(state.next) ? state.next : 'trouble';
}

const decoded = (text) => { try { return decodeURIComponent(text); } catch { return text; } };

/** The setup key in '#key=KEY' (as the install prints it), '#KEY', a whole link or the key itself, else ''. */
export function keyOf(text) {
  const raw = (text ?? '').trim();
  const [part] = raw.slice(raw.indexOf('#') + 1).split('&');
  return decoded(part).trim().replace(/^key=/i, '').trim();
}

export const PROBE_MS = 15000;

/**
 * Calls Tatl at its public name, as a phone will. The answer is closed to this page: the result comes from /setup/state.
 * False when nothing answered (no such name, no connection, a bad certificate, too slow).
 */
export async function probe(host, code, fetchFn = fetch, ms = PROBE_MS) {
  try {
    await fetchFn(`https://${host}/setup/probe/${encodeURIComponent(code)}`,
      { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(ms) });
    return true;
  } catch {
    return false;
  }
}

export const API_MS = 30000;
const SILENT = 'Tatl does not answer. Check that it runs and that this device is on your home network.';
const OVER = 'This setup page is closed. Either the setup is finished, so open Tatl at your own address, or this device is not on your home network.';

/**
 * One call to the setup API: { status, body }, or { status, error } with a sentence for the person.
 * Status 0: no answer at all.
 */
export async function call(path, { method = 'GET', body } = {}, fetchFn = fetch, ms = API_MS) {
  let response;
  try {
    response = await fetchFn(path, {
      method, cache: 'no-store', signal: AbortSignal.timeout(ms),
      ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    return { status: 0, error: SILENT };
  }
  const { status } = response;
  const answer = await response.json().catch(() => null);
  if (response.ok) return { status, body: answer };
  if (status === 403 || status === 404) return { status, error: OVER };
  return { status, error: answer?.title ?? `Tatl answered with an error (${status}). Try again in a moment.` };
}

const NO_COOKIE = 'The setup is still locked. Allow cookies for this page and try again.';
const ODD = 'Tatl gave an answer that I do not understand. Load the page again; if it stays, update Tatl in the container.';

/** What went wrong with the probe, and how to fix it. `here` is the address of Tatl on the home network. */
export function problemOf(probed, { here, publicAddress }) {
  switch (probed?.result) {
    case 'other-address':
      return {
        what: probed.reason,
        fix: probed.from
          ? `If ${probed.from} is your proxy, save it as the proxy address. After that, enter the client secret once more.`
          : 'Check the IPv4 address of the proxy at step 1.',
        from: probed.from ?? null,
      };
    case 'no-https':
      return { what: probed.reason, fix: 'In nginx, listen on port 443 with a certificate, and add this line: proxy_set_header X-Forwarded-Proto $scheme;' };
    case 'other-name':
      return { what: probed.reason, fix: 'In nginx, add this line: proxy_set_header Host $host;' };
    default:
      return {
        what: 'Nothing arrived.',
        fix: `Check three things: the name of ${publicAddress} points to your proxy, the proxy passes it on to ${here}, and the certificate is valid. `
          + `Open ${publicAddress} in a browser: a warning there means the certificate.`,
      };
  }
}

export function nginxExample(publicAddress, here) {
  const name = new URL(publicAddress).hostname;
  return `server {
    listen 443 ssl;
    server_name ${name};
    ssl_certificate     /etc/letsencrypt/live/${name}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${name}/privkey.pem;

    client_max_body_size 8m;
    proxy_request_buffering off;

    location / {
        proxy_pass http://${here};
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
        # Live updates use a WebSocket.
        proxy_http_version 1.1;
        proxy_set_header Upgrade           $http_upgrade;
        proxy_set_header Connection        $http_connection;
    }
}`;
}

/** The done steps above `view`, each with its value. */
export function doneSteps(state, view) {
  const at = STEPS.indexOf(view);
  const next = STEPS.indexOf(state?.next);
  return STEPS.slice(0, Math.max(0, Math.min(at, next))).map((step) => ({
    step,
    name: NAMES[step],
    value: step === 'address' ? `${state.publicAddress}, proxy ${state.proxyAddress}`
      : step === 'github' ? `Client ID ${state.clientId}`
        : 'Yes, it arrives',
  }));
}

export const RESTART_MS = 60000;
const POLL_MS = 1000;
const LATE = 'Tatl did not come back within a minute. Look in the container: run "rc-service tatl-web status", '
  + 'and read /var/log/tatl/web.log. Then press the button again.';
const LATE_BY_HAND = 'Tatl did not come back within a minute. When it runs again, press the button again.';

/** Draws the page in `doc` and follows the person through the steps. */
export async function startSetup({ doc = document, win = window, fetchFn = (...args) => fetch(...args) } = {}) {
  const $ = (selector) => doc.querySelector(selector);
  const api = (path, options) => call(path, options, fetchFn);
  const section = (view) => $(`[data-view="${view}"]`);
  let state = null, view = 'wait';
  let turn = 0; // a new view ends what the last one was waiting for
  let fairy = null;

  const sit = (mood) => {
    fairy = { view, mood };
    light.then(({ seat }) => seat(section(fairy.view).querySelector('[data-perch]'), fairy.mood)).catch(() => {});
  };
  const say = (element, text) => { element.textContent = text; groundLoaded(); };
  const errorOf = (name) => section(name).querySelector('.error');

  function show(next, { focus = true, error = '' } = {}) {
    turn++;
    view = next;
    for (const s of doc.querySelectorAll('[data-view]')) s.hidden = s.dataset.view !== view;
    const s = section(view);
    for (const e of s.querySelectorAll('.error')) e.textContent = error;
    drawBack();
    drawDone();
    fill();
    sit(view === 'trouble' ? 'trouble' : 'ask');
    if (focus) s.querySelector('h1')?.focus();
    groundLoaded();
  }

  function drawBack() {
    const back = section(view).querySelector('.back');
    const current = STEPS.indexOf(state?.next);
    if (!back) return;
    back.hidden = !(current > STEPS.indexOf(view)) || (view === 'probe' && state.probe?.result === 'arrived');
    back.textContent = back.hidden ? '' : `Keep it and go back to step ${current + 1}`;
  }

  function drawDone() {
    const list = $('#done');
    const done = doneSteps(state, view);
    list.replaceChildren(...done.map(({ step, name, value }) => {
      const item = doc.createElement('li'), text = doc.createElement('div'), title = doc.createElement('strong'), detail = doc.createElement('span'), change = doc.createElement('button');
      title.textContent = name;
      detail.textContent = value;
      text.append(title, detail);
      change.type = 'button';
      change.className = 'quiet';
      const verb = step === 'probe' ? 'Check again' : 'Change';
      change.textContent = verb;
      change.setAttribute('aria-label', `${verb}: ${name}`);
      change.addEventListener('click', () => go(step));
      item.append(text, change);
      return item;
    }));
    list.hidden = !done.length;
  }

  function fill() {
    if (view === 'address') {
      $('#publicAddress').value = state?.publicAddress ?? '';
      $('#proxyAddress').value = state?.proxyAddress ?? '';
    }
    if (view === 'github') {
      $('#homeAddress').value = state.homeAddress;
      $('#callbackAddress').value = state.callbackAddress;
      $('#clientId').value = state.clientId ?? '';
      $('#clientSecret').value = '';
      $('.secret-saved').hidden = state.clientSecret !== 'set';
      for (const e of section(view).querySelectorAll('.copy-said')) e.textContent = '';
    }
    const warning = section(view).querySelector('.warning');
    if (warning) {
      warning.textContent = state?.warning ?? '';
      warning.hidden = !state?.warning;
    }
  }

  function go(next, options) {
    show(next, options);
    if (next === 'probe') arrive();
    if (next === 'signin') {
      say($('#signinSaid'), '');
      $('#signinGo').disabled = false;
      errorOf('signin').textContent = state.signIn ?? '';
      if (state.signIn) sit('trouble');
    }
  }

  const trouble = (error) => show('trouble', { error });

  /** Draws the step that the server says is next. */
  function follow(next) {
    state = next;
    const step = stepOf(state);
    if (step === 'trouble') trouble(ODD);
    else go(step);
  }

  const locked = (error = '') => { state = null; show('key', { error }); };

  /** A call that did not work: the step keeps what the person typed and says why. */
  function refused(answer, name = view) {
    if (answer.status === 401) return locked(answer.error);
    if (answer.status === 403 || answer.status === 404) return trouble(answer.error);
    say(errorOf(name), answer.error);
    sit('trouble');
  }

  async function load(unlockError = '') {
    const answer = await api('/setup/state');
    if (answer.status === 401) return locked(unlockError);
    if (answer.error) return trouble(answer.error);
    follow(answer.body ?? {});
  }

  async function unlock(key) {
    const answer = await api('/setup/unlock', { method: 'POST', body: { key } });
    // A key that does not work does not matter while the page is still unlocked.
    await load(answer.error ?? NO_COOKIE);
  }

  /** Disables the button of a form while its call runs, so that it goes once. */
  function onSubmit(id, run) {
    const form = $(id);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const button = form.querySelector('[type="submit"]');
      if (button.disabled) return;
      button.disabled = true;
      form.querySelector('.error').textContent = '';
      try { await run(); } finally { button.disabled = false; }
    });
  }

  /** Saves a step. The answer is the new state. */
  async function save(path, body) {
    const mine = turn, name = view, address = state?.publicAddress;
    const answer = await api(path, { method: 'PUT', body });
    if (mine !== turn) return;
    if (answer.error) return refused(answer, name);
    // The policy of this page names the public address that was saved when it was loaded.
    if (answer.body?.publicAddress && answer.body.publicAddress !== address) return win.location.reload();
    follow(answer.body ?? {});
  }

  onSubmit('#keyForm', async () => {
    const key = keyOf($('#key').value);
    if (!key) return say(errorOf('key'), 'Enter the setup key.');
    const answer = await api('/setup/unlock', { method: 'POST', body: { key } });
    if (answer.error) return refused(answer, 'key');
    $('#key').value = '';
    await load(NO_COOKIE);
  });
  onSubmit('#addressForm', () => save('/setup/address', { publicAddress: $('#publicAddress').value, proxyAddress: $('#proxyAddress').value }));
  onSubmit('#githubForm', () => save('/setup/github', { clientId: $('#clientId').value, clientSecret: $('#clientSecret').value }));

  async function arrive() {
    const mine = turn;
    const button = $('#probeGo');
    state = { ...state, probe: null };
    drawBack();
    button.hidden = true;
    $('#problem').hidden = true;
    say($('#probeSaid'), 'I call your public address…');
    sit('listen');
    const started = await api('/setup/probe', { method: 'POST' });
    if (mine !== turn) return;
    if (started.status === 409) return load();
    if (started.error) return failed(started);
    let host;
    try { host = new URL(started.body.address).host; } catch { return failed({ error: ODD }); }
    await probe(host, started.body.code, fetchFn);
    if (mine !== turn) return;
    const answer = await api('/setup/state');
    if (mine !== turn) return;
    if (answer.error) return failed(answer);
    state = answer.body ?? {};
    if (STEPS.indexOf(state.next) < STEPS.indexOf('probe')) return follow(state);
    drawDone();
    drawBack();
    button.hidden = false;
    if (state.probe?.result === 'arrived') {
      say($('#probeSaid'), 'Yes, it arrives.');
      button.textContent = 'Go on to sign in';
      sit('done');
      return;
    }
    const here = win.location.host;
    const { what, fix, from = null } = problemOf(state.probe, { here, publicAddress: state.publicAddress });
    say($('#probeSaid'), '');
    $('#problem .what').textContent = what;
    $('#problem .fix').textContent = fix;
    $('#useFrom').hidden = !from;
    $('#useFrom').textContent = from ? `Use ${from} as the proxy address` : '';
    $('#useFrom').dataset.from = from ?? '';
    $('#example').value = nginxExample(state.publicAddress, here);
    $('#problem').hidden = false;
    button.textContent = 'Try again';
    sit('trouble');
  }

  /** The probe could not run at all. */
  function failed(answer) {
    if (answer.status === 401 || answer.status === 403 || answer.status === 404) return refused(answer);
    say($('#probeSaid'), '');
    $('#problem .what').textContent = answer.error;
    $('#problem .fix').textContent = '';
    $('#useFrom').hidden = true;
    $('#example').value = state.publicAddress ? nginxExample(state.publicAddress, win.location.host) : '';
    $('#problem').hidden = false;
    $('#probeGo').textContent = 'Try again';
    $('#probeGo').hidden = false;
    sit('trouble');
  }

  $('#probeGo').addEventListener('click', () => (state.probe?.result === 'arrived' && state.next === 'signin' ? go('signin') : go('probe')));
  $('#useFrom').addEventListener('click', () => {
    const { from } = $('#useFrom').dataset;
    go('address');
    $('#proxyAddress').value = from;
  });

  /** Starts Tatl again when it has to, waits for it, and leaves for the sign-in at the public address. */
  async function signIn() {
    const mine = turn;
    const button = $('#signinGo'), said = $('#signinSaid');
    button.disabled = true;
    errorOf('signin').textContent = '';
    const stop = (answer) => {
      button.disabled = false;
      say(said, '');
      refused(answer, 'signin');
    };
    let now = await api('/setup/state');
    if (mine !== turn) return;
    if (now.error) return stop(now);
    if (now.body?.next !== 'signin') return follow(now.body ?? {});
    if (!now.body.active) {
      const finish = await api('/setup/finish', { method: 'POST' });
      if (mine !== turn) return;
      // No answer can mean that Tatl already stops: then the wait tells.
      if (finish.error && finish.status !== 0) return finish.status === 409 ? load() : stop(finish);
      const byHand = finish.body?.restart === 'manual';
      say(said, byHand
        ? 'Stop Tatl and start it again. I wait here.'
        : 'I start again, so that the new settings count. This takes a moment.');
      sit('think');
      const end = Date.now() + RESTART_MS;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (mine !== turn) return;
        now = await call('/setup/state', {}, fetchFn, Math.max(1, Math.min(5000, end - Date.now())));
        if (mine !== turn) return;
        if (now.status === 401) return stop(now);
        if (now.body?.active) break;
        if (Date.now() >= end) return stop({ error: byHand ? LATE_BY_HAND : LATE });
      }
    }
    const ticket = await api('/setup/ticket', { method: 'POST' });
    if (mine !== turn) return;
    if (ticket.error) return stop(ticket);
    if (!ticket.body?.address || !ticket.body.ticket) return stop({ error: ODD });
    say(said, 'Off to GitHub…');
    post(ticket.body.address, { ticket: ticket.body.ticket });
  }

  /** Leaves with a form POST, so that the values are in no address. */
  function post(address, values) {
    const form = Object.assign(doc.createElement('form'), { method: 'post', action: address, hidden: true });
    for (const [name, value] of Object.entries(values)) form.append(Object.assign(doc.createElement('input'), { type: 'hidden', name, value }));
    doc.body.append(form);
    form.submit();
    form.remove();
  }
  // Another tab can change the address: the policy then blocks the form, and only a new load has the new one.
  doc.addEventListener('securitypolicyviolation', (event) => { if (event.effectiveDirective === 'form-action') win.location.reload(); });
  $('#signinGo').addEventListener('click', signIn);

  for (const back of doc.querySelectorAll('.back')) back.addEventListener('click', () => go(state.next));
  $('#retry').addEventListener('click', () => load());

  // http on a home address has no clipboard API: the old command then copies the selected text.
  for (const button of doc.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const field = doc.getElementById(button.dataset.copy);
      const said = button.closest('section, details').querySelector('.copy-said');
      let copied = false;
      try {
        await win.navigator.clipboard.writeText(field.value);
        copied = true;
      } catch {
        field.focus();
        field.select();
        try { copied = doc.execCommand('copy'); } catch { /* the text stays selected */ }
        if (copied) button.focus();
      }
      say(said, copied ? 'Copied.' : 'I cannot copy here. The text is selected: copy it yourself.');
    });
  }

  /** Takes the key out of the address bar and uses it. Null without one. */
  function takeKey() {
    if (!win.location.hash) return null;
    const key = keyOf(win.location.hash);
    win.history.replaceState(null, '', win.location.pathname + win.location.search);
    return key ? unlock(key) : null;
  }
  // A new link in the same tab changes only the part after #: the page does not load again.
  win.addEventListener('hashchange', takeKey);
  // Back from GitHub can bring the page from the memory of the browser, with the button still off.
  win.addEventListener('pageshow', (event) => { if (event.persisted) load(); });
  await (takeKey() ?? load());
}

if (globalThis.document) {
  backdrop();
  startSetup();
}
