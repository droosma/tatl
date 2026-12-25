// Who is who: one row per voice. The open one has the names; a guess is dashed until you take it. On a phone one voice at a time.
import { excerptState, namesPayload, guesses, nextVoice, NOT_ATTENDEE } from '/lib/speakers.js';
import { splitSpeaker } from '/lib/questions.js';
import { peaks } from '/lib/wave.js';
import { light, saved } from '/lib/light-boot.js';
import { html, el as node, button, iconButton, ctxLine, swipeable } from '/lib/recording/dom.js';

const BARS = 32;
const PHONE = '(max-width: 700px)'; // the same as in css/who.css
const MARKUP = `<section id="speakers" hidden>
  <div class="who-page">
    <div class="who-head"><h2>Who do you hear?</h2><span id="voiceCount" class="meta"></span><a id="laterLink" href="/index.html">Later</a></div>
    <p class="who-lead">Pick a name and I play you the next voice.</p>
    <div id="labelDots" class="who-dots" role="img"></div>
    <p id="labelLive" class="vh" role="status" aria-live="polite"></p>
    <div id="labelList" class="who-list"></div>
    <p id="speakersStatus" role="status"></p>
    <p class="keys"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> takes my guess and goes on</p>
  </div>
  <div class="who-bar">
    <p class="who-change"><span>The right name is not here? </span><button type="button" id="changePeople" class="btn text" aria-label="The right name is not here? Change the people">Change the people</button></p>
    <button type="button" id="backLabel">Back</button>
    <button type="button" id="skipNames" class="btn text" aria-label="Go on without names">Go on without names</button>
    <span id="barPerch" class="who-perch" data-perch aria-hidden="true"></span>
    <button type="button" id="nextLabel">Next voice</button>
    <button type="button" id="saveNames" disabled>Save names</button>
  </div>
</section>`;

