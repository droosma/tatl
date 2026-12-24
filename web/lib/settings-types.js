// "What I write": one part per output type. "Try it" writes a finished recording with the text in the field, saved or not.
// The trial runs on the server: leaving the page does not stop it, and the result is there when the owner comes back.
import { save, copy, remove } from './types-page.js';
import { pollDelay } from './live.js';
import { reasonView, formatWhen } from './status.js';
import { setOutputHtml } from './output-html.js';
import { h, btn, field } from './settings-dom.js';

const NAME_MAX = 60;
const INSTR_MAX = 20000;
const STATUS_MAX = 80;
const TRIAL_KEY = 'tatl.trial'; // the id of the type that the last trial was for: not a secret
const api = (method, path, body) => fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });

export function typesCard({ setTimer = (f, ms) => setTimeout(f, ms) } = {}) {
  let finished = []; // the finished recordings, newest first: the choices of "Try it on"
  let seq = 0; // a new trial or a new poll replaces the earlier one
  let tied = null; // the part that holds the trial result
  let working = false; // a trial is running: one at a time
  const parts = new Map(); // key -> { el, trialHost, tryBtn }
  const list = h('div', { className: 'set-types' });
  const status = h('p', { role: 'status', id: 'types-status' });
  const trial = h('div', { className: 'set-trial', hidden: true });
  const trialLine = h('p', { role: 'status', className: 'set-trial-line' });
  const trialBody = h('div', { className: 'set-trial-body' });
  trial.append(trialLine, trialBody);
  const root = h('section', { className: 'card set-card set-wide', id: 'types' },
    h('h2', { textContent: 'What I write' }),
    h('p', { className: 'muted', textContent: 'Tatl always adds its own rules: language, accuracy, transcript quality and questions. Write here which sections you want and what to focus on.' }),
    list, h('div', { className: 'actions' }, btn('Add a type', () => addPart(null, true))), status);

  const place = (key) => { tied = key; sessionStorage.setItem(TRIAL_KEY, key ?? ''); parts.get(key)?.trialHost.append(trial); };
  const showTrial = (line, html) => {
    trial.hidden = false;
    trialLine.textContent = line;
    if (html === undefined) trialBody.replaceChildren(); else setOutputHtml(trialBody, html);
  };
  const busy = (on) => { working = on; for (const p of parts.values()) p.tryBtn.disabled = on; };

  async function poll(mine, titleOf) {
    const response = await api('GET', '/api/types/try').catch(() => null);
    if (mine !== seq) return;
    if (response?.ok) {
      const t = await response.json();
      if (mine !== seq) return;
      if (t.state === 'ready') { showTrial(`A trial with ${t.title}. The recording did not change.`, t.html); busy(false); return; }
      if (t.state === 'failed') { showTrial(`The trial failed: ${reasonView(t.reason).text} The recording did not change.`); busy(false); return; }
    } else if (!response || response.status !== 404) { showTrial('I could not read the trial. Try again.'); busy(false); return; }
    showTrial(`Writing a trial with ${titleOf}…`);
    setTimer(() => poll(mine, titleOf), pollDelay(false));
  }

  async function tryIt(key, text, recordingId) {
    const mine = ++seq;
    place(key);
    busy(true);
    showTrial('Starting the trial…');
    const response = await api('POST', '/api/types/try', { recordingId: recordingId || null, instructions: text });
    if (mine !== seq) return;
    if (response.status === 202) { const t = await response.json(); poll(mine, t.title); return; }
    busy(false);
    showTrial(response.status === 409 ? 'A trial needs a finished recording and a Claude token.' : response.status === 400 ? 'Write some text first, at most 20000 characters.' : 'The trial did not start. Try again.');
  }

  function addPart(type, focus = false, after = null) {
    const key = type?.id ?? `new-${parts.size}-${Date.now()}`;
    let id = type?.id ?? null;
    const dom = `type-${key}`;
    const name = h('input', { id: `${dom}-name`, maxLength: NAME_MAX, required: true, value: type?.name ?? '' });
    const instr = h('textarea', { id: `${dom}-instr`, rows: 8, maxLength: INSTR_MAX, value: type?.instructions ?? '' });
    const line = h('input', { id: `${dom}-status`, maxLength: STATUS_MAX, placeholder: 'Writing <name>', value: type?.statusLine ?? '' });
    for (const el of [name, instr, line]) el.defaultValue = el.value;
    const errs = ['name', 'instr', 'status'].map((n) => h('p', { role: 'alert', id: `${dom}-${n}-err` }));
    const pick = h('select', { id: `${dom}-on` }, h('option', { value: '', textContent: 'The last finished recording' }),
      ...finished.map((r) => h('option', { value: r.id, textContent: `${r.title || 'Untitled'} (${formatWhen(r.recordedAt ?? r.uploadedAt, false)})` })));
    const tryBtn = btn('Try it', () => tryIt(key, instr.value, pick.value));
    tryBtn.disabled = working;
    const form = h('form', { className: 'set-type', id: `${dom}-form` },
      field(name.id, 'Output type', name), errs[0],
      field(instr.id, 'Sections and focus', instr), errs[1],
      field(line.id, 'Status line (shown while writing)', line), errs[2],
      field(pick.id, 'Try it on', pick),
      h('div', { className: 'actions' }, h('button', { type: 'submit', className: 'primary', textContent: 'Save' }), tryBtn,
        id ? btn('Copy', async () => { const r = await copy(id, { api }); if (r.ok) addPart(r.type, true, form); else errs[0].textContent = 'Copy failed.'; }) : '',
        btn(id ? 'Delete' : 'Cancel', async () => {
          if (!id) { form.remove(); parts.delete(key); return; }
          if (!confirm(`Delete ${name.value}?`)) return;
          const r = await remove(id, { api });
          if (r.inUse !== undefined) errs[0].textContent = `Used by ${r.inUse} waiting recordings`;
          else if (r.ok) { if (tied === key) { trial.hidden = true; seq++; busy(false); } form.remove(); parts.delete(key); } else errs[0].textContent = 'Delete failed.';
        }, id ? 'danger' : '')),
      h('div', { className: 'set-trial-host' }));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const sent = [name.value, instr.value, line.value];
      const r = await save({ id, name: sent[0], instructions: sent[1], statusLine: sent[2] }, { api });
      errs[0].textContent = r.name ?? ''; errs[1].textContent = r.instructions ?? ''; errs[2].textContent = r.statusLine ?? '';
      if (!r.ok) return;
      if (!id) { const created = await r.response.json().catch(() => null); if (created?.id) { id = created.id; } }
      [name, instr, line].forEach((el, i) => { el.defaultValue = sent[i]; });
      status.textContent = `Saved ${name.value}.`;
    });
    parts.set(key, { trialHost: form.lastChild, tryBtn });
    if (after) after.after(form); else list.prepend(form);
    if (focus) name.focus();
    return key;
  }

  (async () => {
    const [types, recs] = await Promise.all([api('GET', '/api/types').catch(() => null), api('GET', '/api/recordings').catch(() => null)]);
    if (recs?.ok) finished = (await recs.json()).filter((r) => r.state === 'Done').sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''));
    if (!types?.ok) { status.textContent = 'Could not load the types.'; return; }
    for (const t of (await types.json()).reverse()) addPart(t);
    // A trial that started earlier: show it under the part that started it.
    const old = await api('GET', '/api/types/try').catch(() => null);
    if (old?.ok && parts.size) {
      const key = parts.has(sessionStorage.getItem(TRIAL_KEY)) ? sessionStorage.getItem(TRIAL_KEY) : parts.keys().next().value;
      const mine = ++seq;
      place(key);
      const t = await old.json();
      if (t.state === 'ready') showTrial(`A trial with ${t.title}. The recording did not change.`, t.html);
      else if (t.state === 'failed') showTrial(`The trial failed: ${reasonView(t.reason).text} The recording did not change.`);
      else { busy(true); poll(mine, t.title); }
    }
  })();
  return root;
}
