// The recording as a view: mount it in any element for one recording id, unmount it completely.
import { viewModel, htmlOutputView, loadError, loadState, contextTranscript, formatWhen } from '/lib/status.js';
import * as outbox from '/lib/outbox.js';
import { connectLive, pollDelay } from '/lib/live.js';
import { sendMetadata, recordingApi } from '/lib/sync.js';
import { status } from '/lib/recording/status.js';
import { questions } from '/lib/recording/questions.js';
import { speakers } from '/lib/recording/speakers.js';
import { files } from '/lib/recording/files.js';
import { corrections } from '/lib/recording/corrections.js';
import { details, START_FAILED } from '/lib/recording/details.js';
import { read } from '/lib/recording/read.js';
import { playback } from '/lib/recording/playback.js';
import { joined } from '/lib/recording/joined.js';

const SLOW = 800; // the first paint waits at most this long for the parts
const BODY = ['json', 'text', 'arrayBuffer', 'blob'];
const never = () => new Promise(() => {}); // the answer of an unmounted view: nothing follows

/**
 * Mounts the recording in `root`. Options: id (recording id), localId (an upload still on this device), onState(state),
 * onDeleted({ title }), onSaved() (names, answers or a type were saved), onDetailsSaved(text) (the details form was saved or kept for the upload; without it the view stays and shows the text), actionsHost (an element in the host's title row that takes Copy, Edit and Processed; without it they stay in the view; on a phone they are in the bar), head ({ title, meta }: the host's title and the line under it, where the fairy says that a recording got ready), onLater() (the speakers card's Later link; without it the link follows its href), onProcessed(processed) (the Processed, next one button, and Back to open with false; it may resolve to a text to show; without it the button is hidden), onRecord(record) (the first show and a save: the values the list row also shows), onTitle(title, whenText), onReady() (the first answer is shown or failed), and live
 * ({ isOpen(), subscribe(fn) -> unsubscribe }: the host's live connection; without it the view opens its own).
 * Returns { refresh(), dirty(), focusForm(), unmount() }. focusForm() shows what the owner has to fill in and focuses its first question or field; false while there is nothing to show. dirty() is true while the owner holds typed or chosen values that are not saved. One AbortController stops the fetches and the listeners; every timer is cleared.
 */
