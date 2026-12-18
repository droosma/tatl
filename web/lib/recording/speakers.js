// The speakers card: one card per voice with a sample, a wave, a quote and a chip per attendee. Claude's proposal starts chosen.
import { excerptState, namesPayload, suggestChoices, nextVoice, NOT_ATTENDEE } from '/lib/speakers.js';
import { splitSpeaker } from '/lib/questions.js';
import { peaks } from '/lib/wave.js';
import { celebrate } from '/lib/fairy.js';
import { html, el as node, iconButton, ctxLine, swipeable } from '/lib/recording/dom.js';

const BARS = 24;
const MARKUP = `<section id="speakers" class="card" hidden>
  <h2>Who do you hear?</h2>
  <p class="who-lead">Pick a name and I play you the next voice.</p>
  <div class="who-nav"><a id="laterLink" href="/index.html">Later</a><span id="labelDots" class="dots" role="img"></span><button type="button" id="backLabel">Back</button></div>
  <p id="labelLive" class="vh" role="status" aria-live="polite"></p>
  <div id="labelList" class="who-grid"></div>
  <p class="who-change"><button type="button" id="changePeople" class="link">The right name is not here? Change the people</button></p>
  <div class="actions"><button type="button" id="saveNames" class="primary">Save names</button><button type="button" id="skipNames">Go on without names</button></div>
  <p class="keys"><kbd>Ctrl+Enter</kbd> confirm this voice, saves on the last one</p>
  <p id="speakersStatus" role="status"></p>
</section>`;

