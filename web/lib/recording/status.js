// The status card. While the work runs it is a stage without a frame: the five steps as one line, the fairy on the present one and
// her line. AwaitingType has the type picker. With questions there is no card: the questions are the page. A failed or paused recording shows one notice: what is wrong, what is safe and the
// button that helps. When the recording gets ready while it is open, the card ends the work with a short show (showReady).
import { viewModel, stageOf, needsYou, STEP_NAMES, LEAVE } from '/lib/status.js';
import { typeChoices } from '/lib/recording-form.js';
import { light } from '/lib/light-boot.js';
import { html } from '/lib/recording/dom.js';
import { postRun, REPLACE } from '/lib/recording/edit-output.js';
import { writing } from '/lib/recording/writing.js';

const REST_MS = 20000; // without news for this long, her light rests
const TOLD_MS = 4000, FOLD_MS = 700; // how long she stays at the title, and how long the stage takes to fold
const SKIPS = ['pointerdown', 'keydown', 'wheel', 'touchmove']; // and a scroll: see showReady
// The answers belong to one final version. A retry of it goes from a halt through Queued back to Finalizing.
const KEEPS_ANSWERS = ['AwaitingAnswers', 'Finalizing', 'Queued', 'Failed', 'BlockedAuth', 'BlockedQuota'];

