// The read view of a finished recording: Copy and Processed, the tabs, the formatted output with its notices, and the side with
// who spoke, the tags and the downloads. Before Done it is flat: the transcript and details parts, no tabs, no output.
// The output view (HTML from the server) goes in through setOutputHtml. Everything else uses textContent.
import { viewModel, htmlOutputView } from '/lib/status.js';
import { voiceLines } from '/lib/speakers.js';
import { setOutputHtml } from '/lib/output-html.js';
import { html, el as node } from '/lib/recording/dom.js';
import { editOutput, postRun } from '/lib/recording/edit-output.js';

const TABS = [['said', 'What was said'], ['words', 'Word for word'], ['details', 'Details']];
const MARKUP = `<div id="read" class="read flat" data-tab="said">
  <div class="read-actions">
    <button id="copyOutput" type="button" hidden>Copy</button>
    <button id="editOutput" type="button" hidden>Edit</button>
    <button id="processed" class="primary" type="button" hidden><span>Processed<span class="more">, next one</span></span></button>
    <span id="copyStatus" class="meta" role="status"></span>
  </div>
  <div class="tabs" role="tablist" aria-label="Recording"></div>
  <div class="read-frame"><div class="read-body">
    <div class="read-main">
      <div id="panel-said" class="panel" role="tabpanel" aria-labelledby="tab-said">
        <p id="outdated" class="notice" role="status" hidden>The output is outdated. <button id="writeAgain" type="button">Write it again</button></p>
        <p id="typeDeleted" class="notice" hidden>Type deleted, the output keeps its text.</p>
        <p id="htmlReason" class="notice" role="status" hidden></p>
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

export const read = (ctx, { onProcessed } = {}) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  let seq = 0, prevState = null, version, last = null, voiceKey = null, voiceSeq = 0, reopenPath = '/speakers/reopen';
  const tabs = TABS.map(([id, label]) => {
    const b = Object.assign(node('button', label, 'tab'), { type: 'button', id: 'tab-' + id });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', 'panel-' + id);
    b.dataset.tab = id;
    return b;
  });
  el.querySelector('.tabs').append(...tabs);
  const pick = (id, focus) => {
    el.dataset.tab = id;
    const stop = tabs.find((b) => b.dataset.tab === id) ?? tabs.find((b) => !b.hidden); // no tab chosen: the keyboard still reaches the bar
    for (const b of tabs) { b.setAttribute('aria-selected', String(b.dataset.tab === id)); b.tabIndex = b === stop ? 0 : -1; if (focus && b.dataset.tab === id) b.focus(); }
    el.querySelector('#panel-' + id)?.dispatchEvent(new Event('shown'));
  };
  tabs.forEach((b) => {
    b.addEventListener('click', () => pick(b.dataset.tab), { signal });
    b.addEventListener('keydown', (e) => {
      const shown = tabs.filter((t) => !t.hidden), k = shown.indexOf(b);
      const to = { ArrowRight: k + 1, ArrowLeft: k - 1, Home: 0, End: shown.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      pick(shown[(to + shown.length) % shown.length].dataset.tab, true);
    }, { signal });
  });
  pick('said');
  const editor = editOutput(ctx, {
    editButton: $('editOutput'),
    reload: () => loadOutput(),
    shown: (open) => { el.classList.toggle('editing', open); if (open) pick('said'); },
  });
  $('outputText').before(editor.el);

  // A slow answer for an earlier load never replaces a later one.
  const loadOutput = async () => {
    const mine = ++seq;
    const res = await ctx.get(`${ctx.url()}/output-view`, { cache: 'no-store' }).catch(() => null);
    const text = res?.ok ? await res.text().catch(() => null) : null;
    if (mine !== seq) return;
    if (text !== null) setOutputHtml($('outputText'), text);
    else $('outputText').textContent = res?.status === 404 ? 'This recording has no output.' : 'I could not read this output. Try again.';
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
    // Before Done no tab is open until the owner chooses one: the questions and the status stay the first thing.
    if (early && el.dataset.tab === 'said') pick('none');
    if (done && el.dataset.tab === 'none') pick('said');
    $('copyOutput').hidden = !vm.showOutput;
    $('processed').hidden = !(done && onProcessed);
    $('copyStatus').textContent = '';
    $('outdated').hidden = !(done && r.outputOutdated);
    $('typeDeleted').hidden = !(done && r.typeDeleted);
    const page = htmlOutputView(r);
    $('htmlReason').hidden = !page.reason;
    $('htmlReason').textContent = page.reason ?? '';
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
    let output; // the first show waits for it a moment, so the view appears in one step
    if (entered) { if (vm.showOutput) output = loadOutput(); else $('outputText').textContent = 'This recording has no output.'; }
    else if (changed && vm.showOutput) loadOutput();
    const voices = done ? `${r.namedTranscript}|${(r.attendees ?? []).join('\n')}` : null;
    if (entered || voices !== voiceKey) {
      voiceKey = voices;
      const mine = ++voiceSeq;
      if (done) loadVoices(r, mine); else $('speakerRows').replaceChildren();
    }
    $('whoSpoke').hidden = !done || ($('speakerRows').childElementCount === 0 && $('reopenSpeakers').hidden);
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
  $('processed').addEventListener('click', () => onProcessed(), { signal });
  $('writeAgain').addEventListener('click', () => ctx.$('retry').click(), { signal }); // same handler and confirm as Retry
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
    el, update, destroy() {},
    text: editor,
    dirty: editor.dirty,
    showDetails: () => pick('details'),
    slot: { words: $('panel-words'), details: $('panel-details'), side: el.querySelector('.read-side') },
  };
};