export function mountRecording(root, { id = null, localId = null, live: hostLive, onState = () => {}, onDeleted = () => {}, onSaved = () => {}, onDetailsSaved = null, onLater = null, onProcessed = null, actionsHost = null, head = null, onRecord = () => {}, onTitle = () => {}, onReady = () => {} } = {}) {
  const ac = new AbortController();
  const { signal } = ac;
  const timers = new Set();
  let recordingId = id, timer, shownState = null, unmounted = false;
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); return t; };
  const cancel = (t) => { clearTimeout(t); timers.delete(t); };
  const wait = (ms) => new Promise((r) => later(r, ms));
  const quiet = (p) => p.catch((e) => (signal.aborted ? never() : Promise.reject(e)));
  const request = async (path, init) => {
    const res = await quiet(fetch(path, { ...init, signal }));
    if (signal.aborted) return never();
    return wrapBody(res);
  };
  const wrapBody = (res) => {
    for (const m of BODY) { const read = res[m].bind(res); res[m] = () => quiet(read()); }
    return res;
  };
  // Requests started early for the first paint. get() hands one over to each part that asks for it (a clone), then a later poll fetches fresh.
  const early = new Map();
  const get = (path, init) => {
    const e = early.get(path);
    if (!e) return request(path, init);
    if (--e.left <= 0) early.delete(path);
    return e.p.then((res) => wrapBody(res.clone()));
  };

  const wrapper = Object.assign(document.createElement('div'), { className: localId ? 'rec-view' : 'rec-view loading' }); // loading: the CSS shows a placeholder, not the empty parts
  const $ = (name) => wrapper.querySelector('#' + name);
  const url = () => '/api/recordings/' + encodeURIComponent(recordingId);
  const patch = (body) => request(url(), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const api = recordingApi((method, path, body) => request(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => { if (!r.ok) throw new Error(String(r.status)); }));
  const ctx = {
    api,
    answers: [], // the answers on their way into the final version, for the picture of the work
    $, url, get, patch, wait, later, signal, localId, head, fetch: request,
    id: () => recordingId,
    toast: (text) => { $('recStatus').textContent = text; },
    saved: () => { if (!unmounted) onSaved(); },
    onLater,
    doubts: (n) => sections.read.doubts(n),
    detailsSaved: onDetailsSaved,
    changePeople: () => { sections.read.showDetails(); sections.details.focusAttendees(); },
    poll: () => poll(),
    apply: (r, o) => apply(r, o),
    deleted: (title) => { sections.read.text.discard(); if (!unmounted) onDeleted({ title }); },
  };
  // The field of the final text, for the parts that start a run.
  ctx.text = { open: () => sections.read.text.open(), dirty: () => sections.read.text.dirty(), discard: () => sections.read.text.discard() };
  ctx.player = playback(ctx);
  // The bar at the bottom of a phone: the actions of the tab that shows. A node goes back to its own place when another takes the bar.
  const bar = Object.assign(document.createElement('div'), { className: 'rec-bar' });
  let held = []; // [{ node, home }]
  ctx.bar = (nodes) => {
    const next = nodes ?? [];
    if (next.length === held.length && next.every((n, i) => n === held[i].node)) return; // a move would drop the focus
    for (const { node, home } of held) home.replaceWith(node);
    held = next.map((node) => { const home = document.createComment('bar'); node.replaceWith(home); bar.append(node); return { node, home }; });
    lift();
  };
  // The keyboard of a phone covers the bottom of the page: Save and Cancel of the open text stand above it.
  const seen = window.visualViewport;
  const lift = () => {
    const covered = seen && bar.querySelector('.edit-buttons:not([hidden])') ? Math.round(innerHeight - seen.height - seen.offsetTop) : 0;
    bar.style.bottom = covered > 0 ? covered + 'px' : '';
  };
  for (const type of ['resize', 'scroll']) seen?.addEventListener(type, lift, { passive: true, signal });
  // The page leaves room for the bar, so the last line and a focused field stay free of it.
  const room = new ResizeObserver(() => {
    const height = bar.offsetHeight;
    wrapper.style.setProperty('--bar-h', height + 'px');
    document.documentElement.style.scrollPaddingBottom = height ? height + 'px' : '';
  });
  room.observe(bar);
  const sections = { status: status(ctx), questions: questions(ctx), speakers: speakers(ctx), joined: joined(), files: files(ctx), corrections: corrections(ctx), details: details(ctx), read: read(ctx, { onProcessed, actionsHost, typing: () => sections.details.busy(), barNodes: { words: () => sections.corrections.barNode, details: () => sections.details.barNode() } }) };
  // The status updates last: the parts before it give up their seat, and its call for the fairy wins.
  const order = ['questions', 'speakers', 'joined', 'files', 'corrections', 'details', 'read', 'status'];
  // The read part holds the transcript, the details and the downloads, so it can show them as tabs and beside the text.
  const { slot } = sections.read;
  slot.words.append(sections.corrections.el);
  slot.details.append(sections.details.el);
  slot.side.append(sections.files.el);
  // The live region of the stage comes first: hidden from sight, at the end it would make the page longer.
  wrapper.append(sections.status.say, sections.status.el, sections.status.under, ...['questions', 'speakers', 'joined', 'read'].map((k) => sections[k].el), sections.status.bar, sections.questions.bar, bar);
  root.replaceChildren(wrapper);

  let liveConn, unsubscribe;
  const onLive = (m) => { if (m.type === 'state' && recordingId && m.id === recordingId) poll(); };
  if (hostLive) { unsubscribe = hostLive.subscribe(onLive); liveConn = hostLive; } else liveConn = connectLive(onLive);

  const schedule = (r) => {
    cancel(timer);
    if (viewModel(r).poll || htmlOutputView(r).action === 'wait') timer = later(poll, pollDelay(liveConn.isOpen()));
  };
  // fill: put the recording's values into the form too (the first show and a save). A poll leaves the form alone.
  function apply(r, { fill = false } = {}) {
    if (lost) { // a later answer after a failed load
      wrapper.classList.remove('failed');
      lost.remove();
      lost = null;
      sections.details.setEnabled(true);
      ctx.toast('');
      fill = true;
    }
    if (fill) onRecord(r);
    if (fill) onTitle(r.title || 'Recording', [formatWhen(r.recordedAt ?? r.uploadedAt), ...(r.attendees?.length ? [r.attendees.join(', ')] : [])].filter(Boolean).join(' · '));
    const parts = order.map((k) => sections[k].update(r, { fill })).filter(Boolean); // a part that loads data returns a promise
    shownState = r.state;
    schedule(r);
    onState(r.state);
    return parts;
  }
  async function poll() {
    const res = await request(url());
    if (res.ok) {
      const r = await res.json();
      // It got ready while it is open: the text is read first, so it is in the first frame when the work folds away.
      let text = null;
      if (r.state === 'Done' && shownState && shownState !== 'Done' && viewModel(r).showOutput) {
        const view = await request(url() + '/output-view', { cache: 'no-store' }).catch(() => null);
        if (view?.ok) text = await view.text().catch(() => null);
      }
      ctx.readyText = text;
      apply(r);
      ctx.readyText = null; // only for the apply above
    }
    else if (res.status === 401 || res.status === 404) failLoad(loadState(res.status));
    else timer = later(poll, pollDelay(liveConn.isOpen()));
  }

  // The one place for the first paint. It starts every request the state needs together and waits for them,
  // at most 800 ms. A slower part fills its reserved space later. Polls skip this and keep their own behavior.
  async function firstPaint(r) {
    const vm = viewModel(r), paths = [];
    if (vm.showCorrectedDownload) paths.push('/corrections');
    if (r.artifacts?.raw) paths.push('/artifacts/' + contextTranscript(r)[0]);
    if (r.state === 'Done' && vm.showOutput) paths.push('/output-view');
    if (vm.showQuestions) paths.push('/questions', ...contextTranscript(r).slice(0, 1).map((n) => '/artifacts/' + n));
    if (r.state === 'AwaitingSpeakers') paths.push('/speakers');
    if (r.state === 'AwaitingType') paths.push('/api/types');
    const fullOf = (p) => (p.startsWith('/api/') ? p : url() + p);
    const asks = new Map(); // the questions and the transcript tab both read the same transcript
    for (const p of paths) asks.set(fullOf(p), (asks.get(fullOf(p)) ?? 0) + 1);
    const started = [...asks].map(([full, left]) => { const p = request(full); early.set(full, { p, left }); return p; });
    // An unused answer must not serve a later poll.
    later(() => paths.forEach((p) => early.delete(fullOf(p))), 10000);
    // Wait for the bodies too: the sections then fill in the same frame that shows them.
    const bodies = started.map((p) => p.then((res) => res.clone().arrayBuffer()));
    await Promise.race([Promise.allSettled(bodies), wait(SLOW)]);
  }

  // The sentence and its button. With no record on screen the status card and the form have nothing to show;
  // a shown record stays, with the form disabled, so typed text can still be read.
  let lost = null;
  const failLoad = (state) => {
    const { text, action, href } = loadError(state);
    const box = Object.assign(document.createElement('div'), { className: 'load-fail' });
    box.setAttribute('role', 'alert');
    const way = Object.assign(document.createElement(href ? 'a' : 'button'), { className: 'btn primary', textContent: action });
    if (href) way.href = href;
    else { way.type = 'button'; way.addEventListener('click', () => retry(way), { signal }); }
    box.append(Object.assign(document.createElement('p'), { textContent: text }), way);
    lost?.remove();
    lost = box;
    wrapper.classList.toggle('failed', !shownState);
    wrapper.prepend(box);
    ctx.toast('');
    sections.details.setEnabled(false);
  };

  // The button goes away or is replaced: the focus moves on with it, unless the person took it elsewhere.
  async function retry(way) {
    way.disabled = true;
    await load();
    if (signal.aborted || ![way, document.body].includes(document.activeElement)) return;
    let next = lost?.querySelector('.btn');
    if (!next) { next = head?.title ?? root; next.tabIndex = -1; } // the view itself has no box to focus
    next.focus();
  }

  async function load() {
    let answered = false;
    try {
      const mine = globalThis.tatlEarly?.id === recordingId ? globalThis.tatlEarly.response : null;
      delete globalThis.tatlEarly;
      const response = (await mine) ?? await request(url());
      if (signal.aborted) return;
      answered = true;
      if (response.ok) {
        const r = await response.json();
        await firstPaint(r);
        const fills = apply(r, { fill: true });
        await Promise.race([Promise.allSettled(fills), wait(50)]); // the page shows with its data; a part still out keeps its space
      } else failLoad(loadState(response.status));
    } catch (error) {
      console.error(error); // a render error after a good answer lands here too
      if (!signal.aborted) failLoad(answered ? 'failed' : loadState());
    } finally {
      if (!signal.aborted) { wrapper.classList.remove('loading'); onReady(); }
    }
  }

  // The recording exists: send the metadata typed during the upload, then show the saved recording.
  async function uploaded(newId) {
    recordingId = newId;
    $('upload').hidden = true;
    const record = await outbox.get(localId);
    if (signal.aborted) return;
    // A joined file: the details go out with the order once every part is uploaded.
    let startFailed = false; // tells a failed confirm from a failed PATCH
    const confirm = (i) => api.confirm(i).catch((e) => { startFailed = true; throw e; });
    const failed = await sendMetadata(localId, newId, outbox, { ...api, confirm }).then(() => false, () => true);
    await load();
    // What did not go out stays in the outbox for the next sync.
    if (failed && startFailed) ctx.toast(START_FAILED);
    else if (failed) sections.details.notSaved();
    else if (record?.metadata && !record.join) ctx.toast('Saved.');
  }

  async function start() {
    if (!localId) return load();
    onReady();
    sections.status.uploading(null);
    const record = await outbox.get(localId);
    if (signal.aborted) return;
    if (record?.recordingId) await uploaded(record.recordingId);
    const { sync } = await import('/lib/sync-boot.js');
    const watch = async () => {
      await sync((syncId, sent, total) => {
        if (signal.aborted || syncId !== localId) return;
        if (!recordingId) sections.status.uploading((sent / total) * 100);
      });
      const done = await outbox.get(localId);
      if (!signal.aborted && done?.recordingId && !recordingId) await uploaded(done.recordingId);
    };
    watch();
    addEventListener('online', watch, { signal });
  }
  start();

  return {
    refresh: () => poll(),
    dirty: () => order.some((k) => sections[k].dirty?.()),
    focusForm() {
      if (!shownState || shownState === 'Done') return false; // a finished recording asks for nothing
      if (shownState === 'AwaitingDetails') sections.read.showDetails();
      const form = $({ AwaitingDetails: 'form', AwaitingSpeakers: 'speakers', AwaitingAnswers: 'questions' }[shownState] ?? 'pipeline');
      // The first question or field. While its part still loads there is none: the card takes the focus.
      const fields = {
        AwaitingDetails: ['input, select, textarea'],
        AwaitingSpeakers: ['.who-card.active .who-name.guess', '.who-card.active .who-name'],
        AwaitingAnswers: ['.q-item.open .q-chip, .q-item.open input'],
      }[shownState] ?? ['button, a[href]'];
      let field = null;
      for (const selector of fields) field ??= [...form.querySelectorAll(selector)].find((e) => !e.disabled && e.checkVisibility()) ?? null;
      if (!field) { form.tabIndex = -1; field = form; }
      field.focus({ preventScroll: true, focusVisible: true });
      field.scrollIntoView({ block: 'nearest' });
      return true;
    },
    unmount() {
      if (unmounted) return;
      unmounted = true;
      ac.abort();
      for (const t of timers) clearTimeout(t);
      timers.clear();
      ctx.bar(null); // the title row of the host gets its actions back before they go
      room.disconnect();
      document.documentElement.style.scrollPaddingBottom = '';
      for (const k of order) sections[k].destroy();
      unsubscribe?.();
      if (!hostLive) liveConn.close();
      early.clear();
      wrapper.remove();
    },
  };
}
