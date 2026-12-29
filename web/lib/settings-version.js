// The Version section of an admin: the release that runs, a newer one, and the update to it.
// updateText is pure. versionCard draws it and asks the server again while an update runs and the section is on screen.
// Tatl restarts during an update: a call without an answer is then no failure. Text of the server goes in with textContent only.
import { h, btn, json } from './settings-dom.js';

const API = '/api/update';
const EVERY = 3000;
const ANSWER_LIMIT = 10_000;
const GIVE_UP = 10 * 60_000;

const CANNOT = 'This Tatl cannot update itself from here.';
const NEWEST = 'This is the newest release.';
const COULD_NOT_ASK = 'I could not ask GitHub for a newer release. Try again later.';
const GONE = 'Tatl does not come back. Look at it on the server.';
const UNREAD = 'I could not read the version of Tatl.';
const NO_RIGHT = 'Only an admin can see the version and update Tatl.';
const NOT_STARTED = 'The update did not start.';
const QUESTION = 'I first finish the work that still runs and make a backup. Then everybody has to wait about a minute.';
const READ_AGAIN = ['update-running', 'already-current'];

const release = (version) => (version ? `Tatl ${version}` : 'the new release');
const STEPS = {
  checking: (to) => `I get ${release(to)} and check it.`,
  waiting: () => 'I finish the work that still runs. This can take 8 minutes.',
  saving: () => 'I make a backup.',
  installing: () => 'I install it. Tatl is away for a moment.',
};
const EMPTY = { title: '', line: '', detail: '', notes: null, canUpdate: false, busy: false };

export function updateText(view) {
  const { current, latest, available, notesUrl, supported, state, step, to, message } = view;
  const text = { ...EMPTY, title: current ? `Tatl ${current}` : '' };
  const newer = !!(available && latest);
  if (!supported) return { ...text, line: CANNOT };
  if (state === 'running') return { ...text, line: STEPS[step]?.(to ?? latest) ?? 'I start the update.', busy: true };
  if (state === 'failed') {
    return { ...EMPTY, line: `The update did not work. Tatl ${current} still runs.`, detail: message ?? '', canUpdate: newer };
  }
  if (newer) return { ...text, line: `Tatl ${latest} is ready.`, notes: notesUrl ?? null, canUpdate: true };
  if (state === 'done') return { ...EMPTY, line: `Tatl ${current} runs now.` };
  return { ...text, line: latest ? NEWEST : COULD_NOT_ASK };
}

const isView = (body) => typeof body?.supported === 'boolean' && typeof body.state === 'string';

/** The answer of the API as { status, ok, body }, null when none came. */
function call(method) {
  let limit;
  const late = new Promise((done) => { limit = setTimeout(done, ANSWER_LIMIT, null); });
  const answer = json(method, API)
    .then(async (r) => ({ status: r.status, ok: r.ok, body: await r.json().catch(() => null) }))
    .catch(() => null);
  return Promise.race([answer, late]).finally(() => clearTimeout(limit));
}

