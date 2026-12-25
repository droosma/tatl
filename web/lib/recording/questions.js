// The questions: a list with hairlines without a frame, one open question. She sits in front of it; an answer gets a nod and opens the
// next one. The bar with the button stands apart: the view puts it at its end, so it stays in sight.
import { viewModel, contextTranscript } from '/lib/status.js';
import { answersPayload, changesText, contextLabel, snippets, widen } from '/lib/questions.js';
import { celebrate } from '/lib/fairy.js';
import { html, ctxLine } from '/lib/recording/dom.js';
import { light } from '/lib/light-boot.js';

const MARKUP = `<section id="questions" class="card q-card" hidden>
  <div class="label-row"><h2 id="questionsTitle" tabindex="-1"></h2><button type="button" class="info" aria-label="About Questions" popovertarget="tip-questions"><span aria-hidden="true">i</span></button><span id="answeredText" class="muted"></span></div>
  <p id="keptAnswers" class="muted" hidden></p>
  <p class="tip" id="tip-questions" popover>Leave a question open, or press I don't know, and it stays open in the text.</p>
  <p id="slideLive" class="vh" role="status" aria-live="polite"></p>
  <div id="questionList" class="q-list"></div>
  <p class="keys"><kbd>Ctrl+Enter</kbd> next question, writes on the last one</p>
</section>`;
const BAR = `<div class="q-write view-bar" hidden><p id="answersStatus" role="alert"></p><span id="openText" class="muted"></span><span id="writeSeat" class="q-perch" data-perch aria-hidden="true"></span><button type="button" id="saveAnswers">Write it without answers</button></div>`;

const UNKNOWN = 'unknown';
const title = (left) => (left === 0 ? 'That is all I wanted to know' : left === 1 ? 'One question left' : left + ' questions for you');
const stays = (n) => (n === 0 ? '' : n === 1 ? '1 question stays open.' : n + ' questions stay open.');

