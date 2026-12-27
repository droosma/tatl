// The OneDrive card of Connections: not connected, connecting with a code, connected, or a connection that broke.
// While a code is open the card asks /connect at the pause that the API gives, not while the page is hidden.
// A connected card shows where the notes go and changes that folder.
import { recentWhen } from './status.js';
import { h, btn } from './settings-dom.js';

const API = '/api/settings/onedrive';
const CONNECT = `${API}/connect`;
const ANSWER_LIMIT = 30_000;
const SEES = 'I save your notes in your OneDrive. I get my own folder, Apps/Tatl. I cannot see your other files.';
const ASKS = 'Then Microsoft asks if Tatl may use its own folder in your OneDrive. I use it only to save the notes that you send there, and I cannot see your other files.';
const CONFIRM = 'Disconnect OneDrive? The notes that I saved stay in your OneDrive.';

const off = (text = 'Not connected', tone = 'muted', shape = 'waiting', state = 'off') => ({ text, tone, shape, state });
const failed = (text) => off(text, 'bad', 'failed', 'failed');
const WAITING = off('Waiting for Microsoft', 'work', 'waiting', 'connecting');
const CONNECTED = off('Connected', 'ok', 'done', 'ok');
const BROKEN = off('Microsoft wants you to sign in again', 'attn', 'key', 'rejected');
const cancelled = (broken) => (broken
  ? { ...BROKEN, text: 'Cancelled. Microsoft still wants you to sign in again.' }
  : off('Cancelled. OneDrive is not connected.'));
const ENDS = {
  refused: failed('Microsoft said no. Press Connect OneDrive to try again.'),
  'too-late': failed('The code was too old. Press Connect OneDrive for a new one.'),
};
const START_TROUBLE = {
  busy: 'Microsoft is busy. Try again in a moment.',
  'out-of-reach': 'I could not reach Microsoft. Try again in a moment.',
  refused: 'Microsoft gave no code. Try again later.',
};
const POLL_TROUBLE = {
  busy: 'Microsoft is busy. I keep trying.',
  'out-of-reach': 'I cannot reach Microsoft now. I keep trying.',
};
const FIELD_HELP = 'A folder inside the folder Tatl, for example Meetings/Inbox. I make it when it is not there. I cannot see or use a folder elsewhere in your OneDrive. Empty is the folder Tatl itself.';
const FOLDER_TROUBLE = {
  'empty-name': 'A folder name between two / is empty.',
  dots: 'A folder cannot be named with dots only.',
  character: 'A folder name cannot have " * : < > ? | in it.',
  'trailing-dot': 'A folder name cannot end with a dot.',
  reserved: 'Microsoft keeps that name for itself. Choose another one.',
  'too-deep': 'That is too deep. Use 4 folders at most.',
  'too-long': 'That is too long. Use 200 characters at most.',
  'not-a-folder': 'A file has that name. Choose another one.',
  full: 'Your OneDrive is full. Make room, then try again.',
  busy: 'Microsoft is busy. Try again in a moment.',
  'out-of-reach': 'I could not reach Microsoft. Try again in a moment.',
  refused: 'Microsoft did not make the folder. Try another name.',
};
const denied = (status) => ({ 401: 'Sign in on the home page first.', 403: 'This user is not allowed.' })[status];

/** The place of the folder Tatl: `place` without `folder` at its end. Only the name when the API gives no such place or the folder was moved out of it. */
function home({ folder, place }) {
  if (!place) return 'Tatl';
  if (!folder) return place;
  const end = `/${folder}`;
  const cut = place.slice(0, -end.length);
  return place.toLowerCase().endsWith(end.toLowerCase()) && /(^|\/)tatl$/i.test(cut) ? cut : 'Tatl';
}

/** The answer of the API as { status, ok, body }, null when none came. */
async function call(method, path, body) {
  const cut = new AbortController();
  const limit = setTimeout(() => cut.abort(), ANSWER_LIMIT);
  try {
    const sent = body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    const response = await fetch(path, { method, signal: cut.signal, ...sent });
    return { status: response.status, ok: response.ok, body: await response.json().catch(() => null) };
  } catch {
    return null;
  } finally {
    clearTimeout(limit);
  }
}

