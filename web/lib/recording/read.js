// The read view of a finished recording: the actions of the title row, the tabs, the notices and the formatted output, and the
// side with who spoke, the tags and the downloads. Before Done it is flat: the transcript and details parts, no tabs, no output.
// The output view (HTML from the server) goes in through setOutputHtml. Everything else uses textContent.
import { viewModel, htmlOutputView, stageOf } from '/lib/status.js';
import { voiceLines } from '/lib/speakers.js';
import { setOutputHtml } from '/lib/output-html.js';
import { html, el as node } from '/lib/recording/dom.js';
import { editOutput, postRun } from '/lib/recording/edit-output.js';
import { inboxButton } from '/lib/recording/inbox.js';

const TABS = [['said', 'What was said'], ['words', 'Word for word'], ['details', 'Details']];
const NOTICES = { // by action name: [id of the notice, id of its button]
  transcribe: ['languageChanged', 'transcribeAgain'],
  write: ['outdated', 'writeAgain'],
  details: ['typeDeleted', 'chooseType'],
  revert: ['editedMark', 'backToTatl'],
  web: ['htmlReason', 'htmlAgain'],
};

/** Why the text of a finished recording is not the last word: [{ mood, text, action: { name, label } }]. Pure. */
export const readNotices = (record) => {
  if (record.state !== 'Done') return [];
  const out = [];
  const add = (mood, text, name, label) => out.push({ mood, text, action: { name, label } });
  const output = record.artifacts?.output === true;
  if (record.transcriptOutdated) add('ask', 'The language changed.', 'transcribe', 'Transcribe again');
  else if (record.artifacts?.output === false) add('ask', 'This recording has no text yet.', 'write', 'Write it');
  else if (record.outputOutdated) add('ask', 'The text is older than your last change.', 'write', 'Write it again');
  if (record.typeDeleted) add('rest', 'The type of this text is deleted. The text stays as it is.', 'details', 'Choose a type');
  if (output && record.outputEdited) add('rest', 'Edited by you.', 'revert', 'Back to Tatl’s version');
  const page = htmlOutputView(record);
  if (page.reason) add('trouble', page.reason, 'web', 'Try again');
  return out;
};

const NOTICE = ([id, button]) => `<p id="${id}" class="notice" hidden><span></span> <button id="${button}" class="btn text" type="button"></button></p>`;
const glyphed = (glyph, text) => `<span class="glyph g-${glyph}" aria-hidden="true"></span>${text}`;
const DONE_BUTTON = {
  false: glyphed('check', '<span>Processed<span class="more">, next one</span></span>'),
  true: glyphed('undo', '<span>Back to open</span>'),
};
const PHONE = '(max-width: 700px)'; // the same as in css/read.css
const MARKUP = `<div id="read" class="read flat" data-tab="said">
  <div class="read-actions">
    <button id="copyOutput" type="button" hidden>${glyphed('copy', 'Copy')}</button>
    <button id="editOutput" type="button" hidden>${glyphed('edit', 'Edit')}</button>
    <button id="processed" class="primary" type="button" hidden></button>
    <span id="copyStatus" class="meta" role="status"></span>
  </div>
  <div class="tabs" role="tablist" aria-label="Recording"></div>
  <div class="read-frame"><div class="read-body">
    <div class="read-main">
      <div id="panel-said" class="panel" role="tabpanel" aria-labelledby="tab-said">
        <div class="notices" role="status">${Object.values(NOTICES).map(NOTICE).join('')}</div>
        <div id="outputText" class="output-text"></div>
      </div>
      <div id="panel-words" class="panel" role="tabpanel" aria-labelledby="tab-words"></div>
      <div id="panel-details" class="panel" role="tabpanel" aria-labelledby="tab-details"></div>
    </div>
    <aside class="read-side" aria-label="Beside the text">
      <section id="whoSpoke" class="side-block" hidden>
        <h2>Who spoke</h2>
        <ul id="speakerRows"></ul>
        <p id="speakerStatus" class="meta" role="status"></p>
        <button id="reopenSpeakers" class="quiet" type="button" hidden>Change who is who</button>
      </section>
      <section id="tagBlock" class="side-block" hidden><h2>Tags</h2><ul id="tagList" class="chips"></ul></section>
    </aside>
  </div></div>
</div>`;

