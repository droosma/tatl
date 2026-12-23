// The Word for word tab: the numbered lists of word-list.js, and the best transcript as lines (play, speaker, text) with the
// corrections underlined in the text. This file keeps the requests, the busy state and the errors of both.
// Every text from the transcript, a model or the owner goes in with textContent.
import { viewModel, contextTranscript, correctionRows, doubtRows, correctionSummary, joinLine, splitLine } from '/lib/status.js';
import { changedRange } from '/lib/changed-words.js';
import { celebrate } from '/lib/fairy.js';
import { wordList, wordItems } from '/lib/recording/word-list.js';
import { postRun } from '/lib/recording/edit-output.js';
import { html, el as node, button } from '/lib/recording/dom.js';

const MARKUP = `<section id="corrections" class="words" hidden>
  <p id="gaps" class="meta" role="status" hidden></p>
  <p id="correctionNote" class="meta" role="status" hidden><span id="correctionNoteText"></span> <button id="rewrite" type="button" hidden>Write output again</button></p>
  <p id="clipError" class="meta" role="alert"></p>
  <div id="allView">
    <p id="wordsIntro" class="meta">Underlined words are my corrections. Choose one to see what I heard.</p>
    <div class="words-bar">
      <span id="correctionCount" class="words-count"></span>
      <button id="nextFix" type="button" hidden>Next correction</button>
      <div class="find"><label for="find" class="vh">Find in this transcript</label><input id="find" type="search" placeholder="Find in this transcript" autocomplete="off"></div>
      <button id="nextHit" type="button" hidden>Next match</button>
      <span id="findCount" class="meta" role="status"></span>
    </div>
    <ul id="looseDoubts" class="loose" hidden></ul>
    <p id="noCorrections" class="meta" hidden>No corrections. The machine heard it right.</p>
    <div id="lines" class="wlines"></div>
  </div>
  <div id="updateBar" class="retext" hidden>
    <img id="updateFairy" src="/icons/fairy-scribble.svg" alt="" width="44" height="44" hidden>
    <p><span id="updateText" role="status"></span> <span id="updateError" role="alert"></span></p>
    <button id="updateNow" class="primary" type="button">Update the text now</button>
  </div>
</section>`;

/** The lines of the transcript with their fix: { line, who, text, fix } where fix is { start, end, heard, doubt, row } or null. */
export const buildLines = (transcript, file) => {
  const { rows: changes } = correctionRows(file);
  const doubts = doubtRows(file?.doubts ?? file?.Doubts).filter((d) => d.line != null);
  const byLine = new Map();
  for (const c of changes) byLine.set(c.line, { ...c, doubt: false });
  for (const d of doubts) {
    const own = d.state === 'fixed';
    const row = { ...d, edit: own ? 'edited' : null, doubt: true };
    const had = byLine.get(d.line);
    if (had) had.heardMaybe = d; else byLine.set(d.line, row);
  }
  const raw = transcript.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  return raw.map((full, i) => {
    const { label, text } = splitLine(full);
    const row = byLine.get(i + 1);
    let fix = null;
    if (row) {
      const after = splitLine(row.after).text;
      if (row.doubt) {
        const at = after === text ? text.toLowerCase().indexOf(row.heard.toLowerCase()) : -1;
        fix = row.edit ? { start: 0, end: text.length, heard: row.heard, whole: true, row } : { ...(at >= 0 && row.heard ? { start: at, end: at + row.heard.length, whole: false } : { start: 0, end: text.length, whole: true }), heard: row.heard, row };
      } else {
        const range = changedRange(splitLine(row.before).text, after);
        fix = range && after === text ? { ...range, row } : { start: 0, end: text.length, heard: splitLine(row.before).text, whole: true, row };
        if (!range) fix = { start: text.length, end: text.length, heard: '', whole: false, row, reverted: true };
      }
    }
    return { line: i + 1, who: label.replace(/: $/, ''), text, fix };
  }).filter((l) => l.text !== '' || l.who);
};

