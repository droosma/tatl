// The status card: state label, fairy, steps, reason, retry, accept, and the type picker of AwaitingType.
import { viewModel, pose, reaction, needsYou, STEP_NAMES, LEAVE } from '/lib/status.js';
import { typeChoices } from '/lib/recording-form.js';
import { mountFairy, burst } from '/lib/fairy.js';
import { startFlight } from '/lib/flight.js';
import { html } from '/lib/recording/dom.js';
import { postRun, REPLACE } from '/lib/recording/edit-output.js';

const MARKUP = `<section id="pipeline" class="card status" aria-live="polite">
  <div id="stage" class="stage"><span id="fairyHost" class="fairy-host"></span></div>
  <div class="say"><p class="status-label"><strong id="state"></strong></p><p class="tattle" id="tattle"></p><p class="leave" id="leave" hidden></p></div>
  <ol id="steps" class="steps" role="list" aria-label="" hidden>${STEP_NAMES.map((n) => `<li><span class="bar"></span>${n}</li>`).join('')}</ol>
  <p id="upload" class="wide" hidden><progress id="progress" aria-label="Upload progress" max="100" value="0"></progress> <span id="uploadText">Uploading</span></p>
  <div id="startRow" class="wide" hidden><div id="startTypes" class="type-chips" role="group" aria-label="Type"></div> <button id="start" class="primary" type="button" disabled>Start</button></div>
  <p id="reason" class="wide reason" role="alert" hidden><span id="reasonText"></span> <a id="reasonAction" hidden></a></p>
  <div class="wide actions"><button id="retry" class="primary" type="button" hidden>Retry</button><button id="accept" type="button" hidden>Accept anyway</button></div>
</section>`;

export const status = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const fairy = mountFairy($('fairyHost'));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const { signal } = ctx;
  let wasBig = false, chosen = '', flight, retryConfirm, ownVersion = false, prevState, hopping = false, tugTimer, watchView;
  const inView = new Set();
  const flash = (node, cls, ms) => { node.classList.add(cls); return ctx.wait(ms).then(() => node.classList.remove(cls)); };

  // Output ready: she hops down the five steps, each ticks as she lands, then a loop, eight stars and a double glow.
  const hop = async () => {
    hopping = true;
    const host = fairy.el.parentElement, lis = [...$('steps').children];
    lis.forEach((li) => { li.className = ''; });
    flight ??= startFlight(fairy.el, el);
    const f = flight;
    for (const li of lis) {
      const h = host.getBoundingClientRect(), b = li.getBoundingClientRect();
      f.dartTo(b.left + b.width / 2 - (h.left + h.width / 2), b.top - h.bottom, true);
      await ctx.wait(500);
      li.className = 'on tick';
      host.classList.remove('land');
      void host.offsetWidth; // restart the squash
      host.classList.add('land');
    }
    await ctx.wait(300);
    host.classList.remove('land');
    hopping = false;
    f.stop();
    if (flight === f) flight = null;
    burst(host);
    await flash($('state'), 'glow', 1800);
    host.querySelectorAll('.spark').forEach((x) => x.remove());
  };

  // Needs you: every 6 s she winds up, darts at the main button, tugs it and darts back. Not while the section is in view.
  const tug = async () => {
    const btn = ['start', 'nextSlide', 'saveAnswers', 'nextLabel', 'saveNames'].map(ctx.$).find((b) => b?.offsetParent);
    if (!btn || !flight || inView.size || document.hidden || hopping || reduced.matches) return;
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

  const update = (r) => {
    if (!watchView) { // the other sections exist only after the view has mounted all of them
      watchView = new IntersectionObserver((entries) => { for (const e of entries) e.isIntersecting ? inView.add(e.target) : inView.delete(e.target); });
      watchView.observe(ctx.$('questions'));
      watchView.observe(ctx.$('speakers'));
    }
    const vm = viewModel(r);
    $('state').textContent = r.state === 'Writing' && r.writingLine ? r.writingLine : vm.label;
    const p = pose(vm);
    const react = reaction(prevState, r.state);
    prevState = r.state;
    const droop = r.state === 'Failed' || r.state.startsWith('Blocked');
    const needs = needsYou(r.state);
    const big = vm.tone === 'work' || r.state === 'AwaitingType' || droop;
    el.className = `card status tone-${vm.tone} pose-${p}` + (big ? ' big' : '') + (vm.busy ? ' is-busy' : '') + (r.state.startsWith('Blocked') ? ' is-blocked' : '') + (droop ? ' droop' : '') + (needs ? ' needs-you' : '');
    const host = fairy.el.parentElement;
    if (react === 'failed' && !reduced.matches) flash(host, 'shake', 600);
    if (react === 'retry' && !reduced.matches) flash(host, 'perk', 800);
    $('retry').classList.toggle('pulse', droop);
    if (react === 'done' && !reduced.matches) hop();
    if (!needs) { clearInterval(tugTimer); tugTimer = 0; }
    else if (!tugTimer) tugTimer = setInterval(tug, 6000);
    if (react === 'needs') ctx.later(tug, 400);
    $('tattle').textContent = droop ? '' : vm.tattle; // an error is plain: no voice of the fairy
    $('tattle').hidden = droop;
    $('leave').textContent = LEAVE;
    $('leave').hidden = !vm.busy || !big || needs;
    fairy.setPose(p);
    // She flies while a step runs and at the Output ready moment, and rests otherwise.
    const flies = vm.busy || p === 'wave' || needs;
    if (flight && big !== wasBig && !hopping) { flight.stop(); flight = null; } // the flight area changes with the layout
    wasBig = big;
    if (flies && !flight) flight = startFlight(fairy.el, big ? $('stage') : el);
    else if (!flies && !hopping && flight) { flight.stop(); flight = null; }
    $('steps').hidden = vm.stage === null;
    if (vm.stage) $('steps').setAttribute('aria-label', `Step ${vm.stage} of 5, ${vm.name}`);
    // Done steps are blue, the present one is gold. A finished recording has no present step.
    if (!hopping) [...$('steps').children].forEach((li, i) => { li.className = i < vm.stage ? (i === vm.stage - 1 && r.state !== 'Done' ? 'on now' : 'on') : ''; });
    $('retry').hidden = !vm.showRetry;
    $('retry').textContent = vm.retryLabel;
    retryConfirm = vm.retryConfirm;
    ownVersion = r.outputEdited === true;
    $('accept').hidden = !vm.showAccept;
    $('reason').hidden = !vm.reason;
    if (vm.reason) {
      $('reasonText').textContent = vm.reason.text;
      $('reasonAction').hidden = !vm.reason.action;
      if (vm.reason.action) { $('reasonAction').textContent = vm.reason.action.label; $('reasonAction').href = vm.reason.action.href; }
    }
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
  $('accept').addEventListener('click', async () => {
    // This endpoint has no refusal of its own: the question is here.
    if (ownVersion && !confirm(REPLACE)) return;
    $('accept').disabled = true;
    try {
      const res = await ctx.fetch(ctx.url() + '/accept-transcript', { method: 'POST' });
      ctx.toast(res.ok ? '' : 'Accept failed.');
      if (res.ok) await ctx.poll();
    } finally {
      $('accept').disabled = false;
    }
  }, { signal });
  $('retry').addEventListener('click', () => {
    if (retryConfirm && !confirm(retryConfirm)) return;
    return post($('retry'), '/retry', 'Retry failed.');
  }, { signal });

  const destroy = () => {
    clearInterval(tugTimer);
    watchView?.disconnect();
    flight?.stop();
    flight = null;
  };
  return { el, update, destroy };
};