const COUNTER_HEADS = ['', '#', 'no', 'no.', 'nr', 'nr.'];
const textOf = (cell) => cell.textContent.trim();

/**
 * How a table of the output reads as blocks on a phone, or null when it must stay a table. Pure. Only a plain table fits:
 * one head row (in THEAD, or a first row of TH only), as many cells in each row, no merged cell, no other TH, and at least
 * three columns besides the counter. The plan is { head, rows: [{ row, cells: [{ cell, kind, label }] }] }, with kind
 * 'lead' (the longest cell), 'key' (the first of the others), 'rest', 'number' (of the counter column) or 'empty'.
 */
export const stackable = (table) => {
  const all = [...table.rows];
  const inHead = all.filter((row) => row.parentElement.tagName === 'THEAD');
  const head = inHead[0] ?? all[0];
  if (inHead.length > 1 || !head) return null;
  if (!inHead.length && ![...head.cells].every((c) => c.tagName === 'TH')) return null;
  const body = all.filter((row) => row !== head);
  if (!body.length || body.some((row) => row.cells.length !== head.cells.length)) return null;
  if (all.some((row) => [...row.cells].some((c) => c.hasAttribute('colspan') || c.hasAttribute('rowspan')))) return null;
  if (body.some((row) => [...row.cells].some((c) => c.tagName === 'TH'))) return null;
  const names = [...head.cells].map(textOf);
  const counter = names.map((name, i) => COUNTER_HEADS.includes(name.toLowerCase()) && body.every((row) => /^\d+\.?$/.test(textOf(row.cells[i]))));
  if (counter.filter((c) => !c).length < 3) return null;
  return {
    head,
    rows: body.map((row) => {
      const cells = [...row.cells].map((cell, i) => ({ cell, kind: counter[i] ? 'number' : textOf(cell) ? 'rest' : 'empty', label: '' }));
      const full = cells.filter((c) => c.kind === 'rest');
      const lead = full.reduce((best, c) => (!best || textOf(c.cell).length > textOf(best.cell).length ? c : best), null);
      if (lead) lead.kind = 'lead';
      const key = full.find((c) => c !== lead);
      if (key) key.kind = 'key';
      // The head row is out of sight on a phone: a cell says its column. A lead of words speaks for itself, a figure does not.
      cells.forEach((c, i) => { if (full.includes(c) && (c !== lead || !/\p{L}/u.test(textOf(c.cell)))) c.label = names[i]; });
      return { row, cells };
    }),
  };
};

/**
 * Marks the tables that stackable() takes, for css/read.css on a phone; another table is left as it is. The HTML is the
 * model's: only classes are added, the column name of a cell (data-label), and the roles, so that a screen reader still
 * hears a table when CSS changes its display.
 */
const markTables = (root) => {
  for (const table of root.querySelectorAll('table')) {
    const plan = stackable(table);
    if (!plan) continue;
    const role = (list, name) => { for (const e of list) e.setAttribute('role', name); };
    table.classList.add('stacks');
    role([table], 'table');
    role(table.querySelectorAll('thead, tbody'), 'rowgroup');
    role(table.rows, 'row');
    role(plan.head.cells, 'columnheader');
    plan.head.classList.add('row-head');
    for (const { cells } of plan.rows) {
      for (const { cell, kind, label } of cells) {
        role([cell], 'cell');
        if (kind !== 'rest') cell.classList.add('cell-' + kind);
        if (label) cell.dataset.label = label;
      }
    }
  }
};