export const corrections = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  let nextAt = -1, canEditNow = true, saving = false, key = null, seq = 0, query = '', model = [], hits = [], at = -1;
  const rows = new Map(); // line number -> { div, body, textBox }
  // The text of the output follows the owner's words: `before` keeps the text of each line that the owner saved since the
  // last start, so the count is the number of lines that differ, not the number of presses.
  const before = new Map(); // line number -> text before the first save
  let shownLines = [], openDoubts = 0, starting = false, startingCount = 0, last = null;
  // A saved change counts at once: the lines and the record show it only after a refresh.
  const unshown = new Map(); // line number -> the number of the last update() before the save ended
  let edited = new Set(); // the lines with new words of the owner, as the host last said
  let running = null; // a promise while a save that changes words runs
  let savingForm = null; // its text is on its way, so it is not unsaved
  let owed = false; // the last possible error is handled, and the start waits for an open field
  let pressed = false; // the button waits for a save to end

  // While a request runs, the other buttons say that they wait. aria-disabled, so the focus can stay on them.
  const setEditable = () => {
    for (const b of el.querySelectorAll('[data-needs-edit]')) {
      b.disabled = !canEditNow;
      if (saving) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
    }
  };
  const needsEdit = (b) => { b.dataset.needsEdit = '1'; return b; };
  const msg = (box, text, cls) => {
    box.querySelector('.edit-msg')?.remove();
    if (text) box.append(Object.assign(node('span', text, `edit-msg ${cls}`), { role: cls === 'err' ? 'alert' : 'status' }));
  };

  // The text of a line: plain parts, the underlined fix, and a <mark> for each match of Find.
  const parts = (l) => {
    const f = l.fix;
    return f ? [[l.text.slice(0, f.start)], [l.text.slice(f.start, f.end), f], [l.text.slice(f.end)]] : [[l.text]];
  };
  const withHits = (s) => {
    if (!query || !s) return s ? [s] : [];
    const out = [], low = s.toLowerCase();
    let from = 0, i;
    while ((i = low.indexOf(query, from)) >= 0) {
      if (i > from) out.push(s.slice(from, i));
      out.push(node('mark', s.slice(i, i + query.length), 'hit'));
      from = i + query.length;
    }
    if (from < s.length) out.push(s.slice(from));
    return out;
  };
  const drawText = (l, r) => {
    const kids = [];
    for (const [s, f] of parts(l)) {
      if (!f) { kids.push(...withHits(s)); continue; }
      if (f.reverted) { continue; }
      const b = button('', () => toggle(l, r), `fix ${f.row.doubt && !f.row.edit ? 'doubt' : f.row.edit ? 'mine' : ''}`);
      b.append(...withHits(s));
      b.setAttribute('aria-expanded', String(r.open === true));
      b.setAttribute('aria-label', `${s}, ${f.row.doubt && !f.row.edit ? 'not fixed' : 'corrected'}. Show what I heard.`);
      kids.push(b);
    }
    if (l.fix?.reverted) {
      const b = needsEdit(button('Reverted by you. Undo', () => saveLine(l, r, 'DELETE', null, null), 'quiet'));
      kids.push(' ', b);
    }
    if (l.fix?.row.edit === 'edited') kids.push(' ', node('span', 'Edited by you', 'mark'));
    r.text.replaceChildren(...kids);
  };

  const waiting = () => [...before].filter(([line, text]) => unshown.has(line) || shownLines[line - 1] !== text).length;
  const outdated = () => last?.state === 'Done' && (last.outputOutdated === true || unshown.size > 0);
  const unsavedLines = () => [...el.querySelectorAll('.edit-form input')].some((i) => i.value !== i.defaultValue && !savingForm?.contains(i));
  const unsaved = () => unsavedLines() || ctx.text.open(); // the field of the final text counts too
  const canStart = () => !starting && outdated() && waiting() > 0 && !unsaved();
  const ownVersion = () => last?.outputEdited === true; // then only the button starts an update, after a question
  const OPEN_FIELD = 'Save or cancel your open field first.';
  const changes = (n) => `${n} ${n === 1 ? 'change' : 'changes'}`;
  const bar = () => {
    const n = waiting();
    const show = starting || (outdated() && n > 0);
    $('updateBar').hidden = !show;
    $('updateFairy').hidden = !starting;
    $('updateNow').hidden = starting;
    const text = !show ? '' : starting ? `I am updating the text with your ${changes(startingCount)}.`
      : ownVersion() ? `${changes(n)}. Your own changes in the text will be replaced when I update it.` : `${changes(n)}. I update the text when you are done.`;
    if ($('updateError').textContent === OPEN_FIELD && !unsaved()) $('updateError').textContent = '';
    if ($('updateText').textContent !== text) $('updateText').textContent = text; // a poll must not say it again
    if (show) $('correctionNote').hidden = canEditNow; // the bar takes the place of the outdated notice
  };

  // keepalive and no abort signal: a start that is on its way survives when the owner leaves.
  const post = (query = '') => fetch(`${ctx.url()}/retry${query}`, { method: 'POST', keepalive: true });

  const start = async (byOwner = false) => {
    if (!canStart()) {
      if (unsaved()) $('updateError').textContent = OPEN_FIELD;
      return;
    }
    const own = ownVersion();
    if (own && !byOwner) return;
    const sent = [...before.keys()];
    starting = true;
    startingCount = waiting();
    $('updateError').textContent = '';
    bar();
    // null: no start, by the owner's choice or because the update must not ask by itself.
    const res = await postRun(post, own, byOwner ? confirm : () => false).catch(() => false);
    const ok = res?.ok === true;
    if (ok) for (const line of sent) { before.delete(line); unshown.delete(line); }
    if (ctx.signal.aborted) return;
    if (ok || res === null) await ctx.poll().catch(() => {});
    else $('updateError').textContent = 'I could not start. Try again.';
    starting = false;
    bar();
  };

  const autoStart = () => {
    owed = running !== null || unsaved();
    if (!running) start();
  };
  // The open field closed: drop the message about it, and do the start that waited.
  const closed = new MutationObserver(() => {
    if (saving || unsaved()) return;
    if ($('updateError').textContent === OPEN_FIELD) $('updateError').textContent = '';
    if (owed) autoStart();
  });
  closed.observe(el, { childList: true, subtree: true });

  // The button does not pass a save that runs either: it starts when that save has ended, unless a leave sent the start.
  const press = async () => {
    if (running) {
      pressed = true;
      await running;
      if (!pressed) return;
      pressed = false;
    }
    start(true);
  };

  // The owner leaves the recording with words that are not in the text yet. One time only.
  // A save that runs ends first, so the start cannot pass it. A page that closes cannot wait for that.
  const leave = (closing) => {
    if (starting || last?.state !== 'Done' || ownVersion() || unsavedLines()) return;
    const send = () => { before.clear(); unshown.clear(); post().catch(() => {}); };
    const save = running;
    running = null;
    pressed = false;
    if (save && !closing) save.then(() => { if (outdated() && waiting() > 0) send(); });
    else if (save || (outdated() && waiting() > 0)) send();
  };
  addEventListener('pagehide', () => leave(true), { signal: ctx.signal });
  $('updateNow').addEventListener('click', press, { signal: ctx.signal });

  // One request for both views. done() runs before the refresh, so the field is closed when the new data comes.
  const save = async (line, method, body, { box, btn, done }) => {
    if (saving) return; // a second press must not send a second request
    saving = true;
    setEditable();
    msg(box, '');
    btn?.setAttribute('aria-busy', 'true');
    if (btn) btn.disabled = true;
    const path = `${ctx.url()}/corrections/${line}${method === 'DELETE' ? '/edit' : ''}`;
    const had = before.has(line), old = shownLines[line - 1];
    // A keep, and the delete of a keep, change no words.
    const words = method === 'DELETE' ? had || edited.has(line) : body.revert === true || body.after != null;
    let ended = () => {};
    if (words) running = new Promise((r) => { ended = r; });
    savingForm = btn?.closest('.edit-form') ?? null;
    try {
      // No abort signal and keepalive: the save ends also when the owner leaves.
      const res = await fetch(path, { method, keepalive: true, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      if (res.ok && words) {
        if (!had) before.set(line, old);
        unshown.set(line, seq);
      }
      running = null;
      ended();
      if (ctx.signal.aborted) return;
      if (!res.ok) { msg(box, res.status === 409 ? 'Not saved. I am working on this recording. Try again when I am done.' : 'Not saved. Try again.', 'err'); return; }
      $('updateError').textContent = '';
      if (btn) celebrate('saved', btn);
      done();
      key = null; // the next answer must redraw the lines
      await ctx.poll(); // refreshes the lines and the outdated notice; no Claude call
    } catch {
      msg(box, 'Not saved. Try again.', 'err');
    } finally {
      saving = false;
      running = null;
      savingForm = null;
      ended();
      btn?.removeAttribute('aria-busy');
      if (btn) btn.disabled = !canEditNow;
      setEditable();
    }
  };
  const saveLine = (l, r, method, body, btn) => save(l.line, method, body, { box: r.box, btn, done: () => { r.box.replaceChildren(); r.open = false; } });

  const list = wordList(ctx, { save, drawn: () => setEditable(), filtered: (f) => { $('allView').hidden = f !== 'all'; } });
  $('allView').before(list.el);

  const form = (l, r) => {
    const f = l.fix.row;
    const input = Object.assign(document.createElement('input'), { defaultValue: l.text, ariaLabel: `Line ${l.line} text` });
    const send = (btn) => { const v = input.value.trim(); if (v) saveLine(l, r, 'PUT', { after: joinLine(f.after, v) }, btn); };
    const saveBtn = needsEdit(button('Save', () => send(saveBtn), 'primary'));
    const close = () => { r.open = false; r.box.replaceChildren(); drawText(l, r); r.text.querySelector('.fix')?.focus(); };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); if (canEditNow) send(saveBtn); } else if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const box = node('div', '', 'edit-form');
    box.append(input, saveBtn, button('Cancel', close));
    if (f.edit) box.append(needsEdit(button('Undo my edit', () => saveLine(l, r, 'DELETE', null, null))));
    return { box, input };
  };

  function toggle(l, r, edit = false) {
    const f = l.fix.row;
    r.open = !r.open || edit;
    r.box.replaceChildren();
    drawText(l, r);
    if (!r.open) return;
    const doubt = f.doubt && !f.edit ? f : f.heardMaybe;
    const pop = node('div', '', 'fixbox');
    const say = [];
    if (f.doubt && !f.edit) say.push(`I heard “${f.heard}”, maybe ${f.likely ? `“${f.likely}”` : 'something else'}. I was not sure.`);
    else say.push(l.fix.heard ? `I heard “${l.fix.heard}”.` : 'I heard nothing here.');
    if (!f.doubt && doubt) say.push(`I was also not sure about “${doubt.heard}”, maybe ${doubt.likely ? `“${doubt.likely}”` : 'something else'}.`);
    pop.append(node('span', say.join(' '), 'say'));
    pop.onkeydown = (e) => { if (e.key === 'Escape') { r.open = false; r.box.replaceChildren(); drawText(l, r); r.text.querySelector('.fix')?.focus(); } };
    r.box.append(pop);
    if (f.doubt && !f.edit) { // a doubt has no change to put back: the field is open at once
      const { box, input } = form(l, r);
      r.box.append(box); setEditable(); input.focus(); input.select();
      return;
    }
    const undoLabel = f.edit ? 'Undo my edit' : 'Put it back';
    pop.append(needsEdit(button(undoLabel, () => (f.edit ? saveLine(l, r, 'DELETE', null, null) : saveLine(l, r, 'PUT', { revert: true }, null)))), needsEdit(button('Change it', () => {
      const { box, input } = form(l, r);
      r.box.replaceChildren(box); setEditable(); input.focus();
    })));
    setEditable();
    pop.querySelector('button')?.focus();
  }

  const draw = (list) => {
    const t0 = performance.now();
    ctx.player.stop();
    model = list;
    rows.clear();
    const frag = document.createDocumentFragment();
    let last = null;
    for (const l of list) {
      const div = node('div', '', 'wline');
      div.dataset.line = l.line;
      const who = node('strong', l.who === last ? '' : l.who, 'spk');
      if (l.who === last) who.setAttribute('aria-hidden', 'true');
      last = l.who;
      const body = node('div', '', 'wbody');
      const r = { div, text: node('div', '', 'wtext'), box: node('div', '', 'wbox'), open: false };
      body.append(r.text, r.box);
      div.append(ctx.player.playButton(l.line, el, $('clipError'), '', 'transcript'), who, body);
      drawText(l, r);
      rows.set(l.line, r);
      frag.append(div);
    }
    $('lines').replaceChildren(frag);
    setEditable();
    find();
    performance.measure('words-draw', { start: t0 }); // the e2e test reads it
  };

  // Find: marks every match (the lines are all in the page; content-visibility keeps far lines cheap) and counts them.
  function find() {
    query = $('find').value.trim().toLowerCase();
    for (const l of model) {
      const r = rows.get(l.line);
      const had = r.text.querySelector('mark');
      if (query ? (l.text.toLowerCase().includes(query) || had) : had) drawText(l, r);
    }
    hits = [...$('lines').querySelectorAll('mark.hit')];
    at = -1;
    $('findCount').textContent = query ? (hits.length ? `${hits.length} ${hits.length === 1 ? 'match' : 'matches'}` : 'No matches') : '';
    $('nextHit').hidden = hits.length === 0;
  }
  $('find').addEventListener('input', find, { signal: ctx.signal });
  $('find').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('nextHit').click(); } }, { signal: ctx.signal });
  $('nextHit').addEventListener('click', () => {
    if (!hits.length) return;
    at = (at + 1) % hits.length;
    hits[at].scrollIntoView({ block: 'center' });
    for (const h of hits) h.classList.toggle('now', h === hits[at]);
  }, { signal: ctx.signal });
  $('nextFix').addEventListener('click', () => {
    const fixes = [...$('lines').querySelectorAll('.fix')];
    nextAt = (nextAt + 1) % fixes.length;
    const next = fixes[nextAt];
    next?.scrollIntoView({ block: 'center' });
    next?.focus({ preventScroll: true });
  }, { signal: ctx.signal });

  let listening = false;
  const update = async (rec) => {
    last = rec;
    if (rec.state !== 'Done') { before.clear(); unshown.clear(); owed = false; } // a run takes the present words
    bar();
    const vm = viewModel(rec);
    const name = contextTranscript(rec)[0];
    el.hidden = !name;
    if (!name) return;
    // Before Done the tab loads when it is opened, so the questions page asks for nothing extra.
    if (!listening) { listening = true; el.parentElement?.addEventListener('shown', () => update(last), { signal: ctx.signal }); }
    if (rec.state !== 'Done' && el.getClientRects().length === 0) return;
    const mine = ++seq;
    // Reserve the space while the first answer is on its way, so a late answer pushes nothing.
    el.classList.toggle('pending', !model.length && key === null);
    let file = null, finished = false;
    try {
      if (vm.showCorrectedDownload) {
        const res = await ctx.get(ctx.url() + '/corrections');
        if (res.ok) file = await res.json();
      }
      const { canEdit, ...same } = file ?? {}; // a change of canEdit must not close an open fix
      const next = `${name}|${JSON.stringify(file && same)}`;
      if (key !== next) {
        const res = await ctx.get(`${ctx.url()}/artifacts/${name}`);
        if (mine !== seq) return;
        if (!res.ok) return;
        const text = await res.text();
        if (mine !== seq) return;
        shownLines = text.replace(/\r\n/g, '\n').split('\n');
        canEditNow = file?.canEdit !== false;
        const items = file && wordItems(text, file);
        list.update(items); // the list keeps an open field by itself
        if (items) {
          const was = openDoubts;
          openDoubts = items.unsure.filter((i) => i.state === 'open' && i.line != null).length;
          finished = was > 0 && openDoubts === 0;
        }
        const open = $('lines').querySelector('.edit-form'); // a refresh must not wipe an open edit
        if (!open) { draw(buildLines(text, file)); key = next; }
      }
      if (file) {
        for (const [line, asked] of unshown) if (mine > asked) unshown.delete(line); // shownLines has it now
        edited = new Set([...correctionRows(file).rows.filter((r) => r.edit), ...doubtRows(file.doubts).filter((d) => d.state === 'fixed')].map((r) => r.line));
      }
    } finally { el.classList.remove('pending'); }
    canEditNow = file?.canEdit !== false;
    const outdated = rec?.state === 'Done' && rec.outputOutdated === true;
    $('correctionNote').hidden = canEditNow && !outdated;
    $('correctionNoteText').textContent = !canEditNow ? 'I am working on this recording. You can edit when I am done.' : outdated ? 'The transcript is updated. The output still has the old text.' : '';
    $('rewrite').hidden = !(canEditNow && outdated);
    setEditable();
    bar();
    if (finished || owed) autoStart(); // the last possible error is handled
    const { rows: fixes, gapsText } = correctionRows(file);
    const doubts = doubtRows(file?.doubts);
    const loose = doubts.filter((d) => d.line == null); // a doubt without a line (old drafts) cannot be shown in the text
    $('looseDoubts').hidden = !loose.length;
    $('looseDoubts').replaceChildren(...loose.map((d) => { const li = node('li', `Heard “${d.heard}”, likely ${d.likely ? `“${d.likely}”` : 'Unclear'}`); li.append(node('span', 'Not fixed', 'mark')); return li; }));
    $('gaps').hidden = !gapsText;
    $('gaps').textContent = gapsText ?? '';
    const some = file !== null;
    $('correctionCount').textContent = some ? correctionSummary(fixes.length, doubts.length) : '';
    $('noCorrections').hidden = !some || fixes.length + doubts.length > 0;
    $('wordsIntro').hidden = !some || fixes.length + doubts.length === 0;
    $('nextFix').hidden = !some || fixes.length + doubts.length === 0;
  };

  $('rewrite').addEventListener('click', () => ctx.$('retry').click(), { signal: ctx.signal }); // same handler and confirm as Retry
  return { el, update, destroy() { closed.disconnect(); leave(false); list.destroy(); } };
};