export const speakers = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const changePeople = $('changePeople'), changeBar = changePeople.parentElement, perchBar = $('barPerch');
  const { signal } = ctx;
  const phone = matchMedia(PHONE);
  // Speaker labels, excerpts and Claude's reasons come from the transcript and the model: textContent only.
  let speakerData = null; // { attendees, labels, asking }; null: not loaded
  let active = 0;
  let turn = 0; // a newer move drops the waiting one
  let seated = false; // the fairy is in this view
  let sending = false; // the names or the skip are on their way
  const excerptAt = {}; // label -> excerpt index
  const setByYou = {}; // label -> value you chose or took
  const played = new Set(); // labels whose sample you heard: the next one then starts by itself
  const cards = []; // one per label
  const sUrl = (p = '') => ctx.url() + '/speakers' + p;
  const sendJson = (path, body) => ctx.fetch(sUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const status = () => $('speakersStatus');

  /* --- the fairy --- */
  const seat = (perch, mood) => light.then((l) => {
    if (signal.aborted || el.hidden) return;
    seated = true;
    for (const p of el.querySelectorAll('.who-perch')) p.classList.toggle('taken', p === perch);
    l.seat(perch, mood);
  });
  const leave = () => { if (seated) light.then((l) => l.seat(null)); seated = false; };
  const allNamed = () => nextVoice(speakerData.labels, setByYou, -1) < 0;
  const rest = () => {
    if (!speakerData) return;
    const l = speakerData.labels[active];
    if (speakerData.asking === l.label) seat(cards[active].perch, 'think');
    else seat(allNamed() && !phone.matches ? perchBar : cards[active].perch, 'ask'); // a phone: the one row of the bar has no room for her
  };

  /* --- the sound --- */
  const drawWave = async (c, line) => {
    if (c.levels) return;
    c.levels = [];
    try {
      const res = await ctx.fetch(`${ctx.url()}/clips/speakers/${line}`);
      if (!res.ok) { c.levels = null; return; }
      c.levels = peaks(await res.arrayBuffer(), BARS);
      c.levels.forEach((p, i) => { c.bars[i].style.height = Math.max(3, Math.round(p * 32)) + 'px'; });
    } catch { c.levels = null; }
  };
  // While a sample plays: the bars that are past light up, and she moves to its level.
  const follow = (c) => {
    cancelAnimationFrame(c.frame);
    const step = async () => {
      if (!c.play.dataset.on || !c.play.isConnected) return;
      const at = ctx.player.progress();
      const i = Math.min(BARS - 1, Math.floor(at * BARS));
      c.bars.forEach((b, k) => b.classList.toggle('past', k <= i));
      c.play.style.setProperty('--at', at);
      (await light).hear(c.levels?.[i] ?? 0);
      c.frame = requestAnimationFrame(step);
    };
    step();
  };
  const stopped = (c) => () => {
    cancelAnimationFrame(c.frame);
    for (const b of c.bars) b.classList.remove('past');
    c.play.style.removeProperty('--at');
    light.then((l) => l.hear(0));
    rest();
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
  const quoteOf = (l) => {
    const lines = l.excerpts.flatMap((e) => e.context);
    const c = lines.find((x) => x.line === l.sample?.line) ?? l.excerpts[0]?.context.find((x) => x.line === l.excerpts[0].line);
    return c ? splitSpeaker(`${c.label}: ${c.text}`).text.trim() : '';
  };

  /* --- what is chosen and what is guessed --- */
  const chosen = () => Object.fromEntries(speakerData.labels.flatMap((l) => { const v = setByYou[l.label] ?? l.saved; return v ? [[l.label, v]] : []; }));
  const guessed = () => guesses(speakerData.labels, speakerData.attendees, chosen());
  const words = (value) => (value === NOT_ATTENDEE ? 'Someone else' : value);
  const why = (l, mine, guess) => {
    if (speakerData.asking === l.label) return 'I listen to this voice again.';
    if (mine) return '';
    if (!guess) return 'I do not know this voice.';
    const reason = l.proposal.reason?.trim();
    return !reason ? '' : /[.!?…]$/.test(reason) ? reason : reason + '.';
  };

  const redraw = () => {
    const mine = chosen(), guess = guessed(), total = speakerData.labels.length;
    speakerData.labels.forEach((l, n) => {
      const c = cards[n], v = mine[l.label], g = guess[l.label];
      const is = v ? words(v) : g ? `I think ${g}` : 'Not named';
      c.card.classList.toggle('active', n === active);
      c.card.classList.toggle('named', !!v);
      c.card.setAttribute('aria-label', v ? `${l.label}, ${words(v)}` : l.label);
      if (n === active) c.card.setAttribute('aria-current', 'true'); else c.card.removeAttribute('aria-current');
      c.is.textContent = is;
      c.line.setAttribute('aria-label', `${l.label}: ${is}. Open`);
      for (const chip of c.chips) {
        chip.setAttribute('aria-pressed', String(chip.dataset.value === v));
        const think = chip.dataset.value === g;
        chip.classList.toggle('guess', think);
        chip.firstChild.hidden = !think;
      }
      c.reason.textContent = why(l, v, g);
    });
    const done = allNamed(), count = Object.values(mine).filter((v) => v !== NOT_ATTENDEE).length, sure = Object.keys(guess).length, any = Object.keys(mine).length > 0;
    $('voiceCount').textContent = phone.matches ? `${active + 1} of ${total}` : done ? 'All named' : `${Object.keys(mine).length} of ${total} named`;
    [...$('labelDots').children].forEach((d, n) => {
      d.classList.toggle('now', n === active);
      d.classList.toggle('done', !!mine[speakerData.labels[n].label]);
    });
    $('labelDots').setAttribute('aria-label', `Voice ${active + 1} of ${total}`);
    $('backLabel').disabled = active === 0;
    // A phone: no Next voice at the last voice, and Save has its place there. The classes say where Save stands (css/who.css).
    el.classList.toggle('end', active === total - 1);
    el.classList.toggle('guessing', !any && sure > 0);
    el.classList.toggle('nothing', !any && !sure);
    const save = $('saveNames');
    save.textContent = any ? (count ? `Save ${count} ${count === 1 ? 'name' : 'names'}` : 'Save') : sure === 0 ? 'Save names' : sure === 1 ? 'Use the guess' : sure === 2 ? 'Use both guesses' : `Use ${sure} guesses`;
    save.disabled = sending || (!any && !sure);
    $('skipNames').disabled = sending;
    save.className = any ? 'primary' : 'tonal';
    $('skipNames').textContent = phone.matches ? 'No names' : 'Go on without names';
    // On a phone the way to other people is with the voice, not in the bar.
    const home = phone.matches ? cards[active].foot : changeBar;
    if (changePeople.parentElement !== home) home.append(changePeople);
    fit();
  };
  // A phone: the voice fills the screen down to the bar, so the names are where the thumb is.
  const fit = () => {
    const bar = el.querySelector('.who-bar').offsetHeight;
    el.style.setProperty('--who-bar', `${bar}px`); // wide: a voice scrolls to above the bar
    const height = !phone.matches || el.hidden ? '' : `${Math.max(0, Math.floor(innerHeight - (el.getBoundingClientRect().top + scrollY) - bar - 8))}px`;
    if (el.style.minHeight !== height) el.style.minHeight = height;
  };
  // What is above the voices can change after they show (the title, the loading placeholder), and the page need not grow or shrink for it.
  const refit = () => { if (speakerData) fit(); };
  const room = new ResizeObserver(refit), shows = new MutationObserver(refit);
  room.observe(document.body);
  shows.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });

  // Make voice i the present one. `play`: start its sample.
  const goTo = (i, { play = false, focus = false } = {}) => {
    turn++;
    ctx.player.stop();
    active = Math.max(0, Math.min(speakerData.labels.length - 1, i));
    redraw();
    const c = cards[active];
    $('labelLive').textContent = `Voice ${active + 1} of ${speakerData.labels.length}`;
    if (focus) (c.chips.find((x) => x.classList.contains('guess')) ?? c.chips.find((x) => x.getAttribute('aria-pressed') === 'true') ?? c.chips[0]).focus({ preventScroll: true });
    if (!phone.matches) c.card.scrollIntoView({ block: 'nearest' });
    rest();
    if (play && c.play && !el.classList.contains('no-clips')) c.play.click();
  };
  const pick = (n, value, then) => {
    const l = speakerData.labels[n];
    const play = played.has(l.label);
    setByYou[l.label] = value;
    ctx.player.stop();
    const later = nextVoice(speakerData.labels, setByYou, n);
    const next = later < 0 ? nextVoice(speakerData.labels, setByYou, -1) : later;
    redraw();
    if (next < 0) { rest(); light.then((x) => x.act('nod')); $('saveNames').focus({ preventScroll: true }); then?.(); return; }
    // A phone shows the check for a moment before it changes the voice.
    if (!phone.matches) return goTo(next, { play, focus: true });
    const mine = ++turn;
    ctx.later(() => { if (mine === turn && speakerData) goTo(next, { play, focus: true }); }, 260);
  };

  const buildCard = (l, n) => {
    const card = node('section', '', 'who-card');
    const c = { card, chips: [], bars: [], levels: null, play: null, frame: 0 };
    const sound = card.appendChild(node('div', '', 'who-sound'));
    if (l.sample) {
      c.play = ctx.player.playButton(l.sample.line, el, status(), l.label, 'speakers', () => { drawWave(c, l.sample.line); if (n === active) seat(c.perch, 'listen'); follow(c); });
      c.play.stopped = stopped(c);
      // A press on the play of a closed row opens that voice.
      c.play.addEventListener('click', (e) => { if (!e.isTrusted) return; played.add(l.label); if (n !== active) { turn++; active = n; redraw(); rest(); } }, { signal });
      sound.appendChild(c.play);
    } else sound.appendChild(node('span'));
    const wave = sound.appendChild(node('div', '', 'wave'));
    wave.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < BARS; i++) c.bars.push(wave.appendChild(node('span')));
    c.perch = sound.appendChild(node('span', '', 'who-perch'));
    c.perch.setAttribute('data-perch', '');
    c.perch.setAttribute('aria-hidden', 'true');

    const quote = quoteOf(l);
    c.line = card.appendChild(button('', () => goTo(n, { focus: true }), 'who-line'));
    c.line.append(node('span', quote ? `“${quote}”` : l.label, 'who-line-quote'));
    c.is = c.line.appendChild(node('span', '', 'who-is'));

    const main = card.appendChild(node('div', '', 'who-main'));
    main.appendChild(node('h3', l.label, 'who-label'));
    main.appendChild(node('p', quote ? `“${quote}”` : '', 'who-quote'));
    const chips = main.appendChild(node('div', '', 'who-names'));
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', `Name of ${l.label}`);
    chips.classList.toggle('many', speakerData.attendees.length > 5);
    for (const a of [...speakerData.attendees, NOT_ATTENDEE]) {
      const chip = button('', () => pick(n, a), 'who-name');
      chip.dataset.value = a;
      chip.append(node('small', 'I think', 'think'), node('span', words(a)));
      if (a === l.proposal?.attendee) chip.setAttribute('aria-describedby', 'reason-' + n);
      c.chips.push(chip);
      chips.appendChild(chip);
    }
    c.foot = main.appendChild(node('div', '', 'who-foot'));
    c.reason = c.foot.appendChild(Object.assign(node('p', '', 'who-reason'), { id: 'reason-' + n }));
    const box = node('div', '', 'who-parts ctx-window');
    box.hidden = true;
    const parts = button('Other parts', () => {
      box.hidden = !box.hidden;
      parts.setAttribute('aria-expanded', String(!box.hidden));
      if (!box.hidden && !box.hasChildNodes()) drawExcerpt(l, box);
    }, 'btn text');
    parts.setAttribute('aria-expanded', 'false');
    parts.hidden = !l.excerpts.length;
    if (l.excerpts.length) excerptAt[l.label] ??= 0;
    const ask = button('Ask again', async () => {
      ask.disabled = true;
      const res = await sendJson('/ask', { label: l.label, lines: l.excerpts.map((e) => e.line).slice(0, 20) });
      if (res.ok) { speakerData.asking = l.label; redraw(); rest(); ctx.poll(); } else { ask.disabled = false; status().textContent = 'Claude was not asked. Try again.'; }
    }, 'btn text ask');
    ask.disabled = speakerData.asking != null;
    c.foot.append(parts, ask);
    main.appendChild(box);
    return c;
  };

  const fill = async () => {
    const res = await ctx.get(sUrl());
    if (!res.ok) { status().textContent = 'The speakers did not load. Reload the page.'; return; }
    speakerData = await res.json();
    for (const k of Object.keys(setByYou)) delete setByYou[k];
    played.clear();
    cards.length = 0;
    cards.push(...speakerData.labels.map(buildCard));
    $('labelList').replaceChildren(...cards.map((c) => c.card));
    $('labelDots').replaceChildren(...speakerData.labels.map(() => node('i')));
    active = Math.max(0, nextVoice(speakerData.labels, {}, -1));
    redraw();
    rest();
  };
  const update = async (r) => {
    const on = r.state === 'AwaitingSpeakers';
    el.hidden = !on;
    if (!on) { speakerData = null; leave(); return; }
    if (speakerData) return;
    el.classList.add('pending'); // reserve the space for a late answer
    try { await fill(); } finally { el.classList.remove('pending'); }
  };

  const send = async (path, body) => {
    if (sending) return;
    ctx.player.stop();
    sending = true;
    $('saveNames').disabled = $('skipNames').disabled = true;
    try {
      const res = await sendJson(path, body);
      status().textContent = res.ok ? '' : 'The names were not saved. Try again.';
      if (res.ok) { saved($('saveNames')); speakerData = null; leave(); await ctx.poll(); ctx.saved(); }
    } catch {
      status().textContent = 'The names were not saved. Try again.';
    } finally {
      sending = false;
      if (speakerData) redraw(); else $('skipNames').disabled = false;
    }
  };
  // A voice without a choice goes as null. With nothing chosen, the press on "Use the guesses" takes them.
  const save = () => {
    if (!speakerData) return;
    if (!Object.keys(chosen()).length) Object.assign(setByYou, guessed());
    redraw();
    const mine = chosen();
    send('', namesPayload(Object.fromEntries(speakerData.labels.map((l) => [l.label, mine[l.label] ?? null]))));
  };
  // Ctrl+Enter: take the name or the guess of this voice and go on; with every voice named, save.
  const confirmHere = () => {
    const l = speakerData.labels[active];
    const value = chosen()[l.label] ?? guessed()[l.label];
    if (allNamed()) save();
    else if (value) pick(active, value, save);
    else { light.then((x) => x.act('shake')); cards[active].chips[0].focus({ preventScroll: true }); }
  };
  changePeople.addEventListener('click', () => ctx.changePeople(), { signal });
  $('backLabel').addEventListener('click', () => { if (speakerData) goTo(active - 1, { focus: true }); }, { signal });
  $('nextLabel').addEventListener('click', () => { if (speakerData) goTo(active + 1, { focus: true }); }, { signal });
  $('saveNames').addEventListener('click', save, { signal });
  $('skipNames').addEventListener('click', () => send('/skip'), { signal });
  $('laterLink').addEventListener('click', (e) => { if (ctx.onLater) { e.preventDefault(); ctx.onLater(); } }, { signal });
  swipeable($('labelList'), (d) => { if (phone.matches) goTo(active + d); }, signal);
  phone.addEventListener('change', () => { if (speakerData) { redraw(); rest(); } }, { signal });
  addEventListener('resize', () => { if (speakerData) fit(); }, { signal });
  document.addEventListener('keydown', (e) => {
    if (!speakerData || el.hidden || !(e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.closest?.('#speakers'))) return;
    e.preventDefault();
    confirmHere();
  }, { signal });
  return { el, update, destroy: () => { room.disconnect(); shows.disconnect(); leave(); }, dirty: () => !el.hidden && !!speakerData && Object.keys(setByYou).length > 0 };
};