export const speakers = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  // Speaker labels, excerpts and Claude's reasons come from the transcript and the model: textContent only.
  let speakerData = null; // { attendees, labels, asking }; null: not loaded
  let active = 0;
  const excerptAt = {}; // label -> excerpt index
  const choice = {}; // label -> attendee, or NOT_ATTENDEE
  const setByYou = {}; // label -> value you chose or confirmed
  const cards = []; // one per label: { card, chips, waveBars, waveDone }
  const sUrl = (p = '') => ctx.url() + '/speakers' + p;
  const sendJson = (path, body) => ctx.fetch(sUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const status = () => $('speakersStatus');

  const drawWave = (c, line) => async () => {
    if (c.waveDone) return;
    c.waveDone = true;
    try {
      const res = await ctx.fetch(`${ctx.url()}/clips/speakers/${line}`);
      if (!res.ok) return;
      peaks(await res.arrayBuffer(), BARS).forEach((p, i) => { c.bars[i].style.height = Math.max(3, Math.round(p * 44)) + 'px'; });
    } catch { c.waveDone = false; }
  };

  const drawExcerpt = (l, box) => {
    const st = excerptState(l.excerpts, excerptAt[l.label]);
    const ex = l.excerpts[excerptAt[l.label]];
    const go = (d) => () => { excerptAt[l.label] += d; drawExcerpt(l, box); };
    const prev = iconButton('chevron-left', 'Previous excerpt', go(-1));
    const next = iconButton('chevron-right', 'Next excerpt', go(1));
    prev.disabled = !st.canPrev; next.disabled = !st.canNext;
    const pager = node('span', '', 'pager');
    pager.append(prev, Object.assign(node('span', st.count, 'count'), { ariaHidden: 'true' }), node('span', st.label, 'vh'), next);
    const foot = node('div', '', 'excerpt-foot');
    if (l.hasMore) {
      foot.append(iconButton('plus', 'More excerpts', async () => {
        const res = await ctx.fetch(sUrl(`/excerpts?label=${encodeURIComponent(l.label)}&skip=${l.excerpts.length}`));
        if (!res.ok) { status().textContent = 'More excerpts did not load.'; return; }
        const page = await res.json();
        l.excerpts.push(...page.excerpts);
        l.hasMore = page.hasMore;
        drawExcerpt(l, box);
      }, 'More'));
      foot.lastChild.className = 'more';
    }
    foot.append(pager);
    ctx.player.stop();
    box.replaceChildren(...ex.context.map((c) => { const p = ctxLine(c.line, `${c.label}: ${c.text}`, c.line === ex.line); p.prepend(ctx.player.playButton(c.line, el, status())); return p; }), foot);
  };
  const setAsking = (ask) => {
    ask.classList.add('asking');
    ask.title = 'Asking Claude…';
    ask.setAttribute('aria-label', 'Asking Claude…');
    status().textContent = 'Asking Claude…';
  };
  const quoteOf = (l) => {
    const lines = l.excerpts.flatMap((e) => e.context);
    const c = lines.find((x) => x.line === l.sample?.line) ?? l.excerpts[0]?.context.find((x) => x.line === l.excerpts[0].line);
    return c ? splitSpeaker(`${c.label}: ${c.text}`).text.trim() : '';
  };

  const names = () => Object.values(choice).filter((v) => v !== NOT_ATTENDEE).length;
  const redraw = () => {
    Object.assign(choice, suggestChoices(speakerData.labels, speakerData.attendees, setByYou));
    speakerData.labels.forEach((l, n) => {
      const c = cards[n];
      c.card.classList.toggle('active', n === active);
      c.card.classList.toggle('named', l.label in setByYou || !!l.saved);
      if (n === active) c.card.setAttribute('aria-current', 'true'); else c.card.removeAttribute('aria-current');
      for (const chip of c.chips) {
        chip.setAttribute('aria-pressed', String(chip.dataset.value === choice[l.label]));
        chip.querySelector('.think')?.toggleAttribute('hidden', l.label in setByYou || chip.dataset.value !== choice[l.label]);
      }
      c.reason.hidden = l.label in setByYou || !l.proposal?.reason || choice[l.label] !== l.proposal.attendee;
    });
    [...$('labelDots').children].forEach((d, n) => {
      d.classList.toggle('now', n === active);
      d.classList.toggle('done', speakerData.labels[n].label in setByYou || !!speakerData.labels[n].saved);
    });
    $('labelDots').setAttribute('aria-label', `Voice ${active + 1} of ${speakerData.labels.length}`);
    $('backLabel').disabled = active === 0;
    const k = names();
    $('saveNames').textContent = k === 0 ? 'Save names' : k === 1 ? 'Save 1 name' : `Save ${k} names`;
  };

  // Make voice i the present one. `play`: start its sample (a press of a name, never the first view).
  const goTo = (i, { play = false, focus = false } = {}) => {
    ctx.player.stop();
    active = Math.max(0, Math.min(speakerData.labels.length - 1, i));
    redraw();
    const c = cards[active];
    $('labelLive').textContent = `Voice ${active + 1} of ${speakerData.labels.length}`;
    if (focus) (c.chips.find((x) => x.getAttribute('aria-pressed') === 'true') ?? c.chips[0]).focus();
    if (play && c.play && !el.classList.contains('no-clips')) c.play.click();
  };
  const pick = (n, value) => {
    const l = speakerData.labels[n];
    setByYou[l.label] = value;
    ctx.player.stop();
    const next = nextVoice(speakerData.labels, setByYou, n);
    if (next < 0) { redraw(); $('saveNames').focus(); return; }
    goTo(next, { play: true, focus: true });
  };

  const buildCard = (l, n) => {
    const card = node('section', '', 'who-card');
    card.setAttribute('aria-label', l.label);
    const c = { card, chips: [], bars: [], waveDone: false, play: null };
    const top = card.appendChild(node('div', '', 'who-top'));
    if (l.sample) {
      c.play = ctx.player.playButton(l.sample.line, el, status(), l.label, 'speakers', drawWave(c, l.sample.line));
      top.appendChild(c.play);
    }
    const wave = top.appendChild(node('div', '', 'wave'));
    wave.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < BARS; i++) c.bars.push(wave.appendChild(node('span')));
    card.appendChild(node('h3', l.label, 'who-label'));
    const quote = quoteOf(l);
    if (quote) card.appendChild(node('p', `“${quote}”`, 'who-quote'));
    const chips = card.appendChild(node('div', '', 'who-names'));
    for (const a of [...speakerData.attendees, NOT_ATTENDEE]) {
      const chip = node('button', '', 'who-name');
      chip.type = 'button';
      chip.dataset.value = a;
      chip.append(node('span', a === NOT_ATTENDEE ? 'Someone else' : a));
      if (a === l.proposal?.attendee) {
        const think = node('small', 'I think', 'think');
        chip.append(think);
        chip.setAttribute('aria-describedby', 'reason-' + n);
      }
      chip.addEventListener('click', () => pick(n, a), { signal });
      c.chips.push(chip);
      chips.appendChild(chip);
    }
    c.reason = card.appendChild(Object.assign(node('p', l.proposal?.reason ?? '', 'who-reason'), { id: 'reason-' + n }));
    const parts = card.appendChild(node('details', '', 'who-parts'));
    parts.appendChild(node('summary', 'Other parts'));
    const box = parts.appendChild(node('div', '', 'ctx-window'));
    if (l.excerpts.length) {
      excerptAt[l.label] ??= 0;
      parts.addEventListener('toggle', () => { if (parts.open && !box.hasChildNodes()) drawExcerpt(l, box); }, { signal });
    } else parts.hidden = true;
    const ask = iconButton('ask', 'Ask Claude again', async () => {
      ask.disabled = true;
      const res = await sendJson('/ask', { label: l.label, lines: l.excerpts.map((e) => e.line).slice(0, 20) });
      if (res.ok) { speakerData.asking = l.label; setAsking(ask); ctx.poll(); } else { ask.disabled = false; status().textContent = 'Claude was not asked. Try again.'; }
    });
    ask.classList.add('ask');
    ask.title = 'Ask Claude again';
    if (speakerData.asking === l.label) setAsking(ask);
    ask.disabled = speakerData.asking != null;
    parts.after(ask);
    return c;
  };

  const fill = async () => {
    const res = await ctx.get(sUrl());
    if (!res.ok) { status().textContent = 'The speakers did not load. Reload the page.'; return; }
    speakerData = await res.json();
    for (const k of Object.keys(setByYou)) delete setByYou[k];
    cards.length = 0;
    cards.push(...speakerData.labels.map(buildCard));
    $('labelList').replaceChildren(...cards.map((c) => c.card));
    $('labelDots').replaceChildren(...speakerData.labels.map(() => node('span', '', 'dot')));
    active = Math.max(0, nextVoice(speakerData.labels, {}, -1));
    redraw();
  };
  const update = async (r) => {
    const on = r.state === 'AwaitingSpeakers';
    el.hidden = !on;
    if (!on) { speakerData = null; return; }
    if (speakerData) return;
    el.classList.add('pending'); // reserve the space for a late answer
    try { await fill(); } finally { el.classList.remove('pending'); }
  };

  const send = async (path, body) => {
    ctx.player.stop();
    $('saveNames').disabled = $('skipNames').disabled = true;
    try {
      const res = await sendJson(path, body);
      status().textContent = res.ok ? '' : 'The names were not saved. Try again.';
      if (res.ok) { celebrate('saved', $('saveNames')); speakerData = null; await ctx.poll(); ctx.saved(); }
    } catch {
      status().textContent = 'The names were not saved. Try again.';
    } finally {
      $('saveNames').disabled = $('skipNames').disabled = false;
    }
  };
  // Confirm the present voice and go on; on the last one, save.
  const confirmHere = () => {
    const l = speakerData.labels[active];
    if (active === speakerData.labels.length - 1) { setByYou[l.label] = choice[l.label]; redraw(); $('saveNames').click(); } else pick(active, choice[l.label]);
  };
  $('changePeople').addEventListener('click', () => ctx.changePeople(), { signal });
  $('backLabel').addEventListener('click', () => goTo(active - 1, { focus: true }), { signal });
  $('saveNames').addEventListener('click', () => send('', namesPayload(choice)), { signal });
  $('skipNames').addEventListener('click', () => send('/skip'), { signal });
  $('laterLink').addEventListener('click', (e) => { if (ctx.onLater) { e.preventDefault(); ctx.onLater(); } }, { signal });
  swipeable($('labelList'), (d) => goTo(active + d), signal);
  document.addEventListener('keydown', (e) => {
    if (!speakerData || el.hidden || !(e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.closest?.('#speakers'))) return;
    e.preventDefault();
    confirmHere();
  }, { signal });
  return { el, update, destroy() {}, dirty: () => !el.hidden && !!speakerData && Object.keys(setByYou).length > 0 };
};