export const questions = (ctx) => {
  const el = html(MARKUP), bar = html(BAR);
  const $ = (id) => el.querySelector('#' + id) ?? bar.querySelector('#' + id);
  const { signal } = ctx;
  // Question and context text come from the model and the transcript: textContent only.
  let list = [], answers = [], drafts = [], open = 0, current = {}, filling = null;
  let transcriptLines; // undefined: not fetched yet; null: the fetch failed

  // What was said around it: one snippet per cited line.
  const ctxWindow = (q) => {
    const box = document.createElement('div');
    box.className = 'ctx-box';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Transcript lines');
    box.tabIndex = 0;
    const total = transcriptLines?.length ?? 0;
    const snips = snippets(q.lines ?? [], total);
    if (!snips.length) { // old-format draft or no transcript: the lines from /questions, fixed
      box.append(...(q.context ?? []).map((c) => ctxLine(c.line, c.text, (q.lines ?? []).includes(c.line))));
      return box;
    }
    for (const first of snips) {
      const snip = box.appendChild(document.createElement('div'));
      snip.className = 'snip';
      const lines = snip.appendChild(document.createElement('div'));
      const more = snip.appendChild(document.createElement('button'));
      more.type = 'button'; more.className = 'quiet';
      more.textContent = 'Show more around it';
      if (snips.length > 1) more.setAttribute('aria-label', 'Show more around it, ' + contextLabel(first.refs[0]));
      let s = first;
      const draw = () => {
        lines.replaceChildren(...Array.from({ length: s.to - s.from + 1 }, (_, i) => ctxLine(s.from + i, transcriptLines[s.from + i - 1], s.refs.includes(s.from + i))));
        more.hidden = s.from === 1 && s.to === total;
      };
      more.addEventListener('click', () => { s = widen(s, total); draw(); if (more.hidden) box.focus(); });
      draw();
    }
    return box;
  };
  // She sits in front of the open question, else in front of the button. An answer gets a nod.
  let seated = false;
  const sit = (el, mood, options) => { seated = !!el; light.then(({ seat }) => { if (!signal.aborted) seat(el, mood, options); }); };
  const place = (nod) => sit(el.querySelector('.q-item.open .q-perch') ?? $('writeSeat'), 'ask', nod ? { act: 'nod' } : undefined);

  // The last thing the owner did wins: an answer button, Enter, or any typing sets answers[i]. Writing sends answers as they are.
  const status = () => {
    const left = answers.filter((a) => a == null).length;
    const some = left < list.length;
    $('questionsTitle').textContent = title(left);
    $('answeredText').textContent = left && some ? `${list.length - left} of ${list.length} answered` : '';
    $('openText').textContent = some ? stays(answers.filter((a) => a == null || a === UNKNOWN).length) : '';
    const btn = $('saveAnswers'), label = some ? 'Write the final version' : 'Write it without answers';
    if (btn.dataset.label) btn.dataset.label = label; // it reads "Saved" for a moment: the label comes after
    else btn.textContent = label;
    btn.classList.toggle('primary', some);
  };
  const nextOpen = (from) => [...list.keys()].map((n) => (from + 1 + n) % list.length).find((n) => answers[n] == null) ?? -1;
  const answer = (i, text) => {
    answers[i] = text;
    drafts[i] = text === UNKNOWN ? '' : text;
    open = nextOpen(i);
    render(open >= 0 ? 'open' : 'write', true);
  };
  const row = (q, i) => {
    const isOpen = open === i, given = answers[i] != null;
    const sec = document.createElement('section');
    sec.className = 'q-item' + (isOpen ? ' open' : '') + (given ? ' given' : '');
    if (isOpen) sec.dataset.mood = 'ask';
    const lead = sec.appendChild(document.createElement('div'));
    lead.className = 'q-lead';
    lead.setAttribute('aria-hidden', 'true');
    const mark = lead.appendChild(document.createElement('span'));
    if (isOpen) { mark.className = 'q-perch'; mark.dataset.perch = ''; }
    else { mark.className = 'q-mark'; mark.textContent = given ? '' : String(i + 1); }
    const main = sec.appendChild(document.createElement('div'));
    main.className = 'q-main';
    const head = main.appendChild(document.createElement('button'));
    head.type = 'button'; head.className = 'q-head';
    head.setAttribute('aria-expanded', String(isOpen));
    head.addEventListener('click', () => { open = isOpen ? -1 : i; render(isOpen ? '' : 'open'); if (isOpen) $('questionList').children[i].querySelector('.q-head').focus(); });
    head.appendChild(document.createElement('span')).textContent = q.text;
    const said = head.appendChild(document.createElement('span'));
    said.className = 'q-given';
    if (!isOpen && given) said.textContent = answers[i] === UNKNOWN ? 'I don’t know' : answers[i];
    if (!isOpen) return sec;
    const body = main.appendChild(document.createElement('div'));
    body.className = 'q-body';
    const why = body.appendChild(document.createElement('p'));
    why.className = 'q-why-text muted';
    why.textContent = [q.why, changesText(q.kind, q.changes)].filter(Boolean).join(' ');
    const line = (q.lines ?? [])[0];
    if (line || q.context?.length) {
      const lines = body.appendChild(document.createElement('div'));
      lines.className = 'q-lines';
      if (line) lines.appendChild(ctx.player.playButton(line, lines, $('answersStatus'), '', 'transcript'));
      lines.appendChild(ctxWindow(q));
    }
    const chips = body.appendChild(document.createElement('div'));
    chips.className = 'q-chips';
    for (const label of [...(q.options ?? []), "I don’t know"]) {
      const b = chips.appendChild(document.createElement('button'));
      const v = label === "I don’t know" ? UNKNOWN : label;
      b.type = 'button'; b.className = v === UNKNOWN ? 'q-chip quiet' : 'q-chip'; b.textContent = label;
      b.setAttribute('aria-pressed', String(answers[i] === v)); b.dataset.v = v;
      b.addEventListener('click', () => answer(i, v));
    }
    const form = body.appendChild(document.createElement('form'));
    form.className = 'q-own';
    const input = form.appendChild(document.createElement('input'));
    input.id = 'answer' + i; input.type = 'text'; input.placeholder = 'Or say it in your own words';
    const lab = form.insertBefore(document.createElement('label'), input);
    lab.className = 'vh'; lab.htmlFor = input.id; lab.textContent = 'Your answer to: ' + q.text;
    input.value = drafts[i] ?? '';
    const go = form.appendChild(document.createElement('button'));
    go.type = 'submit'; go.textContent = 'Answer'; go.hidden = !input.value.trim();
    input.addEventListener('input', () => { drafts[i] = input.value; answers[i] = input.value.trim() || null; go.hidden = !input.value.trim(); status();
      for (const c of chips.children) c.setAttribute('aria-pressed', String(answers[i] === c.dataset.v)); });
    form.addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim()) answer(i, input.value.trim()); });
    return sec;
  };
  const render = (focus, nod = false) => { // focus: 'open' (the open question), 'write' or falsy
    ctx.player.reset();
    status();
    $('questionList').replaceChildren(...list.map(row));
    place(nod);
    if (!focus) return;
    $('slideLive').textContent = $('questionsTitle').textContent;
    if (focus === 'write') $('saveAnswers').focus();
    else el.querySelector('.q-item.open .q-chip, .q-item.open input')?.focus();
  };
  const fill = async () => {
    const res = await ctx.get(ctx.url() + '/questions');
    if (!res.ok) { bar.hidden = el.hidden; $('answersStatus').textContent = 'The questions did not load. Reload the page.'; return; }
    const { questions: got, keptAnswers = 0 } = await res.json();
    $('keptAnswers').hidden = !(keptAnswers > 0 && got.length);
    $('keptAnswers').textContent = `I kept your ${keptAnswers} earlier answer${keptAnswers === 1 ? '' : 's'}.`;
    if (transcriptLines === undefined) {
      transcriptLines = null;
      try {
        for (const name of contextTranscript(current)) {
          const t = await ctx.get(ctx.url() + '/artifacts/' + name);
          if (t.ok) { transcriptLines = (await t.text()).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'); break; }
        }
      } catch { transcriptLines = null; }
    }
    list = got; answers = got.map(() => null); drafts = got.map(() => ''); open = got.length ? 0 : -1;
    bar.hidden = el.hidden;
    render();
  };
  const update = async (r) => {
    current = r;
    const on = viewModel(r).showQuestions;
    el.hidden = !on;
    if (!on || list.length) bar.hidden = !on; // while the questions load there is nothing to write
    if (!on && seated) sit(null);
    if (!on || list.length) return; // a live update never closes the open question or clears a text
    if (filling) return filling; // a slow first load: do not start a second one
    el.classList.add('pending'); // reserve the space for a late answer
    filling = fill().finally(() => { filling = null; el.classList.remove('pending'); });
    return filling;
  };

  $('saveAnswers').addEventListener('click', async () => {
    const btn = $('saveAnswers');
    btn.disabled = true;
    ctx.answers = answers.filter((a) => a && a !== UNKNOWN); // before the post: a live event can come first
    let saved = false;
    try {
      const res = await ctx.fetch(ctx.url() + '/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answersPayload(list.map((_, i) => answers[i] ?? ''))) });
      saved = res.ok;
      $('answersStatus').textContent = res.ok ? '' : 'The answers were not saved. Try again.';
      if (res.ok) { celebrate('saved', btn); list = []; transcriptLines = undefined; await ctx.poll(); ctx.saved(); }
    } catch {
      $('answersStatus').textContent = 'The answers were not saved. Try again.';
    } finally {
      if (!saved) ctx.answers = [];
      btn.disabled = false;
    }
  }, { signal });
  const keys = (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || !list.length) return;
    e.preventDefault();
    if (open < 0 || open === list.length - 1) { $('saveAnswers').click(); return; }
    open += 1; // the typed text or present answer stays as it is; an empty one stays open
    render('open');
  };
  for (const part of [el, bar]) part.addEventListener('keydown', keys, { signal });
  return { el, bar, update, destroy() {}, dirty: () => !el.hidden && list.length > 0 && (answers.some((a) => a != null) || drafts.some((d) => d.trim())) };
};