export function versionCard() {
  const title = h('p', {}, h('strong'));
  const line = h('p');
  const detail = h('p', { className: 'muted', id: 'version-detail' });
  const note = h('p', { id: 'version-note' });
  const said = h('div', { id: 'version-state', role: 'status', tabIndex: -1 }, line, detail, note);
  const notes = h('a', { className: 'btn quiet', target: '_blank', rel: 'noopener', textContent: 'What is new' });
  const update = btn('Update now', () => ask(), 'primary');
  const retry = btn('Try again', () => load());
  const card = h('section', { className: 'card set-card', id: 'version' },
    h('h2', { textContent: 'Version' }), title, said, h('p', {}, notes), h('div', { className: 'actions' }, update, retry));

  let view = null; // the last answer that could be read
  let run = 0; // only the newest read is drawn
  let timer;
  let awaySince = null; // when the first call without an answer was sent
  let posting = false;
  let refusal = '';

  const onScreen = () => card.getClientRects().length > 0 && document.visibilityState === 'visible';
  const updating = () => view?.state === 'running';
  const put = (el, text) => { if (el.textContent !== text) el.textContent = text; el.hidden = !text; };

  function draw(text, again = false) {
    const focused = document.activeElement;
    put(title.firstChild, text.title);
    title.hidden = !text.title;
    put(line, text.line);
    put(detail, text.detail);
    put(note, text.busy ? '' : refusal);
    notes.parentElement.hidden = !text.notes;
    if (text.notes) notes.href = text.notes;
    update.hidden = !text.canUpdate;
    update.setAttribute('aria-disabled', String(posting));
    retry.hidden = !again;
    if (card.contains(focused) && focused.closest('[hidden]')) said.focus();
  }

  function later() {
    clearTimeout(timer);
    timer = setTimeout(() => { if (onScreen()) read(); }, EVERY);
  }

  function show(next) {
    const before = view;
    view = next;
    awaySince = null;
    const text = updateText(view);
    draw(text);
    if (text.busy) later();
    if (!before) return;
    // The new pages wait in the service worker: ask for them now, and the bar "A new version is ready" comes.
    if (before.state === 'running' && view.state === 'done') navigator.serviceWorker?.getRegistration().then((r) => r?.update()).catch(() => {});
    if (['state', 'current', 'available'].some((key) => before[key] !== view[key])) card.dispatchEvent(new Event('tatl:settings', { bubbles: true }));
  }

  function noAnswer(sent) {
    if (!updating()) return draw({ ...EMPTY, line: UNREAD }, true);
    awaySince ??= sent;
    if (Date.now() - awaySince >= GIVE_UP) return draw({ ...EMPTY, line: GONE }, true);
    draw(updateText({ ...view, step: 'installing' }));
    later();
  }

  function noRight() {
    view = null;
    draw({ ...EMPTY, line: NO_RIGHT });
  }

  async function read() {
    clearTimeout(timer);
    const mine = ++run;
    const sent = Date.now();
    const answer = await call('GET');
    if (mine !== run) return;
    if (answer?.status === 401) location.reload();
    else if (answer?.status === 403) noRight();
    else if (answer?.ok && isView(answer.body)) show(answer.body);
    else noAnswer(sent);
  }

  function load() {
    awaySince = null;
    refusal = '';
    return read();
  }

  async function start() {
    if (posting) return;
    posting = true;
    refusal = '';
    clearTimeout(timer);
    run++;
    draw(updateText(view));
    const answer = await call('POST');
    posting = false;
    if (answer?.status === 401) return location.reload();
    if (answer?.status === 403) return noRight();
    if (answer?.ok && isView(answer.body)) return show(answer.body);
    if (!answer?.ok && !READ_AGAIN.includes(answer?.body?.reason)) refusal = NOT_STARTED;
    await read();
  }

  function ask() {
    if (posting) return;
    const question = `Update to Tatl ${view.latest}?`;
    const no = h('button', { type: 'button', textContent: 'Not now', autofocus: true });
    const yes = h('button', { type: 'button', textContent: 'Update', className: 'primary' });
    const box = h('dialog', { className: 'dialog' }, h('h2', { textContent: question }), h('p', { textContent: QUESTION }), h('div', { className: 'actions' }, no, yes));
    box.setAttribute('aria-label', question);
    no.onclick = () => box.close();
    yes.onclick = () => box.close('update');
    box.addEventListener('close', () => {
      box.remove();
      if (box.returnValue === 'update') start();
    }, { once: true });
    document.body.append(box);
    box.showModal();
  }

  draw({ ...EMPTY, line: 'Loading…' });
  document.addEventListener('visibilitychange', () => { if (updating() && onScreen()) read(); });
  card.reopen = load;
  load();
  return card;
}
