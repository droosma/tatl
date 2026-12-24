// The status card: state label, fairy, steps, retry, and the type picker of AwaitingType. A failed or waiting recording shows one
// notice in its place: what is wrong, what is safe and the button that helps.
import { viewModel, pose, reaction, needsYou, STEP_NAMES, LEAVE } from '/lib/status.js';
import { typeChoices } from '/lib/recording-form.js';
import { mountFairy } from '/lib/fairy.js';
import { startFlight } from '/lib/flight.js';
import { html } from '/lib/recording/dom.js';
import { postRun, REPLACE } from '/lib/recording/edit-output.js';

const MARKUP = `<section id="pipeline" class="card status" aria-live="polite" tabindex="-1">
  <div id="stage" class="stage"><span id="fairyHost" class="fairy-host"></span></div>
  <div class="say"><p class="status-label"><strong id="state"></strong></p><p class="tattle" id="tattle"></p><p class="leave" id="leave" hidden></p></div>
  <ol id="steps" class="steps" role="list" aria-label="" hidden>${STEP_NAMES.map((n) => `<li><span class="bar"></span>${n}</li>`).join('')}</ol>
  <p id="upload" class="wide" hidden><progress id="progress" aria-label="Upload progress" max="100" value="0"></progress> <span id="uploadText">Uploading</span></p>
  <div id="startRow" class="wide" hidden><div id="startTypes" class="type-chips" role="group" aria-label="Type"></div> <button id="start" class="primary" type="button" disabled>Start</button></div>
  <div id="notice" class="wide halt" role="status" hidden>
    <span class="halt-seat" aria-hidden="true"><span id="haltSeat" class="perch" data-perch></span></span>
    <div class="halt-text">
      <h2 id="haltTitle"></h2><p id="haltLine" class="voice" hidden></p><p id="reasonText"></p>
      <div id="haltActions" class="halt-row"></div>
      <ul id="haltNotes" class="halt-notes"></ul>
    </div>
  </div>
  <div id="cardActions" class="wide actions"><button id="retry" type="button" hidden>Retry</button><button id="accept" type="button" hidden>Accept it as it is</button></div>
</section>`;