export const read = (ctx, { onProcessed, actionsHost, barNodes, typing } = {}) => {
  const el = html(MARKUP);
  const actions = el.querySelector('.read-actions');
  const moved = new Map(); // the host's title row takes the actions: they are no longer under el
  const $ = (id) => moved.get(id) ?? el.querySelector('#' + id);
  if (actionsHost) {
    for (const e of actions.querySelectorAll('[id]')) moved.set(e.id, e);
    actionsHost.replaceChildren(actions);
  }
  const { signal } = ctx;
  const phone = matchMedia(PHONE);
  // Copy, Edit and Processed belong to What was said; the other tabs bring their own actions.
  // While the field is open, Save and Cancel take the place of those actions.
  const place = () => {
    const tab = el.dataset.tab, editing = el.classList.contains('editing');
    // While a recording waits for its type, the bottom of the page has the bar with Start.
    const open = phone.matches && last?.state !== 'AwaitingType' && (editing || !el.classList.contains('flat'));
    const nodes = !open ? [] : tab !== 'said' ? [barNodes?.[tab]?.()] : editing ? [editor.acts] : [editor.acts, actions];
    ctx.bar(nodes.filter(Boolean));
  };
  phone.addEventListener('change', () => place(), { signal });
  let seq = 0, prevState = null, version, last = null, voiceKey = null, voiceSeq = 0, reopenPath = '/speakers/reopen';
  let opened = false; // Word for word was opened by the work, not by the owner
  let kept = false; // Details was picked by the work, because the owner was typing there
  const tabs = TABS.map(([id, label]) => {
    const b = Object.assign(node('button', label, 'tab'), { type: 'button', id: 'tab-' + id });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', 'panel-' + id);
    b.dataset.tab = id;
    return b;
  });
  el.querySelector('.tabs').append(...tabs);
  const pick = (id, focus) => {
    kept = false; // each pick replaces the automatic one
    el.dataset.tab = id;
    const stop = tabs.find((b) => b.dataset.tab === id) ?? tabs.find((b) => !b.hidden); // no tab chosen: the keyboard still reaches the bar
    for (const b of tabs) { b.setAttribute('aria-selected', String(b.dataset.tab === id)); b.tabIndex = b === stop ? 0 : -1; if (focus && b.dataset.tab === id) b.focus(); }
    syncActions();
    el.querySelector('#panel-' + id)?.dispatchEvent(new Event('shown'));
    place();
  };
  tabs.forEach((b) => {
    b.addEventListener('click', () => { opened = false; pick(b.dataset.tab); }, { signal });
    b.addEventListener('keydown', (e) => {
      const shown = tabs.filter((t) => !t.hidden), k = shown.indexOf(b);
      const to = { ArrowRight: k + 1, ArrowLeft: k - 1, Home: 0, End: shown.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      opened = false;
      pick(shown[(to + shown.length) % shown.length].dataset.tab, true);
    }, { signal });
  });
  el.dataset.tab = 'said';
  const syncActions = () => { actions.hidden = el.classList.contains('flat') || el.classList.contains('editing') || el.dataset.tab !== 'said'; };
  syncActions();
  let notices = [];
  const editor = editOutput(ctx, {
    editButton: $('editOutput'),
    drawn: $('outputText'),
    reload: () => loadOutput(),
    shown: (open) => { el.classList.toggle('editing', open); syncActions(); if (open) pick('said'); else place(); },
    marked: (on) => { $('editedMark').hidden = !on || !notices.some((n) => n.action.name === 'revert'); },
  });
  // Only a shown notice holds words, so a hidden one is never read or found.
  const drawNotices = () => {
    for (const [name, [id, button]] of Object.entries(NOTICES)) {
      const found = name === 'web' && ctx.pageRefused ? undefined : notices.find((n) => n.action.name === name), box = $(id);
      const text = box.firstElementChild, label = found?.action.label ?? '';
      box.hidden = !found;
      if (found) box.dataset.mood = found.mood;
      if (text.textContent !== (found?.text ?? '')) text.textContent = found?.text ?? '';
      if ($(button).textContent !== label) $(button).textContent = label;
    }
  };
  // Save to OneDrive stands beside Edit when OneDrive is connected, else the line of an earlier save stands beside the
  // text. The connection is asked for once, and again after a failed answer.
  let inbox = null, asking = false;
  const offerInbox = async () => {
    if (inbox || asking || last?.state !== 'Done' || !('inbox' in last)) return;
    asking = true;
    const res = await ctx.get('/api/settings/onedrive').catch(() => null);
    const found = res?.ok ? await res.json().catch(() => null) : null;
    asking = false;
    if (!found?.available) return;
    inbox = inboxButton(last, found);
    if (found.connected) $('editOutput').after(inbox.element);
    else el.querySelector('.read-side').append(inbox.element);
  };
  addEventListener('online', offerInbox, { signal });
  $('outputText').before(editor.el);
  actions.after(editor.acts);
  pick('said');

  const draw = (text) => { setOutputHtml($('outputText'), text); markTables($('outputText')); };

  // A slow answer for an earlier load never replaces a later one.
  const loadOutput = async () => {
    const mine = ++seq;
    if (ctx.readyText != null) return draw(ctx.readyText); // in the page at once
    const res = await ctx.get(`${ctx.url()}/output-view`, { cache: 'no-store' }).catch(() => null);
    const text = res?.ok ? await res.text().catch(() => null) : null;
    if (mine !== seq) return;
    if (text !== null) draw(text);
    else $('outputText').textContent = res?.status === 404 ? 'This recording has no text yet.' : 'I could not read this text. Try again.';
  };

  const loadVoices = async (r, mine) => {
    const rows = $('speakerRows');
    rows.replaceChildren();
    $('whoSpoke').classList.remove('no-clips');
    const res = r.namedTranscript ? await ctx.get(ctx.url() + '/artifacts/transcript.named.txt').catch(() => null) : null;
    const text = res?.ok ? await res.text().catch(() => '') : '';
    if (mine !== voiceSeq) return;
    const lines = voiceLines(text, r.attendees ?? []);
    const named = (r.attendees ?? []).filter((n) => text.includes(n + ': ')); // one row per speaker that the named transcript holds
    rows.replaceChildren(...named.map((name) => {
      const li = node('li', '', 'speaker-row');
      if (name in lines) li.append(ctx.player.playButton(lines[name], $('whoSpoke'), $('speakerStatus'), name, 'transcript'));
      li.append(node('span', name));
      return li;
    }));
    $('whoSpoke').hidden = !named.length && $('reopenSpeakers').hidden;
  };

  const update = (r) => {
    const vm = viewModel(r);
    const done = r.state === 'Done';
    // Before Done the tab shows as soon as a transcript exists; the output tab waits for Done.
    last = r;
    // An open field keeps its place when another run starts: the owner can still copy the text.
    const early = !done && r.artifacts?.raw === true && !editor.open();
    el.classList.toggle('flat', !done && !early && !editor.open());
    el.classList.toggle('early', early);
    tabs[0].hidden = early;
    // While the work runs, Word for word stands under the stage. Otherwise no tab is open before Done until the owner
    // chooses one: the questions and the status stay the first thing.
    const working = stageOf(r) !== null;
    if (early && el.dataset.tab === 'said') pick('none');
    // A person who types in the form keeps it when the transcript arrives.
    if (early && working && el.dataset.tab === 'none') { const stays = typing?.(); opened = !stays; pick(stays ? 'details' : 'words'); kept = Boolean(stays); }
    else if (opened && !working) { opened = false; if (el.dataset.tab === 'words') pick('none'); }
    if (kept && !working && !typing?.()) pick('none');
    if (done && el.dataset.tab === 'none') pick('said');
    $('copyOutput').hidden = !vm.showOutput;
    $('processed').hidden = !(done && onProcessed);
    const processed = String(Boolean(r.processedAt));
    if ($('processed').dataset.processed !== processed) {
      $('processed').dataset.processed = processed;
      $('processed').innerHTML = DONE_BUTTON[processed];
      $('processed').classList.toggle('primary', processed === 'false');
    }
    $('copyStatus').textContent = '';
    notices = readNotices(r);
    drawNotices();
    syncActions();
    $('reopenSpeakers').hidden = !(done && (r.speakersDone || r.speakersCanStart));
    // Never asked before: the first press starts the step. After an earlier run the text stays "Change who is who".
    reopenPath = r.speakersDone ? '/speakers/reopen' : '/speakers/start';
    $('reopenSpeakers').textContent = r.speakersDone ? 'Change who is who' : 'Match speakers';
    $('tagBlock').hidden = !r.tags?.length;
    $('tagList').replaceChildren(...(r.tags ?? []).map((t) => node('li', t, 'chip')));
    // The form is what the owner has to fill in. Only on entry: a poll leaves the owner's own tab choice.
    if (r.state === 'AwaitingDetails' && prevState !== r.state) pick('details');
    // The output and the voices are read again when the recording becomes Done (also after a new run), not at every poll.
    const entered = done && prevState !== 'Done';
    const changed = done && !entered && r.outputVersion !== version; // saved, reverted or saved on another device
    if (done) version = r.outputVersion;
    prevState = r.state;
    editor.update(r);
    inbox?.update(r);
    offerInbox();
    let output; // the first show waits for it a moment, so the view appears in one step
    if (entered) { if (vm.showOutput) output = loadOutput(); else $('outputText').replaceChildren(); } // the notice says it
    else if (changed && vm.showOutput) loadOutput();
    const voices = done ? `${r.namedTranscript}|${(r.attendees ?? []).join('\n')}` : null;
    if (entered || voices !== voiceKey) {
      voiceKey = voices;
      const mine = ++voiceSeq;
      if (done) loadVoices(r, mine); else $('speakerRows').replaceChildren();
    }
    $('whoSpoke').hidden = !done || ($('speakerRows').childElementCount === 0 && $('reopenSpeakers').hidden);
    place();
    return output;
  };

  $('copyOutput').addEventListener('click', async () => {
    try {
      const res = await ctx.fetch(ctx.url() + '/artifacts/output.md');
      if (!res.ok) throw new Error();
      await navigator.clipboard.writeText(await res.text());
      $('copyStatus').textContent = 'Copied.';
    } catch {
      $('copyStatus').textContent = 'Copy failed. Use the download.';
    }
  }, { signal });
  $('processed').addEventListener('click', async () => {
    $('processed').disabled = true;
    try {
      const message = await onProcessed(!last?.processedAt);
      if (message && !signal.aborted) $('copyStatus').textContent = message;
    } finally {
      $('processed').disabled = false;
    }
  }, { signal });
  // Same handler and confirm as Retry, which the hidden status card holds.
  for (const id of ['writeAgain', 'transcribeAgain']) $(id).addEventListener('click', () => ctx.$('retry').click(), { signal });
  $('chooseType').addEventListener('click', () => pick('details', true), { signal });
  $('backToTatl').addEventListener('click', () => editor.back($('backToTatl')), { signal });
  $('htmlAgain').addEventListener('click', () => ctx.$('makeHtml').click(), { signal });
  $('reopenSpeakers').addEventListener('click', async () => {
    $('reopenSpeakers').disabled = true;
    try {
      const res = await postRun((query) => ctx.fetch(ctx.url() + reopenPath + query, { method: 'POST' }), last?.outputEdited === true || editor.dirty());
      if (!res) return;
      ctx.toast(res.ok ? '' : `${$('reopenSpeakers').textContent} failed.`);
      if (res.ok) { editor.discard(); await ctx.poll(); }
    } finally {
      $('reopenSpeakers').disabled = false;
    }
  }, { signal });

  return {
    el, update,
    destroy() { actions.remove(); editor.acts.remove(); },
    // The number of open doubts, on the Word for word tab.
    doubts(n) {
      const tab = tabs[1];
      tab.querySelector('.count')?.remove();
      if (n) tab.append(' ', node('span', String(n), 'count'));
    },
    text: editor,
    dirty: editor.dirty,
    showDetails: () => pick('details'),
    slot: { words: $('panel-words'), details: $('panel-details'), side: el.querySelector('.read-side') },
  };
};
