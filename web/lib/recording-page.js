import { viewModel, stateView, fileLinks, contextTranscript, loadError, correctionRows, doubtRows, correctionSummary, joinLine, splitLine, formatWhen, pose, reaction, needsYou, htmlOutputView } from '/lib/status.js';
import { toPayload, toForm, fieldErrors, localeChoices, typeChoices, fillTypes } from '/lib/recording-form.js';
import { answersPayload, contextLabel, splitSpeaker, kindLabel, snippets, widen, slideState } from '/lib/questions.js';
import { clipPlayer } from '/lib/clip-player.js';
import { excerptState, namesPayload, suggestChoices, NOT_ATTENDEE } from '/lib/speakers.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import * as outbox from '/lib/outbox.js';
import { connectLive, pollDelay } from '/lib/live.js';
import { sync } from '/lib/sync-boot.js';
import { sendJoin, recordingApi } from '/lib/sync.js';
import { mountFairy, celebrate, burst } from '/lib/fairy.js';
import { startFlight } from '/lib/flight.js';
const $ = (id) => document.getElementById(id);
const fairy = mountFairy($('fairyHost'));
const fields = ['recordedAt', 'title', 'type', 'attendees', 'tags', 'locales'];
const chips = formEditors({ attendees: $('attendees-slot'), tags: $('tags-slot') }, loadSuggestions);
chips.set({});
const params = new URLSearchParams(location.search);
const localId = params.get('local');
let recordingId = params.get('id');
const setLocales = (stored) => {
  const { options, value } = localeChoices(stored);
  $('locales').replaceChildren(...options.map((o) => new Option(o.text, o.value)));
  $('locales').value = value;
};
setLocales();
let deletedTypeId = null;
// A deleted type is not a valid typeId: leave the type as it is.
const payload = () => {
  const p = toPayload(values());
  if (deletedTypeId && p.typeId === deletedTypeId) { delete p.typeId; delete p.clearTypeId; }
  return p;
};
const values = () => ({ ...Object.fromEntries(['recordedAt', 'title', 'type', 'locales'].map((f) => [f, $(f).value])), ...chips.get() });
// Only fields the user filled in: an empty title or locale would fail validation.
const patchOf = () => Object.fromEntries(Object.entries(payload()).filter(([, v]) => v != null && v !== '' && v.length !== 0));
const url = () => '/api/recordings/' + encodeURIComponent(recordingId);
// Requests started early for the first paint. get() hands one over once; a later poll fetches fresh.
const early = new Map();
const get = (path) => { const p = early.get(path); early.delete(path); return p ?? fetch(path); };
let timer, retryConfirm, flight, currentView = {};
let prevState, hopping = false, tugTimer;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const flash = (node, cls, ms) => { node.classList.add(cls); return wait(ms).then(() => node.classList.remove(cls)); };
// Output ready: she hops down the five steps, each ticks as she lands, then a loop, eight stars and a double glow.
const hop = async () => {
  hopping = true;
  const host = fairy.el.parentElement, lis = [...$('steps').children];
  lis.forEach((li) => { li.className = ''; });
  flight ??= startFlight(fairy.el, $('pipeline'));
  const f = flight;
  for (const li of lis) {
    const h = host.getBoundingClientRect(), b = li.getBoundingClientRect();
    f.dartTo(b.left + b.width / 2 - (h.left + h.width / 2), b.top - h.bottom, true);
    await wait(500);
    li.className = 'on tick';
    host.classList.remove('land');
    void host.offsetWidth; // restart the squash
    host.classList.add('land');
  }
  await wait(300);
  host.classList.remove('land');
  hopping = false;
  f.stop();
  if (flight === f) flight = null;
  burst(host);
  await flash($('state'), 'glow', 1800);
  host.querySelectorAll('.spark').forEach((x) => x.remove());
};
// Needs you: every 6 s she winds up, darts at the main button, tugs it and darts back. Not while the section is in view.
const inView = new Set();
const watchView = new IntersectionObserver((entries) => { for (const e of entries) e.isIntersecting ? inView.add(e.target) : inView.delete(e.target); });
watchView.observe($('questions'));
watchView.observe($('speakers'));
const tug = async () => {
  const btn = ['start', 'nextSlide', 'saveAnswers', 'nextLabel', 'saveNames'].map($).find((b) => b.offsetParent);
  if (!btn || !flight || inView.size || document.hidden || hopping || reduced.matches) return;
  const host = fairy.el.parentElement, h = host.getBoundingClientRect(), b = btn.getBoundingClientRect();
  const dx = b.left + b.width / 2 - (h.left + h.width / 2), dy = b.top - h.bottom;
  const f = flight;
  f.dartTo(-dx * 0.15, -dy * 0.15, true); // wind-up
  await wait(300);
  f.dartTo(dx * 1.1, dy * 1.1, true); // overshoot
  await wait(500);
  btn.classList.add('tugged');
  await flash($('pipeline'), 'tug', 700);
  btn.classList.remove('tugged');
  f.dartTo(0, 0, true);
};
const live = connectLive((m) => { if (m.type === 'state' && recordingId && m.id === recordingId) poll(); });
let fills = []; // the section fills of the last render; load() waits for them before it shows the page
const renderStatus = (r) => {
  fills = [];
  const vm = viewModel(r);
  currentView = r;
  $('state').textContent = r.state === 'Writing' && r.writingLine ? r.writingLine : vm.label;
  const p = pose(vm);
  const react = reaction(prevState, r.state);
  prevState = r.state;
  const droop = r.state === 'Failed' || r.state.startsWith('Blocked');
  const needs = needsYou(r.state);
  $('pipeline').className = `card status tone-${vm.tone} pose-${p}` + (vm.busy ? ' is-busy' : '') + (r.state.startsWith('Blocked') ? ' is-blocked' : '') + (droop ? ' droop' : '') + (needs ? ' needs-you' : '');
  const host = fairy.el.parentElement;
  if (react === 'failed' && !reduced.matches) flash(host, 'shake', 600);
  if (react === 'retry' && !reduced.matches) flash(host, 'perk', 800);
  $('retry').classList.toggle('pulse', droop);
  if (react === 'done' && !reduced.matches) hop();
  if (!needs) { clearInterval(tugTimer); tugTimer = 0; }
  else if (!tugTimer) tugTimer = setInterval(tug, 6000);
  if (react === 'needs') setTimeout(tug, 400);
  $('tattle').textContent = vm.tattle;
  fairy.setPose(p);
  // She flies while a step runs and at the Output ready moment, and rests otherwise.
  const flies = vm.busy || p === 'wave' || needs;
  if (flies && !flight) flight = startFlight(fairy.el, $('pipeline'));
  else if (!flies && !hopping && flight) { flight.stop(); flight = null; }
  $('steps').hidden = vm.step === null;
  $('steps').setAttribute('aria-label', `Step ${vm.step} of 5`);
  if (!hopping) [...$('steps').children].forEach((li, i) => { li.className = i < vm.step ? (i === vm.step - 1 && vm.busy ? 'on now' : 'on') : ''; });
  $('files').hidden = !(vm.showRawDownload || vm.showCorrectedDownload || vm.showOutput || (r.state === 'Done' && r.speakersDone));
  $('filesHeading').textContent = vm.showOutput ? 'The tattle' : 'Files';
  $('retry').hidden = !vm.showRetry;
  $('retry').textContent = vm.retryLabel;
  retryConfirm = vm.retryConfirm;
  $('accept').hidden = !vm.showAccept;
  $('reason').hidden = !vm.reason;
  if (vm.reason) {
    $('reasonText').textContent = vm.reason.text;
    $('reasonAction').hidden = !vm.reason.action;
    if (vm.reason.action) { $('reasonAction').textContent = vm.reason.action.label; $('reasonAction').href = vm.reason.action.href; }
  }
  const links = fileLinks(r);
  for (const id of ['downloadOutput', 'downloadNamed', 'downloadCorrected', 'download']) {
    const l = links.find((x) => x.id === id);
    $(id).hidden = !l;
    if (l) { $(id).href = `${url()}/artifacts/${l.href}`; $(id).querySelector('.n').textContent = l.n; }
  }
  $('reopenSpeakers').hidden = !(r.state === 'Done' && (r.speakersDone || r.speakersCanStart));
  // Never asked before: the first press starts the step. After an earlier run the text stays "Match speakers again".
  $('reopenSpeakers').textContent = r.speakersDone ? 'Match speakers again' : 'Match speakers';
  reopenPath = r.speakersDone ? '/speakers/reopen' : '/speakers/start';
  $('outdated').hidden = !(r.state === 'Done' && r.outputOutdated);
  fills.push(showCorrections(vm.showCorrectedDownload, r));
  $('copyOutput').hidden = !vm.showOutput;
  $('copyStatus').textContent = '';
  const html = htmlOutputView(r);
  $('makeHtml').hidden = !['make', 'remake', 'wait'].includes(html.action) || htmlHidden;
  $('makeHtml').textContent = html.label;
  $('makeHtml').disabled = html.action === 'wait';
  $('htmlReason').hidden = !html.reason;
  $('htmlReason').textContent = html.reason ?? '';
  $('downloadHtml').hidden = html.action !== 'download';
  $('downloadHtml').href = `${url()}/artifacts/output.html`;
  $('typeDeleted').hidden = !(r.state === 'Done' && r.typeDeleted);
  $('startRow').hidden = r.state !== 'AwaitingType';
  $('typeRow').hidden = !$('startRow').hidden; // the status card already asks for the type
  if (!$('startRow').hidden && !$('startType').options.length) {
    get('/api/types').then((res) => (res.ok ? res.json() : [])).catch(() => []).then((types) => {
      $('startType').replaceChildren(...typeChoices(types).options.slice(1).map((o) => new Option(o.text, o.value)));
      $('start').disabled = !$('startType').options.length;
    });
  }
  $('form').hidden = vm.showQuestions || r.state === 'AwaitingSpeakers';
  fills.push(showSpeakers(r.state === 'AwaitingSpeakers'), showQuestions(vm.showQuestions));
  clearTimeout(timer);
  if (vm.poll || html.action === 'wait') timer = setTimeout(poll, pollDelay(live.isOpen()));
};
// Cells use textContent only: the text comes from the model.
const el = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text ?? '', className: cls ?? '' });
const actionBtn = (text, onClick, cls) => Object.assign(el('button', text, cls), { type: 'button', onclick: onClick });
let canEditNow = true, saving = false, saved = null;
const setEditable = () => {
  for (const b of $('correctionTable').querySelectorAll('[data-needs-edit]')) b.disabled = !canEditNow;
};
const needsEdit = (b) => { b.dataset.needsEdit = '1'; return b; };
const rowMsg = (td, text, cls) => {
  td.querySelector('.edit-msg')?.remove();
  if (text) td.append(Object.assign(el('span', text, `edit-msg ${cls}`), cls === 'err' ? { role: 'alert' } : { role: 'status' }));
};
const saveEdit = async (r, method, body, btn, td) => {
  if (saving) return; // a second press must not send a second request
  saving = true; saved = null;
  rowMsg(td, '');
  btn?.setAttribute('aria-busy', 'true');
  if (btn) btn.disabled = true;
  const path = `${url()}/corrections/${r.line}${method === 'DELETE' ? '/edit' : ''}`;
  try {
    const res = await fetch(path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    if (!res.ok) { rowMsg(td, res.status === 409 ? 'Not saved. I am working on this recording. Try again when I am done.' : 'Not saved. Try again.', 'err'); return; }
    if (btn) celebrate('saved', btn);
    saved = { line: r.line, doubt: !!r.doubt };
    $('correctionTable').querySelector('.edit-form')?.remove();
    await poll(); // refreshes the table and the outdated-output notice; no Claude call
  } catch {
    rowMsg(td, 'Not saved. Try again.', 'err');
  } finally {
    saving = false;
    btn?.removeAttribute('aria-busy');
    if (btn) btn.disabled = !canEditNow;
  }
};
const editCell = (td, r) => {
  const { text } = splitLine(r.after);
  const input = Object.assign(document.createElement('input'), { value: text, ariaLabel: `Line ${r.line} after text` });
  const save = () => { const v = input.value.trim(); if (v) saveEdit(r, 'PUT', { after: joinLine(r.after, v) }, saveBtn, td); };
  const cancel = () => renderCells(td, r);
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (canEditNow) save(); } else if (e.key === 'Escape') cancel(); };
  const form = el('div', '', 'edit-form');
  const saveBtn = needsEdit(actionBtn('Save', save, 'primary'));
  form.append(input, saveBtn, actionBtn('Cancel', cancel));
  if (!r.doubt) form.append(needsEdit(actionBtn('Use original', () => saveEdit(r, 'PUT', { revert: true }, null, td)))); // a doubt has no Claude change to go back to
  if (r.edit) form.append(needsEdit(actionBtn('Undo my edit', () => saveEdit(r, 'DELETE', null, null, td))));
  td.replaceChildren(form);
  setEditable();
  input.focus();
};
const renderCells = (td, r) => {
  td.replaceChildren(r.note ?? r.after);
  if (r.mark) td.append(el('span', r.mark, 'mark'));
  if (r.doubt && r.edit) td.append(needsEdit(actionBtn('Undo', () => saveEdit(r, 'DELETE', null, null, td))));
  if (saved && saved.line === r.line && saved.doubt === !!r.doubt) rowMsg(td, 'Saved.', 'ok');
};
const showCorrections = async (available, rec) => {
  $('corrections').hidden = !available;
  if (!available) return;
  // Reserve the space while the first answer is on its way, so a late answer pushes nothing.
  const first = !$('correctionCount').textContent;
  $('corrections').classList.toggle('pending', first);
  let file;
  try {
    const res = await get(url() + '/corrections');
    if (!res.ok) return;
    file = await res.json();
  } finally { $('corrections').classList.remove('pending'); }
  canEditNow = file.canEdit !== false;
  const outdated = rec?.state === 'Done' && rec.outputOutdated === true;
  $('correctionNote').hidden = canEditNow && !outdated;
  $('correctionNoteText').textContent = !canEditNow ? 'I am working on this recording. You can edit when I am done.' : outdated ? 'The transcript is updated. The output still has the old text.' : '';
  $('rewrite').hidden = !(canEditNow && outdated);
  setEditable();
  if ($('correctionTable').querySelector('.edit-form')) return; // a refresh must not wipe an open edit
  const { rows: changes, gapsText } = correctionRows(file);
  const doubts = doubtRows(file.doubts).map((d) => ({
    ...d, doubt: true, edit: d.state === 'fixed' ? 'edited' : null, mark: d.state === 'fixed' ? 'Fixed by you' : 'Not fixed',
    note: d.state === 'fixed' ? undefined : `Heard “${d.heard}”, likely ${d.likely ? `“${d.likely}”` : 'Unclear'}`,
  }));
  const rows = [...changes, ...doubts];
  $('gaps').hidden = !gapsText;
  $('gaps').textContent = gapsText ?? '';
  $('correctionCount').textContent = correctionSummary(changes.length, doubts.length);
  $('noCorrections').hidden = rows.length > 0;
  $('correctionTable').hidden = rows.length === 0;
  $('correctionTable').tBodies[0].replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr');
    tr.append(el('td', r.line ?? ''), el('td', r.before));
    const after = tr.appendChild(document.createElement('td'));
    renderCells(after, r);
    const pencil = needsEdit(actionBtn('', () => editCell(after, r), 'edit-btn'));
    pencil.ariaLabel = `Edit line ${r.line}`;
    pencil.append(el('span', '', 'glyph g-edit'));
    pencil.firstChild.setAttribute('aria-hidden', 'true');
    tr.appendChild(el('td', '', 'edit-cell')).append(...(r.line == null ? [] : [playButton(r.line, 'corrections', $('corrections'), $('clipError'))]), ...(r.canEdit === false ? [] : [pencil]));
    return tr;
  }));
  setEditable();
};
// Question and context text come from the model and the transcript: textContent only.
let questionCount = 0;
let slide = 0;
let transcriptLines; // undefined: not fetched yet; null: the fetch failed
const ctxLine = (n, text, isRef) => {
  const p = document.createElement('p');
  p.className = isRef ? 'ctx-line ref' : 'ctx-line';
  p.appendChild(document.createElement('span')).textContent = contextLabel(n);
  const { speaker, text: rest } = splitSpeaker(text);
  if (speaker) {
    const b = p.appendChild(document.createElement('strong'));
    b.className = 'speaker';
    b.textContent = speaker;
  }
  p.appendChild(document.createTextNode(rest));
  return p;
};
const ctxWindow = (q) => {
  const box = document.createElement('div');
  box.className = 'ctx-box';
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', 'Transcript lines');
  box.tabIndex = 0;
  const total = transcriptLines?.length ?? 0;
  const snips = snippets(q.lines ?? [], total);
  if (!snips.length) { // old-format draft or no transcript: the lines from /questions, fixed
    box.append(...q.context.map((c) => ctxLine(c.line, c.text, (q.lines ?? []).includes(c.line))));
    return box;
  }
  for (const first of snips) {
    const el = box.appendChild(document.createElement('div'));
    el.className = 'snip';
    const lines = el.appendChild(document.createElement('div'));
    const more = el.appendChild(document.createElement('button'));
    more.type = 'button'; more.className = 'quiet';
    more.textContent = 'More around ' + contextLabel(first.refs[0]);
    let s = first;
    const draw = () => lines.replaceChildren(...Array.from({ length: s.to - s.from + 1 }, (_, i) => ctxLine(s.from + i, transcriptLines[s.from + i - 1], s.refs.includes(s.from + i))));
    more.addEventListener('click', () => { s = widen(s, total); draw(); });
    draw();
  }
  return box;
};
const showSlide = (i, focus) => { // focus: 'input' (answer field), 'label' (arrows, swipe) or falsy
  const count = questionCount;
  slide = Math.max(0, Math.min(count - 1, i));
  const st = slideState(slide, count);
  [...$('questionList').children].forEach((el, n) => { el.hidden = n !== slide; });
  $('slideLabel').textContent = st.label;
  $('backSlide').disabled = !st.canBack;
  $('nextSlide').hidden = st.isLast;
  $('saveAnswers').hidden = !st.isLast;
  [...$('dots').children].forEach((d, n) => { d.classList.toggle('now', n === slide); });
  if (focus) {
    $('slideLive').textContent = st.label;
    if (focus === 'input') { const a = $('answer' + slide); a.focus(); a.setSelectionRange(a.value.length, a.value.length); }
    else $('questionList').children[slide].querySelector('label').focus();
  }
};
const markAnswered = () => [...$('dots').children].forEach((d, n) => d.classList.toggle('done', $('answer' + n).value.trim() !== ''));
const showQuestions = async (on) => {
  $('questions').hidden = !on;
  if (!on || questionCount) return;
  $('questions').classList.add('pending'); // reserve the space for a late answer
  try { await fillQuestions(); } finally { $('questions').classList.remove('pending'); }
};
const fillQuestions = async () => {
  const res = await get(url() + '/questions');
  if (!res.ok) { $('answersStatus').textContent = 'The questions did not load. Reload the page.'; return; }
  const { questions, keptAnswers = 0 } = await res.json();
  $('keptAnswers').hidden = !(keptAnswers > 0 && questions.length);
  $('keptAnswers').textContent = `I kept your ${keptAnswers} earlier answer${keptAnswers === 1 ? '' : 's'}.`;
  if (transcriptLines === undefined) {
    transcriptLines = null;
    try {
      for (const name of contextTranscript(currentView)) {
        const t = await get(url() + '/artifacts/' + name);
        if (t.ok) { transcriptLines = (await t.text()).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'); break; }
      }
    } catch { transcriptLines = null; }
  }
  questionCount = questions.length;
  $('questionCount').textContent = questionCount;
  $('questionList').replaceChildren(...questions.map((q, i) => {
    const div = document.createElement('div');
    div.className = 'slide';
    const kind = div.appendChild(document.createElement('span'));
    kind.className = 'chip tone-attn q-kind';
    kind.textContent = kindLabel(q.kind, q.changes);
    const label = div.appendChild(document.createElement('label'));
    label.className = 'q-text';
    label.htmlFor = 'answer' + i;
    label.tabIndex = -1;
    label.textContent = q.text;
    if (q.why) {
      const why = div.appendChild(document.createElement('p'));
      why.className = 'tattle q-why';
      why.textContent = 'Psst. ' + q.why;
    }
    div.appendChild(ctxWindow(q));
    const area = div.appendChild(document.createElement('textarea'));
    area.id = 'answer' + i;
    area.addEventListener('input', markAnswered);
    return div;
  }));
  $('dots').replaceChildren(...questions.map(() => Object.assign(document.createElement('span'), { className: 'dot' })));
  showSlide(0, false);
};
$('backSlide').addEventListener('click', () => showSlide(slide - 1, 'input'));
$('nextSlide').addEventListener('click', () => showSlide(slide + 1, 'input'));
document.addEventListener('keydown', (e) => {
  const on = speakerData && !$('speakers').hidden;
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && ((questionCount && e.target.closest('#questions')) || (on && e.target.closest('#speakers')))) {
    e.preventDefault();
    if (on) { if (labelIndex < speakerData.labels.length - 1) nextLabel(); else $('saveNames').click(); return; }
    if (slide < questionCount - 1) showSlide(slide + 1, 'input'); else $('answersForm').requestSubmit();
    return;
  }
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.closest('textarea, input, select')) return;
  const dir = e.key === 'ArrowRight' ? 1 : -1;
  if (on) showLabel(labelIndex + dir, 'label');
  else if (!$('questions').hidden && questionCount) showSlide(slide + dir, 'label');
});
let swipeFrom;
const swipeable = (list, go) => {
  list.addEventListener('pointerdown', (e) => { swipeFrom = e.target.closest('textarea, button, select') ? null : e; });
  list.addEventListener('pointerup', (e) => {
    if (!swipeFrom) return;
    const dx = e.clientX - swipeFrom.clientX, dy = e.clientY - swipeFrom.clientY;
    swipeFrom = null;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) go(dx < 0 ? 1 : -1);
  });
};
swipeable($('questionList'), (d) => showSlide(slide + d, 'label'));
const sendAnswers = async (answers) => {
  $('saveAnswers').disabled = $('skipAnswers').disabled = true;
  try {
    const res = await fetch(url() + '/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) });
    $('answersStatus').textContent = res.ok ? '' : 'The answers were not saved. Try again.';
    if (res.ok) { celebrate('saved', $('saveAnswers')); questionCount = 0; transcriptLines = undefined; await poll(); }
  } catch {
    $('answersStatus').textContent = 'The answers were not saved. Try again.';
  } finally {
    $('saveAnswers').disabled = $('skipAnswers').disabled = false;
  }
};
$('answersForm').addEventListener('submit', (event) => {
  event.preventDefault();
  sendAnswers(answersPayload([...document.querySelectorAll('#questionList textarea')].map((t) => t.value)).answers);
});
$('skipAnswers').addEventListener('click', () => sendAnswers(Array(questionCount).fill(null)));
// Speaker labels, excerpts and Claude's reasons come from the transcript and the model: textContent only.
let speakerData = null; // { attendees, labels, asking }; null: not loaded
let labelIndex = 0;
const excerptAt = {}; // label -> excerpt index
const choice = {}; // label -> select value
const setByYou = {}; // label -> value you chose, or confirmed with Next
const selects = {}; // label -> select element
const redraw = () => {
  Object.assign(choice, suggestChoices(speakerData.labels, speakerData.attendees, setByYou));
  for (const [k, sel] of Object.entries(selects)) sel.value = choice[k];
};
const sUrl = (p = '') => url() + '/speakers' + p;
const sendJson = (path, body) => fetch(sUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
const speakerEl = (tag, text, cls) => Object.assign(document.createElement(tag), { textContent: text, className: cls ?? '' });
const button = (text, onclick, cls = '') => Object.assign(speakerEl('button', text, cls), { type: 'button', onclick });
const glyph = (name) => Object.assign(speakerEl('span', '', 'glyph g-' + name), { ariaHidden: 'true' });
const iconButton = (name, label, onclick, text = '') => {
  const b = button('', onclick);
  b.append(glyph(name), ...(text ? [text] : []));
  b.setAttribute('aria-label', label);
  return b;
};
const audio = new Audio();
const player = clipPlayer({ fetch: (...a) => fetch(...a), audio, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
let playing = null; // the play button that waits or plays
const rest = (b) => {
  b.removeAttribute('aria-busy');
  b.className = b.dataset.voice ? 'play voice' : 'play';
  b.replaceChildren(glyph('play'), ...(b.dataset.voice ? ['Play voice'] : []));
  b.setAttribute('aria-label', b.dataset.voice ? 'Play voice of ' + b.dataset.voice : 'Play line ' + b.dataset.line);
};
audio.addEventListener('ended', () => playing && rest(playing));
const stopSample = () => { player.stop(); if (playing) { rest(playing); playing = null; } };
const playButton = (line, purpose = 'speakers', scope = $('speakers'), status = $('speakersStatus'), voice = '') => {
  const b = button('', async () => {
    if (playing === b) { player.stop(); rest(b); playing = null; return; }
    if (playing) rest(playing);
    playing = b;
    b.setAttribute('aria-busy', 'true');
    b.setAttribute('aria-label', 'Loading line ' + line);
    status.textContent = '';
    const result = await player.play({ recordingId, purpose, line });
    if (result === 'stopped') return;
    if (result === 'playing') { b.removeAttribute('aria-busy'); b.replaceChildren(glyph('stop')); b.setAttribute('aria-label', 'Stop line ' + line); return; }
    rest(b); playing = null;
    if (result === 'unavailable') scope.classList.add('no-clips'); else status.textContent = 'The clip did not play. Try again.';
  }, 'play');
  b.dataset.line = line;
  if (voice) b.dataset.voice = voice;
  rest(b);
  return b;
};
const drawExcerpt = (l, box) => {
  const st = excerptState(l.excerpts, excerptAt[l.label]);
  const ex = l.excerpts[excerptAt[l.label]];
  const go = (d) => () => { excerptAt[l.label] += d; drawExcerpt(l, box); };
  const prev = iconButton('chevron-left', 'Previous excerpt', go(-1));
  const next = iconButton('chevron-right', 'Next excerpt', go(1));
  prev.disabled = !st.canPrev; next.disabled = !st.canNext;
  const pager = speakerEl('span', '', 'pager');
  pager.append(prev, Object.assign(speakerEl('span', st.count, 'count'), { ariaHidden: 'true' }), speakerEl('span', st.label, 'vh'), next);
  const foot = speakerEl('div', '', 'excerpt-foot');
  if (l.hasMore) {
    foot.append(iconButton('plus', 'More excerpts', async () => {
      const res = await fetch(sUrl(`/excerpts?label=${encodeURIComponent(l.label)}&skip=${l.excerpts.length}`));
      if (!res.ok) { $('speakersStatus').textContent = 'More excerpts did not load.'; return; }
      const page = await res.json();
      l.excerpts.push(...page.excerpts);
      l.hasMore = page.hasMore;
      drawExcerpt(l, box);
    }, 'More'));
    foot.lastChild.className = 'more';
  }
  foot.append(pager);
  playing = null;
  player.stop();
  box.replaceChildren(...ex.context.map((c) => { const p = ctxLine(c.line, `${c.label}: ${c.text}`, c.line === ex.line); p.prepend(playButton(c.line)); return p; }), foot);
};
const setAsking = (ask) => {
  ask.classList.add('asking');
  ask.title = 'Asking Claude…';
  ask.setAttribute('aria-label', 'Asking Claude…');
  $('speakersStatus').textContent = 'Asking Claude…';
};
const labelSlide = (l, attendees, n) => {
  const div = speakerEl('div', '', 'slide');
  if (l.sample) div.appendChild(playButton(l.sample.line, 'speakers', $('speakers'), $('speakersStatus'), l.label));
  const box = div.appendChild(speakerEl('div', '', 'ctx-window'));
  if (l.excerpts.length) { excerptAt[l.label] ??= 0; drawExcerpt(l, box); }
  const id = 'who-' + l.label.replace(/\W/g, '_');
  const row = div.appendChild(speakerEl('div', '', 'label-row'));
  row.appendChild(Object.assign(speakerEl('label', 'Who is ' + l.label + '?'), { htmlFor: id }));
  if (l.proposal?.reason) {
    const tip = div.appendChild(Object.assign(speakerEl('p', l.proposal.reason, 'tip'), { id: 'tip-who-' + n, popover: '' }));
    const info = row.appendChild(Object.assign(speakerEl('button', '', 'info'), { type: 'button', popoverTargetElement: tip }));
    info.setAttribute('aria-label', 'Why Claude chose this name for ' + l.label);
    info.appendChild(Object.assign(speakerEl('span', 'i'), { ariaHidden: 'true' }));
    info.style.anchorName = '--tip-who-' + n; // CSSOM, so CSP allows it
    tip.style.positionAnchor = '--tip-who-' + n;
  }
  const select = Object.assign(document.createElement('select'), { id });
  select.replaceChildren(...[...attendees, NOT_ATTENDEE].map((n) => new Option(n, n)));
  selects[l.label] = select;
  select.addEventListener('change', () => { setByYou[l.label] = select.value; redraw(); markSet(); });
  const asking = speakerData.asking === l.label;
  const ask = iconButton('ask', 'Ask Claude again', async () => {
    ask.disabled = true;
    const res = await sendJson('/ask', { label: l.label, lines: l.excerpts.map((e) => e.line).slice(0, 20) });
    if (res.ok) { speakerData.asking = l.label; setAsking(ask); poll(); } else { ask.disabled = false; $('speakersStatus').textContent = 'Claude was not asked. Try again.'; }
  });
  ask.classList.add('ask');
  ask.title = 'Ask Claude again';
  if (asking) setAsking(ask);
  ask.disabled = speakerData.asking != null;
  div.appendChild(speakerEl('div', '', 'who-row')).append(select, ask);
  return div;
};
const markSet = () => [...$('labelDots').children].forEach((d, n) => d.classList.toggle('done', speakerData.labels[n].label in setByYou || !!speakerData.labels[n].saved));
const showLabel = (i, focus) => {
  stopSample();
  const labels = speakerData.labels;
  labelIndex = Math.max(0, Math.min(labels.length - 1, i));
  const st = slideState(labelIndex, labels.length, 'Speaker');
  [...$('labelList').children].forEach((el, n) => { el.hidden = n !== labelIndex; });
  $('labelTitle').textContent = st.label;
  $('backLabel').disabled = !st.canBack;
  $('nextLabel').hidden = st.isLast;
  $('saveNames').hidden = !st.isLast;
  [...$('labelDots').children].forEach((d, n) => d.classList.toggle('now', n === labelIndex));
  if (focus) {
    $('labelLive').textContent = st.label;
    if (focus === 'input') selects[labels[labelIndex].label].focus();
    else $('labelList').children[labelIndex].querySelector('label').focus();
  }
};
const showSpeakers = async (on) => {
  $('speakers').hidden = !on;
  if (!on) { speakerData = null; return; }
  if (speakerData) return;
  $('speakers').classList.add('pending'); // reserve the space for a late answer
  try { await fillSpeakers(); } finally { $('speakers').classList.remove('pending'); }
};
const fillSpeakers = async () => {
  const res = await get(sUrl());
  if (!res.ok) { $('speakersStatus').textContent = 'The speakers did not load. Reload the page.'; return; }
  speakerData = await res.json();
  for (const k of Object.keys(setByYou)) delete setByYou[k];
  $('labelList').replaceChildren(...speakerData.labels.map((l, n) => labelSlide(l, speakerData.attendees, n)));
  $('labelDots').replaceChildren(...speakerData.labels.map(() => Object.assign(document.createElement('span'), { className: 'dot' })));
  redraw();
  markSet();
  showLabel(0, false);
};
const nextLabel = (focus = 'input') => { setByYou[speakerData.labels[labelIndex].label] = choice[speakerData.labels[labelIndex].label]; redraw(); markSet(); showLabel(labelIndex + 1, focus); };
$('backLabel').addEventListener('click', () => showLabel(labelIndex - 1, 'input'));
$('nextLabel').addEventListener('click', () => nextLabel());
swipeable($('labelList'), (d) => (d > 0 ? nextLabel('label') : showLabel(labelIndex - 1, 'label')));
const sendNames = async (path, body) => {
  stopSample();
  $('saveNames').disabled = $('skipNames').disabled = true;
  try {
    const res = await sendJson(path, body);
    $('speakersStatus').textContent = res.ok ? '' : 'The names were not saved. Try again.';
    if (res.ok) { celebrate('saved', $('saveNames')); speakerData = null; await poll(); }
  } catch {
    $('speakersStatus').textContent = 'The names were not saved. Try again.';
  } finally {
    $('saveNames').disabled = $('skipNames').disabled = false;
  }
};
$('saveNames').addEventListener('click', () => sendNames('', namesPayload(choice)));
$('skipNames').addEventListener('click', () => sendNames('/skip'));
$('copyOutput').addEventListener('click', async () => {
  try {
    const res = await fetch(url() + '/artifacts/output.md');
    if (!res.ok) throw new Error();
    await navigator.clipboard.writeText(await res.text());
    $('copyStatus').textContent = 'Copied.';
  } catch {
    $('copyStatus').textContent = 'Copy failed. Use the download.';
  }
});
let htmlHidden = false; // 409: the recording has no output to make a page from
$('makeHtml').addEventListener('click', async () => {
  $('makeHtml').disabled = true;
  const res = await fetch(url() + '/output-html', { method: 'POST' });
  if (res.status === 409) { htmlHidden = true; $('makeHtml').hidden = true; return; }
  if (res.ok) await poll(); // 202: the view says pending; 200: ready
  else { $('makeHtml').disabled = false; $('htmlReason').hidden = false; $('htmlReason').textContent = 'The HTML page was not requested. Try again.'; }
});
const poll = async () => {
  const res = await fetch(url());
  if (res.ok) renderStatus(await res.json());
  else if (res.status === 401 || res.status === 404) { $('status').textContent = loadError(res.status); setFormEnabled(false); }
  else timer = setTimeout(poll, pollDelay(live.isOpen()));
};
const setFormEnabled = (on) => { for (const el of $('form').elements) el.disabled = !on; };
$('start').addEventListener('click', async () => {
  $('start').disabled = true;
  try {
    const res = await patch({ typeId: $('startType').value });
    $('status').textContent = res.ok ? '' : 'Start failed.';
    if (res.ok) show(await res.json());
  } finally {
    $('start').disabled = false;
  }
});
let reopenPath = '/speakers/reopen';
$('reopenSpeakers').addEventListener('click', async () => {
  $('reopenSpeakers').disabled = true;
  try {
    const res = await fetch(url() + reopenPath, { method: 'POST' });
    $('status').textContent = res.ok ? '' : `${$('reopenSpeakers').textContent} failed.`;
    if (res.ok) await poll();
  } finally {
    $('reopenSpeakers').disabled = false;
  }
});
$('accept').addEventListener('click', async () => {
  $('accept').disabled = true;
  try {
    const res = await fetch(url() + '/accept-transcript', { method: 'POST' });
    $('status').textContent = res.ok ? '' : 'Accept failed.';
    if (res.ok) await poll();
  } finally {
    $('accept').disabled = false;
  }
});
$('rewrite').addEventListener('click', () => $('retry').click()); // same handler and confirm as Retry
$('retry').addEventListener('click', async () => {
  if (retryConfirm && !confirm(retryConfirm)) return;
  $('retry').disabled = true;
  try {
    const res = await fetch(url() + '/retry', { method: 'POST' });
    $('status').textContent = res.ok ? '' : 'Retry failed.';
    if (res.ok) await poll();
  } finally {
    $('retry').disabled = false;
  }
});
let recordingTitle = '';
$('deleteRecording').addEventListener('click', () => {
  $('confirmText').textContent = `Delete "${recordingTitle}"? The audio, the transcript and the output are removed. This cannot be undone.`;
  $('confirmDelete').hidden = false;
  $('deleteRecording').hidden = true;
  $('confirmNo').focus();
});
$('confirmNo').addEventListener('click', () => {
  $('confirmDelete').hidden = true;
  $('deleteRecording').hidden = false;
  $('deleteRecording').focus();
});
$('confirmYes').addEventListener('click', async () => {
  $('confirmYes').disabled = true;
  try {
    const res = await fetch(url(), { method: 'DELETE' });
    if (!res.ok && res.status !== 404) { $('status').textContent = 'Delete failed.'; return; }
    await outbox.removeForRecording(recordingId);
    sessionStorage.setItem('tatl.deleted', recordingTitle);
    location.href = '/';
  } finally {
    $('confirmYes').disabled = false;
  }
});
let shownState = null;
const show = (r) => {
  shownState = r.state;
  recordingTitle = r.title;
  $('remove').hidden = false;
  $('heading').textContent = r.title || 'Recording';
  document.title = `${r.title || 'Recording'} · Tatl`;
  $('when').textContent = formatWhen(r.recordedAt ?? r.uploadedAt);
  renderStatus(r);
  const form = toForm(r);
  for (const f of ['recordedAt', 'title']) $(f).value = form[f];
  chips.set(form);
  setLocales(form.locales);
  deletedTypeId = r.typeDeleted ? r.typeId : null;
  if (document.activeElement !== $('type')) fillTypes($('type'), form.type);
};
const patch = (body) => fetch(url(), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// The one place for the first paint. It starts every request the state needs together and waits for them,
// at most 800 ms. A slower part fills its reserved space later. Polls skip this and keep their own behavior.
const SLOW = 800;
async function firstPaint(r) {
  const vm = viewModel(r), paths = [];
  if (vm.showCorrectedDownload) paths.push('/corrections');
  if (vm.showQuestions) paths.push('/questions', ...contextTranscript(r).slice(0, 1).map((n) => '/artifacts/' + n));
  if (r.state === 'AwaitingSpeakers') paths.push('/speakers');
  if (r.state === 'AwaitingType') paths.push('/api/types');
  const started = paths.map((p) => { const full = p.startsWith('/api/') ? p : url() + p; early.set(full, fetch(full)); return early.get(full); });
  // An unused answer must not serve a later poll.
  setTimeout(() => paths.forEach((p) => early.delete(p.startsWith('/api/') ? p : url() + p)), 10000);
  // Wait for the bodies too: the sections then fill in the same frame that shows them.
  const bodies = started.map((p) => p.then((res) => res.clone().arrayBuffer()));
  await Promise.race([Promise.allSettled(bodies), wait(SLOW)]);
}

async function load() {
  try {
    const mine = globalThis.tatlEarly?.id === recordingId ? globalThis.tatlEarly.response : null;
    delete globalThis.tatlEarly;
    const response = (await mine) ?? await fetch(url());
    if (response.ok) {
      const r = await response.json();
      await firstPaint(r);
      show(r);
      await Promise.race([Promise.allSettled(fills), wait(50)]); // the page shows with its data; a part still out keeps its space
    }
    else { $('status').textContent = loadError(response.status); setFormEnabled(false); }
  } finally { document.body.classList.remove('booting'); }
}

// The recording exists: send the metadata typed during the upload, then show the saved recording.
async function uploaded(id) {
  recordingId = id;
  $('upload').hidden = true;
  const record = await outbox.get(localId);
  // A joined file: the details go out with the order once every part is uploaded.
  if (record?.join) await sendJoin(record.join.lead, outbox, recordingApi((method, path, body) => fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => { if (!r.ok) throw new Error(String(r.status)); }))).catch(() => {});
  const typed = record?.join ? null : record?.metadata;
  if (typed && Object.keys(typed).length) {
    const res = await patch(typed);
    if (res.ok) { await outbox.remove(localId); $('status').textContent = 'Saved.'; show(await res.json()); return; }
  }
  await load();
}

if (localId) {
  document.body.classList.remove('booting');
  $('upload').hidden = false;
  const up = stateView('Uploading');
  $('state').textContent = up.label;
  $('tattle').textContent = up.tattle;
  const record = await outbox.get(localId);
  if (record?.recordingId) await uploaded(record.recordingId);
  const watch = async () => {
    await sync((id, sent, total) => {
      if (id !== localId) return;
      $('progress').value = Math.round((sent / total) * 100);
      $('uploadText').textContent = `Uploading ${Math.round((sent / total) * 100)}%`;
    });
    const done = await outbox.get(localId);
    if (done?.recordingId && !recordingId) await uploaded(done.recordingId);
  };
  watch();
  addEventListener('online', watch);
} else {
  await load();
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!recordingId) {
    await outbox.setMetadata(localId, patchOf());
    $('status').textContent = 'Kept. It is saved when the upload is done.';
    return;
  }
  const res = await patch(payload());
  const errors = res.status === 400 ? fieldErrors(await res.json()) : {};
  for (const f of fields) if ($('e-' + f)) $('e-' + f).textContent = errors[f.toLowerCase()] ?? '';
  const was = shownState;
  if (res.ok) show(await res.json());
  // A Done recording that the save put in the queue starts the who-is-who step (#435).
  const asks = res.ok && was === 'Done' && shownState === 'Queued';
  $('status').textContent = res.ok ? (asks ? 'Saved. I look who is who, then I ask you.' : 'Saved.') : res.status === 400 ? 'Fix the errors above.' : 'Save failed.';
});
