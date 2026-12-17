// The speakers card: name each voice from excerpts and a voice sample, with Claude's proposal as the start.
import { slideState } from '/lib/questions.js';
import { excerptState, namesPayload, suggestChoices, NOT_ATTENDEE } from '/lib/speakers.js';
import { celebrate } from '/lib/fairy.js';
import { html, el as node, button, iconButton, ctxLine, swipeable } from '/lib/recording/dom.js';

const MARKUP = `<section id="speakers" class="card" hidden>
  <h2>Speakers</h2>
  <div class="carousel-head"><strong id="labelTitle"></strong><span id="labelDots" class="dots" aria-hidden="true"></span></div>
  <p id="labelLive" class="vh" role="status" aria-live="polite"></p>
  <div id="labelList" class="carousel"></div>
  <p class="keys"><kbd>Ctrl+Enter</kbd> next speaker, saves on the last one</p>
  <div class="actions"><button type="button" id="backLabel">Back</button><button type="button" id="nextLabel" class="primary">Next</button><button type="button" id="saveNames" class="primary">Save names and finish</button><button type="button" id="skipNames">Skip</button></div>
  <p id="speakersStatus" role="status"></p>
</section>`;

export const speakers = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  // Speaker labels, excerpts and Claude's reasons come from the transcript and the model: textContent only.
  let speakerData = null; // { attendees, labels, asking }; null: not loaded
  let labelIndex = 0;
  const excerptAt = {}; // label -> excerpt index
  const choice = {}; // label -> select value
  const setByYou = {}; // label -> value you chose, or confirmed with Next
  const selects = {}; // label -> select element
  const redraw = () => {
    Object.assign(choice, suggestChoices(speakerData.labels, speakerData.attendees, setByYou));
    for (const [k, sel] of Object.entries(selects)) sel.value = choice[k];
  };
  const sUrl = (p = '') => ctx.url() + '/speakers' + p;
  const sendJson = (path, body) => ctx.fetch(sUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const playButton = (line, voice) => ctx.player.playButton(line, el, $('speakersStatus'), voice);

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
        if (!res.ok) { $('speakersStatus').textContent = 'More excerpts did not load.'; return; }
        const page = await res.json();
        l.excerpts.push(...page.excerpts);
        l.hasMore = page.hasMore;
        drawExcerpt(l, box);
      }, 'More'));
      foot.lastChild.className = 'more';
    }
    foot.append(pager);
    ctx.player.reset();
    box.replaceChildren(...ex.context.map((c) => { const p = ctxLine(c.line, `${c.label}: ${c.text}`, c.line === ex.line); p.prepend(playButton(c.line)); return p; }), foot);
  };
  const setAsking = (ask) => {
    ask.classList.add('asking');
    ask.title = 'Asking Claude…';
    ask.setAttribute('aria-label', 'Asking Claude…');
    $('speakersStatus').textContent = 'Asking Claude…';
  };
  const markSet = () => [...$('labelDots').children].forEach((d, n) => d.classList.toggle('done', speakerData.labels[n].label in setByYou || !!speakerData.labels[n].saved));
  const labelSlide = (l, attendees, n) => {
    const div = node('div', '', 'slide');
    if (l.sample) div.appendChild(playButton(l.sample.line, l.label));
    const box = div.appendChild(node('div', '', 'ctx-window'));
    if (l.excerpts.length) { excerptAt[l.label] ??= 0; drawExcerpt(l, box); }
    const id = 'who-' + l.label.replace(/\W/g, '_');
    const row = div.appendChild(node('div', '', 'label-row'));
    row.appendChild(Object.assign(node('label', 'Who is ' + l.label + '?'), { htmlFor: id }));
    if (l.proposal?.reason) {
      const tip = div.appendChild(Object.assign(node('p', l.proposal.reason, 'tip'), { id: 'tip-who-' + n, popover: '' }));
      const info = row.appendChild(Object.assign(node('button', '', 'info'), { type: 'button', popoverTargetElement: tip }));
      info.setAttribute('aria-label', 'Why Claude chose this name for ' + l.label);
      info.appendChild(Object.assign(node('span', 'i'), { ariaHidden: 'true' }));
      info.style.anchorName = '--tip-who-' + n; // CSSOM, so CSP allows it
      tip.style.positionAnchor = '--tip-who-' + n;
    }
    const select = Object.assign(document.createElement('select'), { id });
    select.replaceChildren(...[...attendees, NOT_ATTENDEE].map((a) => new Option(a, a)));
    selects[l.label] = select;
    select.addEventListener('change', () => { setByYou[l.label] = select.value; redraw(); markSet(); });
    const ask = iconButton('ask', 'Ask Claude again', async () => {
      ask.disabled = true;
      const res = await sendJson('/ask', { label: l.label, lines: l.excerpts.map((e) => e.line).slice(0, 20) });
      if (res.ok) { speakerData.asking = l.label; setAsking(ask); ctx.poll(); } else { ask.disabled = false; $('speakersStatus').textContent = 'Claude was not asked. Try again.'; }
    });
    ask.classList.add('ask');
    ask.title = 'Ask Claude again';
    if (speakerData.asking === l.label) setAsking(ask);
    ask.disabled = speakerData.asking != null;
    div.appendChild(node('div', '', 'who-row')).append(select, ask);
    return div;
  };
  const showLabel = (i, focus) => {
    ctx.player.stop();
    const labels = speakerData.labels;
    labelIndex = Math.max(0, Math.min(labels.length - 1, i));
    const st = slideState(labelIndex, labels.length, 'Speaker');
    [...$('labelList').children].forEach((s, n) => { s.hidden = n !== labelIndex; });
    $('labelTitle').textContent = st.label;
    $('backLabel').disabled = !st.canBack;
    $('nextLabel').hidden = st.isLast;
    $('saveNames').hidden = !st.isLast;
    [...$('labelDots').children].forEach((d, n) => d.classList.toggle('now', n === labelIndex));
    if (focus) {
      $('labelLive').textContent = st.label;
      if (focus === 'input') selects[labels[labelIndex].label].focus();
      else $('labelList').children[labelIndex].querySelector('label').focus();
    }
  };
  const fill = async () => {
    const res = await ctx.get(sUrl());
    if (!res.ok) { $('speakersStatus').textContent = 'The speakers did not load. Reload the page.'; return; }
    speakerData = await res.json();
    for (const k of Object.keys(setByYou)) delete setByYou[k];
    $('labelList').replaceChildren(...speakerData.labels.map((l, n) => labelSlide(l, speakerData.attendees, n)));
    $('labelDots').replaceChildren(...speakerData.labels.map(() => Object.assign(document.createElement('span'), { className: 'dot' })));
    redraw();
    markSet();
    showLabel(0, false);
  };
  const update = async (r) => {
    const on = r.state === 'AwaitingSpeakers';
    el.hidden = !on;
    if (!on) { speakerData = null; return; }
    if (speakerData) return;
    el.classList.add('pending'); // reserve the space for a late answer
    try { await fill(); } finally { el.classList.remove('pending'); }
  };

  const nextLabel = (focus = 'input') => { setByYou[speakerData.labels[labelIndex].label] = choice[speakerData.labels[labelIndex].label]; redraw(); markSet(); showLabel(labelIndex + 1, focus); };
  const send = async (path, body) => {
    ctx.player.stop();
    $('saveNames').disabled = $('skipNames').disabled = true;
    try {
      const res = await sendJson(path, body);
      $('speakersStatus').textContent = res.ok ? '' : 'The names were not saved. Try again.';
      if (res.ok) { celebrate('saved', $('saveNames')); speakerData = null; await ctx.poll(); }
    } catch {
      $('speakersStatus').textContent = 'The names were not saved. Try again.';
    } finally {
      $('saveNames').disabled = $('skipNames').disabled = false;
    }
  };
  $('backLabel').addEventListener('click', () => showLabel(labelIndex - 1, 'input'), { signal });
  $('nextLabel').addEventListener('click', () => nextLabel(), { signal });
  $('saveNames').addEventListener('click', () => send('', namesPayload(choice)), { signal });
  $('skipNames').addEventListener('click', () => send('/skip'), { signal });
  swipeable($('labelList'), (d) => (d > 0 ? nextLabel('label') : showLabel(labelIndex - 1, 'label')), signal);
  document.addEventListener('keydown', (e) => {
    if (!speakerData || el.hidden) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.closest?.('#speakers')) {
      e.preventDefault();
      if (labelIndex < speakerData.labels.length - 1) nextLabel(); else $('saveNames').click();
      return;
    }
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.closest('textarea, input, select')) return;
    showLabel(labelIndex + (e.key === 'ArrowRight' ? 1 : -1), 'label');
  }, { signal });
  return { el, update, destroy() {} };
};