// The first line of the instructions of a type, without the Markdown marks.
const firstLine = (text) => (text ?? '').split('\n').map((l) => l.replace(/\*\*|__|`|^\s*(#+|>|[-*])\s+/g, '').trim()).find(Boolean) ?? '';

const MARKUP = `<section id="pipeline" class="card status" tabindex="-1">
  <span class="ask-seat" aria-hidden="true" hidden><span id="askSeat" class="perch" data-perch></span></span>
  <div id="line" class="line" hidden>
    <div class="line-room" aria-hidden="true">${STEP_NAMES.map((_, i) => `<span class="step-seat at${i + 1}"><span class="perch" data-perch></span></span>`).join('')}</div>
    <ol id="steps" class="steps" role="list" aria-label="">${STEP_NAMES.map((n) => `<li><span class="bar"><i></i></span><span class="label">${n}</span></li>`).join('')}</ol>
    <p id="stepNow" class="step-now" aria-hidden="true"></p>
  </div>
  <div class="say"><p id="stateRow" class="status-label"><strong id="state"></strong></p><p class="tattle" id="tattle"></p><h2 id="askTitle" hidden>What should I write?</h2><p class="leave" id="leave" hidden></p></div>
  <p id="upload" class="wide" hidden><progress id="progress" class="vh" aria-label="Upload progress" max="100" value="0"></progress> <span id="uploadText">Uploading</span></p>
  <div id="startRow" class="wide" hidden>
    <div id="startTypes" class="type-rows" role="radiogroup" aria-labelledby="askTitle"></div>
    <button id="typesAgain" class="tonal" type="button" hidden>Try again</button>
    <a class="btn quiet" href="/settings.html#types">Change the types</a>
  </div>
  <div id="notice" class="wide halt" role="status" hidden>
    <span class="halt-seat" aria-hidden="true"><span id="haltSeat" class="perch" data-perch></span></span>
    <div class="halt-text">
      <h2 id="haltTitle"></h2><p id="haltLine" class="voice" hidden></p><p id="reasonText"></p>
      <div id="haltActions" class="halt-row"></div>
      <ul id="haltNotes" class="halt-notes"></ul>
    </div>
  </div>
  <div id="cardActions" class="wide actions"><button id="retry" type="button" hidden>Try again</button><button id="accept" type="button" hidden>Accept it as it is</button></div>
</section>`;

// The bar of the choice stands apart: the view puts it at its end, so it stays in sight.
const BAR = `<div class="view-bar start-bar" hidden><span id="startSays"></span><span class="start-seat" aria-hidden="true"><span id="goSeat" class="perch" data-perch></span></span><button id="start" class="tonal" type="button" disabled>Start</button></div>`;

export const status = (ctx) => {
  const el = html(MARKUP), bar = html(BAR);
  const $ = (id) => el.querySelector('#' + id) ?? bar.querySelector('#' + id);
  // Held by reference: a button moves between the card and the notice.
  const retry = $('retry'), accept = $('accept');
  const way = (id, href, text) => Object.assign(document.createElement('a'), { id, className: 'btn', href, textContent: text });
  const settings = way('reasonAction', '/settings.html', 'Open Settings');
  const add = way('addAgain', '/add.html', 'Add recordings');
  // A screen reader hears the start, each change of step and the end: not the percentage and not her line.
  const say = Object.assign(document.createElement('p'), { id: 'stageSay', className: 'vh' });
  say.setAttribute('role', 'status');
  const spots = [...el.querySelectorAll('.step-seat .perch')];
  let shownNotice = '', seated = null, seatedMood = '', asked = 0;
  let stand = null, pen = null; // stand: her place on the stage; pen: her place in the picture of the text
  const { signal } = ctx;
  let chosen = '', retryConfirm, ownVersion = false, prevState, news = '', heard = 0, quiet;

  // One fairy per page (lib/light.js): she sits on the present step, at the type picker or in the notice. Only a change asks for her.
  const sit = (spot, mood = 'rest', size) => {
    const next = spot ? mood : '';
    if (spot === seated && next === seatedMood) return;
    seated = spot;
    seatedMood = next;
    const ticket = ++asked;
    light.then(({ seat }) => {
      // The release of destroy() runs after the view's signal aborted.
      if (asked === ticket && (!spot || !signal.aborted)) seat(spot, mood, { size });
    });
  };
  // While the picture of the text moves she is in it; else on the present step.
  const onStage = () => {
    if (pen) sit(pen, 'think', 40);
    else if (stand) sit(stand.spot, stand.mood, 88);
  };
  const under = writing(ctx, (spot) => { pen = spot; onStage(); });

  const tell = (text) => { if (say.textContent !== text) say.textContent = text; };

  // The recording got ready while it is open: the five steps turn mint and fold away, so the text comes up to its place, and she
  // says "All told." beside the title. Any input of the owner ends it at once. ctx.head: the title and the line under it, of the host.
  let endShow = null;
  const showReady = () => {
    const { title, meta } = ctx.head ?? {};
    const input = new AbortController(), timers = [];
    let spot, line, frame;
    const end = () => {
      if (endShow !== end) return;
      endShow = null;
      input.abort();
      cancelAnimationFrame(frame);
      timers.forEach((t) => clearTimeout(t));
      spot?.remove(); // without her seat the moment ends: she goes home
      line?.remove();
      meta?.classList.remove('telling');
      el.classList.remove('told');
      el.hidden = true;
    };
    endShow = end;
    const on = { capture: true, passive: true, signal: input.signal };
    for (const type of SKIPS) addEventListener(type, end, on);
    // A new layout can move the scroll position by itself: a scroll counts after the last one is drawn, so after the fold.
    const watchScroll = () => { frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => addEventListener('scroll', end, on)); }); };

    const folds = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (folds) {
      $('line').hidden = false;
      el.dataset.mood = 'done';
      el.classList.add('told');
      el.hidden = false;
      for (const li of $('steps').children) li.className = 'past';
      timers.push(ctx.later(() => { el.hidden = true; watchScroll(); }, FOLD_MS));
    } else watchScroll();
    timers.push(ctx.later(end, TOLD_MS));
    if (!title || !meta) return;

    line = Object.assign(document.createElement('span'), { className: 'told-say', textContent: 'All told.' });
    line.setAttribute('aria-hidden', 'true'); // the live region says it
    meta.classList.add('telling');
    meta.append(line);
    spot = html('<span class="told-perch" aria-hidden="true"><span class="perch" data-perch></span></span>');
    title.append(spot);
    const seat = spot.firstElementChild;
    // A title that fills its line leaves her no room: then she sits at the end of her own words.
    if (seat.getBoundingClientRect().right > title.getBoundingClientRect().right) line.append(spot);
    light.then(({ moment }) => { if (endShow === end) moment(seat, 'done', TOLD_MS, { size: 40 }); });
  };

  const drawStage = (stage, state) => {
    $('line').hidden = !stage;
    $('stateRow').classList.toggle('vh', !!stage || state === 'AwaitingType'); // the line names the step, or she asks: the label is for reading
    el.classList.toggle('work', !!stage);
    clearTimeout(quiet);
    if (!stage) { news = ''; stand = null; delete el.dataset.mood; return; }
    el.dataset.mood = stage.mood;
    const i = stage.step - 1;
    $('steps').setAttribute('aria-label', `Step ${stage.step} of ${stage.of}, ${stage.name}`);
    [...$('steps').children].forEach((li, n) => {
      li.className = n < i ? 'past' : n === i ? 'now' : '';
      li.style.setProperty('--part', n === i && stage.percent !== null ? String(stage.percent / 100) : '1');
    });
    $('stepNow').textContent = `${stage.step} of ${stage.of} \u00b7 ${stage.name}`;
    tell(`Step ${stage.step} of ${stage.of}: ${stage.name}`);
    // News is a new state or more of the upload. A poll with the same answer is none.
    const next = `${state} ${stage.percent}`;
    const at = (mood) => { stand = { spot: spots[i], mood }; onStage(); };
    if (next !== news) { news = next; heard = performance.now(); }
    const left = REST_MS - (performance.now() - heard);
    if (left <= 0) return at('rest');
    at(stage.mood);
    quiet = setTimeout(at, left, 'rest');
  };
  // The notice is a live region: it is written only when its words or buttons change, so a poll says nothing again.
  const drawNotice = (vm, r) => {
    const n = vm.notice;
    const next = n ? JSON.stringify([r.state, vm.reason, n, vm.retryLabel]) : '';
    if (next === shownNotice) return;
    shownNotice = next;
    if (!n) {
      $('cardActions').append(retry, accept);
      retry.className = accept.className = '';
      settings.remove();
      add.remove();
      return;
    }
    $('notice').dataset.mood = n.mood;
    $('haltTitle').textContent = vm.reason.title;
    $('haltLine').textContent = vm.reason.line ?? '';
    $('haltLine').hidden = !vm.reason.line;
    $('reasonText').textContent = vm.reason.text;
    // The button that helps is filled and comes first.
    const offered = { settings: vm.reason.action && settings, add: (vm.reason.lost || vm.reason.newUpload) && add, accept: vm.showAccept && accept, retry: vm.showRetry && retry };
    for (const [name, button] of Object.entries({ settings, add, accept, retry })) {
      button.className = (button.tagName === 'A' ? 'btn ' : '') + (name === n.primary ? 'primary' : 'tonal');
      if (!offered[name]) button.remove();
    }
    const first = offered[n.primary];
    $('haltActions').replaceChildren(...new Set([first, ...Object.values(offered)].filter(Boolean)));
    const notes = [n.safe && 'Your recording is safe.', n.far && `I got as far as ${n.far}.`].filter(Boolean);
    $('haltNotes').replaceChildren(...notes.map((textContent) => Object.assign(document.createElement('li'), { textContent })));
  };

  // A failed load is null: an owner who has types is not told to make one.
  const loadTypes = () => ctx.get('/api/types').then((res) => (res.ok ? res.json() : null)).catch(() => null).then((types) => {
    const options = typeChoices(types ?? []).options.slice(1);
    $('startTypes').replaceChildren(...options.map((o) => {
      const row = html('<button type="button" class="type-row" role="radio" aria-checked="false"><span class="pick-tick" aria-hidden="true"></span><span class="type-text"><span class="type-name"></span><span class="type-first"></span></span></button>');
      row.dataset.id = o.value;
      row.querySelector('.type-name').textContent = o.text;
      row.querySelector('.type-first').textContent = firstLine(types.find((t) => t.id === o.value).instructions);
      return row;
    }));
    choose(options.length === 1 ? options[0].value : ''); // one type is chosen already
    $('typesAgain').hidden = !!types;
    if (!options.length) $('startSays').textContent = types ? 'There is no type yet. Make one first.' : 'I could not load the types.';
  });

  const update = (r) => {
    const vm = viewModel(r);
    const stage = stageOf(r);
    $('state').textContent = vm.label;
    const halted = !!vm.notice;
    const needs = needsYou(r.state);
    const big = !halted && (vm.tone === 'work' || r.state === 'AwaitingType');
    const questioned = r.state === 'AwaitingAnswers'; // only the live region says the state
    el.hidden = questioned || r.state === 'Done' || r.state === 'AwaitingSpeakers'; // the text, the voices or the questions are the page: no card above them
    el.className = `card status tone-${vm.tone}` + (r.state === 'AwaitingType' ? ' asking' : '') + (big ? ' big' : '') + (vm.busy ? ' is-busy' : '') + (r.state.startsWith('Blocked') ? ' is-blocked' : '') + (halted ? ' halted' : '') + (needs ? ' needs-you' : '');
    $('tattle').textContent = halted ? '' : stage?.line ?? vm.tattle; // the notice has its own words
    $('tattle').hidden = halted;
    $('leave').textContent = LEAVE;
    $('leave').hidden = !stage;
    $('upload').hidden = true; // only an upload of this device has a number: uploading()
    // Ready while it is open: a first look at a finished recording is a still page. So is a text that could not be read first.
    const done = r.state === 'Done' && !!prevState && prevState !== 'Done';
    const ready = done && ctx.readyText != null;
    if (r.state !== 'Done') endShow?.();
    // The end, and each later change. The notice speaks for itself.
    if (!stage) tell(halted ? '' : ready ? 'Done. The text is ready.' : questioned ? vm.label : prevState && prevState !== r.state ? vm.label : say.textContent);
    prevState = r.state;
    drawStage(stage, r.state);
    if (!KEEPS_ANSWERS.includes(r.state)) ctx.answers = [];
    under.update(r, ctx.answers);
    retry.hidden = !vm.showRetry;
    if (retry.textContent !== vm.retryLabel) retry.textContent = vm.retryLabel; // it can stand in the live region
    retryConfirm = vm.retryConfirm;
    ownVersion = r.outputEdited === true;
    accept.hidden = !vm.showAccept;
    $('notice').hidden = !halted;
    drawNotice(vm, r);
    $('startRow').hidden = bar.hidden = r.state !== 'AwaitingType';
    const asks = r.state === 'AwaitingType';
    el.querySelector('.ask-seat').hidden = $('askTitle').hidden = !asks;
    if (halted) sit($('haltSeat'), vm.notice.mood, 56);
    else if (asks) sitAsking();
    else if (r.state === 'AwaitingDetails') { asked++; seated = null; seatedMood = ''; } // the details seat her
    else if (!stage) sit(null);
    // After sit(null): her home is what waits for the end of the moment.
    if (ready) showReady();
    if (!$('startRow').hidden && !$('startTypes').children.length) {
      loadTypes();
    }
  };

  // The run writes the text again: with an own version, or typed text in the field, the owner says yes first.
  const post = async (button, path, failed) => {
    button.disabled = true;
    try {
      const res = await postRun((query) => ctx.fetch(ctx.url() + path + query, { method: 'POST' }), ownVersion || ctx.text.dirty());
      if (!res) return;
      ctx.toast(res.ok ? '' : failed);
      if (res.ok) { ctx.text.discard(); await ctx.poll(); }
    } finally {
      button.disabled = false;
    }
  };
  // She waits at the question, then at Start.
  const sitAsking = () => sit($(chosen ? 'goSeat' : 'askSeat'), 'ask', 40);
  const choose = (typeId) => {
    chosen = typeId;
    const rows = [...$('startTypes').children];
    for (const row of rows) {
      const on = row.dataset.id === typeId;
      row.setAttribute('aria-checked', String(on));
      row.tabIndex = on || (!typeId && row === rows[0]) ? 0 : -1;
    }
    const name = rows.find((row) => row.dataset.id === typeId)?.querySelector('.type-name').textContent;
    $('start').disabled = !typeId;
    $('start').className = typeId ? 'primary' : 'tonal';
    $('start').textContent = name ? `Start with ${name}` : 'Start';
    $('startSays').textContent = typeId ? '' : 'Choose one first.';
    if (!$('startRow').hidden) sitAsking();
  };
  $('typesAgain').addEventListener('click', async () => {
    await loadTypes();
    // The button goes with the failure: the focus goes on to the rows.
    if ($('typesAgain').hidden) $('startTypes').querySelector('[tabindex="0"]')?.focus();
  }, { signal });
  $('startTypes').addEventListener('click', (e) => { const row = e.target.closest('.type-row'); if (row) choose(row.dataset.id); }, { signal });
  $('startTypes').addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const rows = [...$('startTypes').children];
    const next = rows[(rows.indexOf(document.activeElement) + step + rows.length) % rows.length];
    next.focus();
    choose(next.dataset.id);
  }, { signal });
  $('start').addEventListener('click', async () => {
    $('start').disabled = true;
    try {
      const res = await ctx.patch({ typeId: chosen });
      ctx.toast(res.ok ? '' : 'Start failed.');
      if (res.ok) { ctx.apply(await res.json(), { fill: true }); ctx.saved(); }
    } finally {
      $('start').disabled = !chosen;
    }
  }, { signal });
  accept.addEventListener('click', async () => {
    // This endpoint has no refusal of its own: the question is here.
    if (ownVersion && !confirm(REPLACE)) return;
    accept.disabled = true;
    try {
      const res = await ctx.fetch(ctx.url() + '/accept-transcript', { method: 'POST' });
      ctx.toast(res.ok ? '' : 'Accept failed.');
      if (res.ok) await ctx.poll();
    } finally {
      accept.disabled = false;
    }
  }, { signal });
  const ask = (question) => {
    const box = html(`<div class="halt-confirm" role="group"><p></p><div class="halt-row"><button type="button" class="tonal">Not now</button><button type="button" class="danger">Transcribe</button></div></div>`);
    box.setAttribute('aria-label', question);
    box.querySelector('p').textContent = question;
    const [no, yes] = box.querySelectorAll('button');
    const back = () => { box.replaceWith(retry); retry.focus(); };
    no.addEventListener('click', back);
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); back(); } });
    // The button is disabled while it posts and can go with the notice: the focus goes to the card, which stays.
    yes.addEventListener('click', () => { box.replaceWith(retry); el.focus(); post(retry, '/retry', 'I could not start. Try again.'); });
    retry.replaceWith(box);
    no.focus();
  };
  retry.addEventListener('click', () => (retryConfirm ? ask(retryConfirm) : post(retry, '/retry', 'I could not start. Try again.')), { signal });

  // The file is still on its way from this device: there is no record yet.
  const uploading = (percent) => {
    const stage = stageOf({ state: 'Uploading', uploadPercent: percent });
    el.className = 'card status tone-work big is-busy';
    $('state').textContent = stage.name;
    $('tattle').textContent = stage.line;
    // Without background sync the upload stops with the page.
    $('leave').textContent = 'SyncManager' in window ? LEAVE : 'Keep Tatl open until the upload is done.';
    $('leave').hidden = false;
    $('upload').hidden = false;
    if (stage.percent !== null) {
      $('progress').value = stage.percent;
      $('uploadText').textContent = `Uploading ${stage.percent}%`;
    }
    drawStage(stage, 'Uploading');
    prevState = 'Uploading'; // so the first record says its state, also one without a stage
  };

  const destroy = () => {
    clearTimeout(quiet);
    stand = null;
    endShow?.();
    under.destroy();
    sit(null);
  };
  return { el, bar, under: under.el, say, update, uploading, destroy };
};