export function oneDriveCard() {
  const current = h('p', { className: 'conn-line', id: 'onedrive-current', hidden: true });
  const shape = h('span', { className: 'glyph', ariaHidden: 'true' });
  const orb = h('span', { className: 'orb', hidden: true }, shape);
  const result = h('span', { role: 'status', id: 'onedrive-state', textContent: 'Loading…' });
  const row = h('p', { className: 'conn-state' }, orb, result);

  const copyButton = btn('Copy', () => copy());
  const code = h('strong', { className: 'od-code', id: 'onedrive-code' });
  const copied = h('span', { role: 'status', id: 'onedrive-copied' });
  const microsoft = h('a', { className: 'btn primary', id: 'onedrive-open', target: '_blank', rel: 'noopener noreferrer', textContent: 'Open Microsoft' });
  const left = h('p', { className: 'od-left', id: 'onedrive-left' });
  const trouble = h('p', { role: 'status', id: 'onedrive-trouble' });
  const signBox = h('div', { className: 'od-sign', hidden: true },
    h('p', { textContent: 'Open Microsoft and type this code. Choose the personal account that has your notes.' }),
    h('p', { id: 'onedrive-asks', textContent: ASKS }),
    h('p', { className: 'od-row' }, code, copyButton, copied),
    h('div', { className: 'od-row' }, microsoft, btn('Cancel', () => cancel(), 'quiet')),
    left, trouble);

  const path = h('strong', { id: 'onedrive-path' });
  const unseen = h('p', { className: 'set-help', id: 'onedrive-unseen', textContent: 'I cannot see now where that is in your OneDrive.' });
  const changeButton = btn('Change', () => edit(), 'quiet');
  const input = h('input', { id: 'onedrive-folder', type: 'text', autocomplete: 'off', spellcheck: false, autocapitalize: 'off' });
  const wrong = h('span', { role: 'alert', className: 'od-wrong tone-bad', id: 'onedrive-folder-wrong' });
  const front = h('span', { className: 'od-front', id: 'onedrive-folder-front' });
  input.setAttribute('aria-describedby', 'onedrive-folder-front onedrive-folder-help onedrive-folder-wrong');
  const saving = h('span', { role: 'status', id: 'onedrive-saving' });
  const form = h('form', { id: 'onedrive-folder-form', hidden: true, noValidate: true },
    h('p', {}, h('label', { htmlFor: input.id, textContent: 'Folder inside the folder of Tatl' }),
      h('span', { className: 'od-field' }, front, input),
      h('span', { className: 'set-help', id: 'onedrive-folder-help', textContent: FIELD_HELP }), wrong),
    h('div', { className: 'od-row' }, h('button', { type: 'submit', className: 'primary', textContent: 'Save' }), btn('Cancel', () => closeEdit(), 'quiet'), saving));
  form.onsubmit = (event) => { event.preventDefault(); save(); };
  const about = h('button', { type: 'button', className: 'info' }, h('span', { ariaHidden: 'true', textContent: 'i' }));
  about.setAttribute('aria-label', 'About the folder of Tatl');
  about.setAttribute('popovertarget', 'tip-onedrive');
  const drive = h('a', { id: 'onedrive-web', href: 'https://onedrive.live.com', target: '_blank', rel: 'noopener noreferrer', textContent: 'onedrive.com' });
  const tip = h('div', { className: 'tip', id: 'tip-onedrive' },
    h('p', { textContent: 'Microsoft gives me one folder of my own, and I cannot see anything outside it. The folder can move, and I stay with it.' }),
    h('p', { textContent: 'To have the notes in your vault:' }),
    h('ol', { className: 'od-steps' },
      h('li', { textContent: 'Leave the folder field empty.' }),
      h('li', {}, 'On ', drive, ', move the folder Tatl to where you want it. Is a folder named Tatl there already? Remove or rename that one first.'),
      h('li', { textContent: 'Open this page again. I show the new place.' })));
  tip.setAttribute('popover', '');
  const shown = h('div', { id: 'onedrive-shown' },
    h('div', { className: 'label-row od-place-row' }, h('p', { className: 'od-place' }, 'Notes go to ', path), about), tip, unseen, changeButton);
  const place = h('div', { className: 'od-folder', hidden: true }, shown, form);

  const connectButton = btn('Connect OneDrive', () => connect(), 'tonal');
  const disconnectButton = btn('Disconnect', () => disconnect(), 'danger');
  const retry = btn('Try again', () => load());
  connectButton.hidden = disconnectButton.hidden = retry.hidden = true;
  const note = h('p', { role: 'status', id: 'onedrive-note' });
  const spoken = h('div', { className: 'vh', id: 'onedrive-spoken' });
  spoken.setAttribute('aria-live', 'polite');
  const perch = h('span', { className: 'conn-perch', ariaHidden: 'true' });
  perch.setAttribute('data-perch', '');
  const sees = h('p', { id: 'onedrive-sees', textContent: SEES });
  const root = h('section', { className: 'card set-card conn', id: 'onedrive', hidden: true },
    h('div', { className: 'set-head' }, h('span', { className: 'set-icon' }, h('span', { className: 'glyph g-cloud', ariaHidden: 'true' })),
      h('div', { className: 'conn-name' }, h('h2', { textContent: 'OneDrive' }), h('p', { className: 'tattle', textContent: 'Where I put your notes.' })), perch),
    current, row, sees, place, signBox,
    h('div', { className: 'actions' }, connectButton, disconnectButton, retry), note, spoken);

  let connection = { connected: false };
  let run = 0; // a new number stops the older sign-in
  let sign = null; // the open code
  let asking = 0; // the run that waits for an answer of /connect
  let starting = false;
  let writing = false; // a folder is on its way to the API
  let poll, clock;

  function stop() {
    run++;
    sign = null;
    clearTimeout(poll);
    clearTimeout(clock);
  }
  const holdsFocus = () => !!root.contains?.(document.activeElement);
  function show(v) {
    root.hidden = false;
    root.setAttribute('data-state', v.state);
    row.className = `conn-state tone-${v.tone}`;
    orb.hidden = false;
    shape.className = `glyph g-${v.shape}`;
    result.textContent = v.text;
    root.dispatchEvent?.(new Event('tatl:seat', { bubbles: true }));
  }

  /** The card without an open code. `end` says how a sign-in or a connection ended; as a function it gets whether the connection is broken. */
  function rest(end) {
    const { connected, account, date } = connection;
    const broken = connected && !!connection.trouble;
    // Change, the info button and its link keep the focus when the card is read again.
    const focused = holdsFocus() && !(shown.contains?.(document.activeElement) && connected && !broken);
    signBox.hidden = true;
    sees.hidden = false;
    place.hidden = !connected || broken;
    closeForm();
    showPlace();
    spoken.textContent = '';
    current.hidden = !connected;
    current.replaceChildren(...(connected ? [account || 'Your Microsoft account', `Connected since ${recentWhen(date, { time: false })}`] : [])
      .map((textContent) => h('span', { textContent })));
    connectButton.hidden = connected && !broken;
    disconnectButton.hidden = !connected;
    retry.hidden = true;
    show((typeof end === 'function' ? end(broken) : end) ?? (broken ? BROKEN : connected ? CONNECTED : off()));
    if (focused) (connectButton.hidden ? disconnectButton : connectButton).focus();
    root.dispatchEvent?.(new Event('tatl:settings', { bubbles: true })); // the list marks what needs you
  }

  function unknown(text) {
    signBox.hidden = place.hidden = current.hidden = connectButton.hidden = disconnectButton.hidden = true;
    retry.hidden = sees.hidden = false;
    show(failed(text));
  }

  async function load(end, again = false) {
    stop();
    const mine = run;
    note.textContent = '';
    const answer = await call('GET', API);
    if (mine !== run) return;
    if (!answer?.ok || !answer.body) return unknown(denied(answer?.status) ?? 'I could not load OneDrive.');
    if (!answer.body.available) { root.hidden = true; return; }
    connection = answer.body;
    if (connection.connected && !connection.trouble) return rest();
    const open = await call('GET', CONNECT);
    if (mine !== run) return;
    if (open?.body?.state === 'waiting') return connecting(open.body);
    if (open?.body?.state === 'done' && !again) return load(end, true);
    rest(end);
  }

  function showPlace() {
    const { folder, place: full } = connection;
    path.textContent = full || (folder ? `${folder} in the folder Tatl` : 'the folder Tatl');
    unseen.hidden = !!full;
    front.textContent = `${home(connection)} /`;
  }
  function refuse(text) {
    wrong.textContent = text;
    if (text) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  function closeForm() {
    refuse('');
    saving.textContent = '';
    input.value = input.defaultValue = connection.folder ?? '';
    form.hidden = true;
    shown.hidden = false;
  }
  function closeEdit() {
    if (writing) return;
    closeForm();
    changeButton.focus();
  }
  function edit() {
    stop(); // a read that is still open must not close the field
    closeForm();
    note.textContent = '';
    shown.hidden = true;
    form.hidden = false;
    root.setAttribute('data-lead', ''); // settings.css: this Save is the filled one
    input.focus();
  }
  input.oninput = () => refuse('');

  async function save() {
    if (writing) return;
    writing = true;
    stop();
    const mine = run;
    refuse('');
    saving.textContent = 'Saving…';
    const answer = await call('PUT', `${API}/folder`, { folder: input.value.replaceAll('\\', '/') });
    writing = false;
    saving.textContent = '';
    if (mine !== run) return;
    if (answer?.ok && typeof answer.body?.folder === 'string') {
      connection = { ...connection, folder: answer.body.folder, place: answer.body.place };
      showPlace();
      closeEdit();
      note.textContent = 'Saved. New notes go there.';
      return;
    }
    const reason = answer?.body?.reason;
    if (answer?.status === 404 || reason === 'signed-out' || reason === 'not-connected') return load();
    refuse(!answer ? 'I could not reach Tatl. Check your connection, then try again.'
      : denied(answer.status) ?? FOLDER_TROUBLE[reason] ?? 'I could not save the folder. Try again.');
    input.focus();
  }

  /** The section opens again: the person may have moved the folder. */
  root.reopen = () => {
    if (!sign && !starting && !writing) load();
  };

  async function connect() {
    if (starting) return;
    starting = true;
    stop();
    const mine = run;
    note.textContent = '';
    result.textContent = 'Asking Microsoft for a code…';
    const answer = await call('POST', CONNECT);
    starting = false;
    if (mine !== run) return;
    if (answer?.ok && answer.body?.state === 'waiting') return connecting(answer.body);
    if (answer?.status === 404) return load();
    rest(failed(!answer ? 'I could not reach Tatl. Check your connection, then try again.'
      : denied(answer.status) ?? START_TROUBLE[answer.body?.reason] ?? 'Connecting did not start. Try again later.'));
  }

  function connecting(view) {
    const focused = holdsFocus();
    sign = view;
    code.textContent = view.code;
    microsoft.href = view.address;
    copied.textContent = '';
    trouble.textContent = POLL_TROUBLE[view.trouble] ?? '';
    signBox.hidden = false;
    sees.hidden = place.hidden = current.hidden = connectButton.hidden = disconnectButton.hidden = retry.hidden = true;
    show(WAITING);
    spoken.textContent = `Your code is ${[...view.code].join(' ')}.`;
    if (focused) copyButton.focus();
    count(run);
    later(run);
  }

  const secondsLeft = () => Math.max(0, Math.ceil((Date.parse(sign.expiresAt) - Date.now()) / 1000));
  function count(mine) {
    if (mine !== run || !root.isConnected) return;
    const s = secondsLeft();
    left.textContent = `Time left: ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    clearTimeout(clock);
    clock = setTimeout(() => count(mine), 1000);
  }
  function later(mine) {
    clearTimeout(poll);
    poll = setTimeout(() => ask(mine), sign.pause * 1000);
  }

  async function ask(mine) {
    if (mine !== run || asking === mine || !root.isConnected || document.hidden) return; // hidden: the return to the page asks
    asking = mine;
    const answer = await call('GET', CONNECT);
    asking = 0;
    if (mine !== run) return;
    if (denied(answer?.status)) { stop(); return rest(failed(denied(answer.status))); }
    if (answer?.status === 404) return load();
    const state = answer?.ok ? answer.body?.state : undefined;
    if (state === 'waiting') {
      if (answer.body.code !== sign.code) return connecting(answer.body); // another page started a new sign-in
      sign = answer.body;
      trouble.textContent = POLL_TROUBLE[sign.trouble] ?? '';
      return later(mine);
    }
    if (state === 'done') return load();
    // The server says how a code ended. Without its answer, the clock of this page does.
    const end = ENDS[state] ?? (secondsLeft() ? null : ENDS['too-late']);
    if (end) { stop(); return rest(end); }
    trouble.textContent = 'I cannot reach Tatl now. I keep trying.';
    later(mine);
  }

  async function cancel() {
    const view = sign;
    if (!view) return;
    stop();
    const mine = run;
    const answer = await call('DELETE', CONNECT);
    if (mine !== run) return;
    if (answer?.ok) return load(cancelled);
    connecting(view);
    trouble.textContent = 'I could not cancel. Try again.';
  }

  async function disconnect() {
    if (!confirm(CONFIRM)) return;
    note.textContent = '';
    const answer = await call('DELETE', API);
    if (!answer?.ok) { note.textContent = denied(answer?.status) ?? 'Disconnect failed. Try again.'; return; }
    await load(off('Disconnected. Your notes stay in your OneDrive.'));
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(code.textContent);
      copied.textContent = 'Copied.';
    } catch {
      copied.textContent = 'I could not copy. Select the code and copy it.';
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && sign) ask(run);
  });
  load();
  return root;
}