export const status = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const fairy = mountFairy($('fairyHost'));
  // Held by reference: a button moves between the card and the notice.
  const retry = $('retry'), accept = $('accept');
  const way = (id, href, text) => Object.assign(document.createElement('a'), { id, className: 'btn', href, textContent: text });
  const settings = way('reasonAction', '/settings.html', 'Open Settings');
  const add = way('addAgain', '/add.html', 'Add recordings');
  let shownNotice = '', seated = '';
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const { signal } = ctx;
  let wasBig = false, chosen = '', flight, retryConfirm, ownVersion = false, prevState, tugTimer, watchView;
  const inView = new Set();
  const flash = (node, cls, ms) => { node.classList.add(cls); return ctx.wait(ms).then(() => node.classList.remove(cls)); };

  // Needs you: every 6 s she winds up, darts at the main button, tugs it and darts back. Not while the section is in view.
  const tug = async () => {
    const btn = ['start', 'nextSlide', 'saveAnswers'].map(ctx.$).find((b) => b?.offsetParent);
    if (!btn || !flight || inView.size || document.hidden || reduced.matches) return;
    const host = fairy.el.parentElement, h = host.getBoundingClientRect(), b = btn.getBoundingClientRect();
    const dx = b.left + b.width / 2 - (h.left + h.width / 2), dy = b.top - h.bottom;
    const f = flight;
    f.dartTo(-dx * 0.15, -dy * 0.15, true); // wind-up
    await ctx.wait(300);
    f.dartTo(dx * 1.1, dy * 1.1, true); // overshoot
    await ctx.wait(500);
    btn.classList.add('tugged');
    await flash(el, 'tug', 700);
    btn.classList.remove('tugged');
    f.dartTo(0, 0, true);
  };

  // One fairy per page (lib/light.js): she sits in the notice while there is one. Only a change asks for her.
  const sit = (mood) => {
    if (mood === seated) return;
    seated = mood;
    import('/lib/light-boot.js').then((m) => m.light).then(({ seat }) => {
      // The release of destroy() runs after the view's signal aborted.
      if (seated === mood && (!mood || !signal.aborted)) seat(mood ? $('haltSeat') : null, mood || 'rest', { size: 56 });
    });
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
    $('haltNotes').replaceChildren(...(n.safe ? [Object.assign(document.createElement('li'), { textContent: 'Your recording is safe.' })] : []));
  };

  const update = (r) => {
    if (!watchView) { // the other sections exist only after the view has mounted all of them
      watchView = new IntersectionObserver((entries) => { for (const e of entries) e.isIntersecting ? inView.add(e.target) : inView.delete(e.target); });
      watchView.observe(ctx.$('questions'));
    }
    const vm = viewModel(r);
    $('state').textContent = r.state === 'Writing' && r.writingLine ? r.writingLine : vm.label;
    const p = pose(vm);
    const react = reaction(prevState, r.state);
    prevState = r.state;
    const halted = !!vm.notice;
    const needs = needsYou(r.state);
    const big = !halted && (vm.tone === 'work' || r.state === 'AwaitingType');
    el.hidden = r.state === 'Done' || r.state === 'AwaitingSpeakers'; // the text or the voices are the page: no card above them
    el.className = `card status tone-${vm.tone} pose-${p}` + (big ? ' big' : '') + (vm.busy ? ' is-busy' : '') + (r.state.startsWith('Blocked') ? ' is-blocked' : '') + (halted ? ' halted' : '') + (needs ? ' needs-you' : '');
    const host = fairy.el.parentElement;
    if (react === 'retry' && !reduced.matches) flash(host, 'perk', 800);
    if (!needs) { clearInterval(tugTimer); tugTimer = 0; }
    else if (!tugTimer) tugTimer = setInterval(tug, 6000);
    if (react === 'needs') ctx.later(tug, 400);
    $('tattle').textContent = halted ? '' : vm.tattle; // the notice has its own words
    $('tattle').hidden = halted;
    $('leave').textContent = LEAVE;
    $('leave').hidden = !vm.busy || !big || needs;
    fairy.setPose(p);
    // She flies while a step runs, and rests otherwise.
    const flies = !el.hidden && (vm.busy || p === 'wave' || needs);
    if (flight && big !== wasBig) { flight.stop(); flight = null; } // the flight area changes with the layout
    wasBig = big;
    if (flies && !flight) flight = startFlight(fairy.el, big ? $('stage') : el);
    else if (!flies && flight) { flight.stop(); flight = null; }
    $('steps').hidden = vm.stage === null;
    if (vm.stage) $('steps').setAttribute('aria-label', `Step ${vm.stage} of 5, ${vm.name}`);
    // Done steps are blue, the present one is gold. A finished recording has no present step.
    [...$('steps').children].forEach((li, i) => { li.className = i < vm.stage ? (i === vm.stage - 1 && r.state !== 'Done' ? 'on now' : 'on') : ''; });
    retry.hidden = !vm.showRetry;
    if (retry.textContent !== vm.retryLabel) retry.textContent = vm.retryLabel; // it can stand in the live region
    retryConfirm = vm.retryConfirm;
    ownVersion = r.outputEdited === true;
    accept.hidden = !vm.showAccept;
    el.setAttribute('aria-live', halted ? 'off' : 'polite'); // the notice speaks for itself
    $('notice').hidden = !halted;
    drawNotice(vm, r);
    sit(vm.notice?.mood ?? '');
    $('startRow').hidden = r.state !== 'AwaitingType';
    if (!$('startRow').hidden && !$('startTypes').children.length) {
      ctx.get('/api/types').then((res) => (res.ok ? res.json() : [])).catch(() => []).then((types) => {
        const options = typeChoices(types).options.slice(1);
        $('startTypes').replaceChildren(...options.map((o) => {
          const chip = Object.assign(document.createElement('button'), { type: 'button', className: 'type-chip', textContent: o.text });
          chip.dataset.id = o.value;
          return chip;
        }));
        if (options.length === 1) choose(options[0].value); // one type is chosen already
      });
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
  const choose = (typeId) => {
    chosen = typeId;
    for (const chip of $('startTypes').children) chip.setAttribute('aria-pressed', String(chip.dataset.id === typeId));
    $('start').disabled = !typeId;
  };
  $('startTypes').addEventListener('click', (e) => { const chip = e.target.closest('.type-chip'); if (chip) choose(chip.dataset.id); }, { signal });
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
    yes.addEventListener('click', () => { box.replaceWith(retry); el.focus(); post(retry, '/retry', 'Retry failed.'); });
    retry.replaceWith(box);
    no.focus();
  };
  retry.addEventListener('click', () => (retryConfirm ? ask(retryConfirm) : post(retry, '/retry', 'Retry failed.')), { signal });

  const destroy = () => {
    sit('');
    clearInterval(tugTimer);
    watchView?.disconnect();
    flight?.stop();
    flight = null;
  };
  return { el, update, destroy };
};
