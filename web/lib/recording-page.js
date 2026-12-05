import { viewModel, stateView, loadError, correctionRows, formatWhen, pose } from '/lib/status.js';
import { toPayload, toForm, fieldErrors, localeChoices, typeChoices, fillTypes } from '/lib/recording-form.js';
import { answersPayload, contextLabel, splitSpeaker, questionRefs, windowAround, moveWindow, slideState } from '/lib/questions.js';
import { formEditors } from '/lib/chip-editor.js';
import { loadSuggestions } from '/lib/chips.js';
import * as outbox from '/lib/outbox.js';
import { connectLive, pollDelay } from '/lib/live.js';
import { sync } from '/lib/sync-boot.js';
const $ = (id) => document.getElementById(id);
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
let timer, retryConfirm;
const live = connectLive((m) => { if (m.type === 'state' && recordingId && m.id === recordingId) poll(); });
const renderStatus = (r) => {
  const vm = viewModel(r);
  $('state').textContent = r.state === 'Writing' && r.writingLine ? r.writingLine : vm.label;
  const p = pose(vm);
  $('pipeline').className = `card status tone-${vm.tone} pose-${p}` + (vm.busy ? ' is-busy' : '') + (r.state.startsWith('Blocked') ? ' is-blocked' : '');
  $('tattle').textContent = vm.tattle;
  $('pipeline').querySelector('.fairy').src = `/icons/fairy-${p}.svg`;
  $('steps').hidden = vm.step === null;
  $('steps').setAttribute('aria-label', `Step ${vm.step} of 5`);
  [...$('steps').children].forEach((li, i) => { li.className = i < vm.step ? (i === vm.step - 1 && vm.busy ? 'on now' : 'on') : ''; });
  $('files').hidden = !(vm.showRawDownload || vm.showCorrectedDownload || vm.showSummary);
  $('filesHeading').textContent = vm.showSummary ? 'The tattle' : 'Files';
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
  $('download').hidden = !vm.showRawDownload;
  $('download').href = url() + '/artifacts/transcript.raw.txt';
  $('downloadCorrected').hidden = !vm.showCorrectedDownload;
  $('downloadCorrected').href = url() + '/artifacts/transcript.corrected.txt';
  showCorrections(vm.showCorrectedDownload);
  $('downloadOutput').hidden = !vm.showSummary;
  $('downloadOutput').href = url() + '/artifacts/output.md';
  $('copyOutput').hidden = !vm.showSummary;
  $('copyStatus').textContent = '';
  $('typeDeleted').hidden = !(r.state === 'Done' && r.typeDeleted);
  $('startRow').hidden = r.state !== 'AwaitingType';
  $('typeRow').hidden = !$('startRow').hidden; // the status card already asks for the type
  if (!$('startRow').hidden && !$('startType').options.length) {
    fetch('/api/types').then((res) => (res.ok ? res.json() : [])).catch(() => []).then((types) => {
      $('startType').replaceChildren(...typeChoices(types).options.slice(1).map((o) => new Option(o.text, o.value)));
      $('start').disabled = !$('startType').options.length;
    });
  }
  $('form').hidden = vm.showQuestions;
  showQuestions(vm.showQuestions);
  clearTimeout(timer);
  if (vm.poll) timer = setTimeout(poll, pollDelay(live.isOpen()));
};
// Cells use textContent only: the text comes from the model.
const showCorrections = async (available) => {
  $('corrections').hidden = !available;
  if (!available) return;
  const res = await fetch(url() + '/artifacts/transcript.corrections.json');
  if (!res.ok) return;
  const { rows, gapsText } = correctionRows(await res.json());
  $('gaps').hidden = !gapsText;
  $('gaps').textContent = gapsText ?? '';
  $('correctionCount').textContent = rows.length;
  $('noCorrections').hidden = rows.length > 0;
  $('correctionTable').hidden = rows.length === 0;
  $('correctionTable').tBodies[0].replaceChildren(...rows.map((r) => {
    const tr = document.createElement('tr');
    for (const v of [r.line, r.before, r.after]) tr.appendChild(document.createElement('td')).textContent = v;
    return tr;
  }));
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
  const refs = questionRefs(q.text);
  const box = document.createElement('div');
  box.className = 'ctx-window';
  const lines = document.createElement('div');
  const draw = (win) => lines.replaceChildren(...Array.from({ length: win.to - win.from + 1 }, (_, i) => ctxLine(win.from + i, transcriptLines[win.from + i - 1], refs.includes(win.from + i))));
  const total = transcriptLines?.length ?? 0;
  const inside = refs.filter((n) => n >= 1 && n <= total);
  if (!inside.length) { // no transcript, or no line it names: the lines from /questions, fixed
    lines.replaceChildren(...q.context.map((c) => ctxLine(c.line, c.text, refs.includes(c.line))));
    box.appendChild(lines);
    return box;
  }
  let win = windowAround(inside, total);
  const mover = (name, delta) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'quiet'; b.textContent = name;
    b.addEventListener('click', () => { win = moveWindow(win, delta, total); draw(win); });
    return b;
  };
  draw(win);
  box.append(mover('Earlier', -3), lines, mover('Later', 3));
  return box;
};
const showSlide = (i, focus) => {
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
    $('questionList').children[slide].querySelector('label').focus();
  }
};
const markAnswered = () => [...$('dots').children].forEach((d, n) => d.classList.toggle('done', $('answer' + n).value.trim() !== ''));
const showQuestions = async (on) => {
  $('questions').hidden = !on;
  if (!on || questionCount) return;
  const res = await fetch(url() + '/questions');
  if (!res.ok) { $('answersStatus').textContent = 'The questions did not load. Reload the page.'; return; }
  const { questions } = await res.json();
  if (transcriptLines === undefined) {
    try {
      const t = await fetch(url() + '/artifacts/transcript.corrected.txt');
      transcriptLines = t.ok ? (await t.text()).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : null;
    } catch { transcriptLines = null; }
  }
  questionCount = questions.length;
  $('questionCount').textContent = questionCount;
  $('questionList').replaceChildren(...questions.map((q, i) => {
    const div = document.createElement('div');
    div.className = 'slide';
    const label = div.appendChild(document.createElement('label'));
    label.htmlFor = 'answer' + i;
    label.tabIndex = -1;
    label.textContent = q.text;
    div.appendChild(ctxWindow(q));
    const area = div.appendChild(document.createElement('textarea'));
    area.id = 'answer' + i;
    area.addEventListener('input', markAnswered);
    return div;
  }));
  $('dots').replaceChildren(...questions.map(() => Object.assign(document.createElement('span'), { className: 'dot' })));
  showSlide(0, false);
};
$('backSlide').addEventListener('click', () => showSlide(slide - 1, true));
$('nextSlide').addEventListener('click', () => showSlide(slide + 1, true));
document.addEventListener('keydown', (e) => {
  if ($('questions').hidden || !questionCount || !['ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.closest('textarea, input, select')) return;
  showSlide(slide + (e.key === 'ArrowRight' ? 1 : -1), true);
});
let swipeFrom;
$('questionList').addEventListener('pointerdown', (e) => { swipeFrom = e.target.closest('textarea, button') ? null : e; });
$('questionList').addEventListener('pointerup', (e) => {
  if (!swipeFrom) return;
  const dx = e.clientX - swipeFrom.clientX, dy = e.clientY - swipeFrom.clientY;
  swipeFrom = null;
  if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) showSlide(slide + (dx < 0 ? 1 : -1), true);
});
const sendAnswers = async (answers) => {
  $('saveAnswers').disabled = $('skipAnswers').disabled = true;
  try {
    const res = await fetch(url() + '/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) });
    $('answersStatus').textContent = res.ok ? '' : 'The answers were not saved. Try again.';
    if (res.ok) { questionCount = 0; transcriptLines = undefined; await poll(); }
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
const show = (r) => {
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

async function load() {
  const response = await fetch(url());
  if (response.ok) show(await response.json());
  else { $('status').textContent = loadError(response.status); setFormEnabled(false); }
}

// The recording exists: send the metadata typed during the upload, then show the saved recording.
async function uploaded(id) {
  recordingId = id;
  $('upload').hidden = true;
  const typed = (await outbox.get(localId))?.metadata;
  if (typed && Object.keys(typed).length) {
    const res = await patch(typed);
    if (res.ok) { await outbox.remove(localId); $('status').textContent = 'Saved.'; show(await res.json()); return; }
  }
  await load();
}

if (localId) {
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
  if (res.ok) show(await res.json());
  $('status').textContent = res.ok ? 'Saved.' : res.status === 400 ? 'Fix the errors above.' : 'Save failed.';
});
