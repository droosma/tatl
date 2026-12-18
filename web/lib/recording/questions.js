// The questions card: one column, one open question; a press on a ready answer opens the next.
import { viewModel, contextTranscript } from '/lib/status.js';
import { answersPayload, contextLabel, kindLabel, snippets, widen } from '/lib/questions.js';
import { celebrate } from '/lib/fairy.js';
import { html, ctxLine } from '/lib/recording/dom.js';

const MARKUP = `<section id="questions" class="card q-card" hidden>
  <div class="label-row"><h2 id="questionsTitle" tabindex="-1"></h2><button type="button" class="info" aria-label="About Questions" popovertarget="tip-questions"><span aria-hidden="true">i</span></button></div>
  <p id="keptAnswers" class="muted" hidden></p>
  <p class="tip" id="tip-questions" popover>Leave a question open, or press I don't know, and it stays open in the text.</p>
  <p id="slideLive" class="vh" role="status" aria-live="polite"></p>
  <div id="questionList" class="q-list"></div>
  <div class="actions q-write"><button type="button" class="primary" id="saveAnswers">Write the final version</button><span id="openText" class="muted"></span></div>
  <p class="keys"><kbd>Ctrl+Enter</kbd> next question, writes on the last one</p>
  <p id="answersStatus" role="alert"></p>
</section>`;

const UNKNOWN = 'unknown';
const title = (left) => (left === 0 ? 'That is all I wanted to know' : left === 1 ? 'One question left' : left + ' questions for you');
const stays = (n) => (n === 0 ? '' : n === 1 ? 'One question stays open.' : n + ' questions stay open.');

export const questions = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  // Question and context text come from the model and the transcript: textContent only.
  let list = [], answers = [], drafts = [], open = 0, current = {}, filling = null;
  let transcriptLines; // undefined: not fetched yet; null: the fetch failed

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
      more.textContent = 'More around ' + contextLabel(first.refs[0]);
      let s = first;
      const draw = () => lines.replaceChildren(...Array.from({ length: s.to - s.from + 1 }, (_, i) => ctxLine(s.from + i, transcriptLines[s.from + i - 1], s.refs.includes(s.from + i))));
      more.addEventListener('click', () => { s = widen(s, total); draw(); });
      draw();
    }
    return box;
  };
  // The last thing the owner did wins: a chip, Enter, or any typing sets answers[i]. Writing sends answers as they are.
  const status = () => {
    const left = answers.filter((a) => a == null).length;
    $('questionsTitle').textContent = title(left);
    $('openText').textContent = stays(answers.filter((a) => a == null || a === UNKNOWN).length);
  };
  const nextOpen = (from) => [...list.keys()].map((n) => (from + 1 + n) % list.length).find((n) => answers[n] == null) ?? -1;
  const answer = (i, text) => {
    answers[i] = text;
    drafts[i] = text === UNKNOWN ? '' : text;
    open = nextOpen(i);
    render(open >= 0 ? 'open' : 'write');
  };
  const row = (q, i) => {
    const isOpen = open === i;
    const sec = document.createElement('section');
    sec.className = 'q-item' + (isOpen ? ' open' : '');
    const head = sec.appendChild(document.createElement('button'));
    head.type = 'button'; head.className = 'q-head';
    head.setAttribute('aria-expanded', String(isOpen));
    head.addEventListener('click', () => { open = isOpen ? -1 : i; render(isOpen ? '' : 'open'); });
    head.appendChild(document.createElement('span')).textContent = q.text;
    const given = head.appendChild(document.createElement('span'));
    given.className = 'q-given';
    if (!isOpen && answers[i] != null) given.textContent = answers[i] === UNKNOWN ? 'I don’t know' : answers[i];
    if (!isOpen) return sec;
    const body = sec.appendChild(document.createElement('div'));
    body.className = 'q-body';
    body.appendChild(document.createElement('span')).className = 'q-kind-text muted';
    body.lastChild.textContent = kindLabel(q.kind, q.changes);
    if (q.why) body.appendChild(document.createElement('p')).className = 'q-why-text muted';
    if (q.why) body.lastChild.textContent = q.why;
    const lines = body.appendChild(document.createElement('div'));
    lines.className = 'q-lines';
    const line = (q.lines ?? [])[0];
    if (line) lines.appendChild(ctx.player.playButton(line, lines, $('answersStatus'), '', 'transcript'));
    lines.appendChild(ctxWindow(q));
    const chips = body.appendChild(document.createElement('div'));
    chips.className = 'q-chips';
    for (const label of [...(q.options ?? []), "I don’t know"]) {
      const b = chips.appendChild(document.createElement('button'));
      const v = label === "I don’t know" ? UNKNOWN : label;
      b.type = 'button'; b.className = 'q-chip'; b.textContent = label;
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
    input.addEventListener('input', () => { drafts[i] = input.value; answers[i] = input.value.trim() || null; status();
      for (const c of chips.children) c.setAttribute('aria-pressed', String(answers[i] === c.dataset.v)); });
    const go = form.appendChild(document.createElement('button'));
    go.type = 'submit'; go.textContent = 'Answer';
    form.addEventListener('submit', (e) => { e.preventDefault(); if (input.value.trim()) answer(i, input.value.trim()); });
    return sec;
  };
  const render = (focus) => { // focus: 'open' (the open question), 'write' or falsy
    ctx.player.reset();
    status();
    $('questionList').replaceChildren(...list.map(row));
    if (!focus) return;
    $('slideLive').textContent = $('questionsTitle').textContent;
    if (focus === 'write') $('saveAnswers').focus();
    else el.querySelector('.q-item.open .q-chip, .q-item.open input')?.focus();
  };
  const fill = async () => {
    const res = await ctx.get(ctx.url() + '/questions');
    if (!res.ok) { $('answersStatus').textContent = 'The questions did not load. Reload the page.'; return; }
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
    render();
  };
  const update = async (r) => {
    current = r;
    const on = viewModel(r).showQuestions;
    el.hidden = !on;
    if (!on || list.length) return; // a live update never closes the open question or clears a text
    if (filling) return filling; // a slow first load: do not start a second one
    el.classList.add('pending'); // reserve the space for a late answer
    filling = fill().finally(() => { filling = null; el.classList.remove('pending'); });
    return filling;
  };

  $('saveAnswers').addEventListener('click', async () => {
    const btn = $('saveAnswers');
    btn.disabled = true;
    try {
      const res = await ctx.fetch(ctx.url() + '/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(answersPayload(list.map((_, i) => answers[i] ?? ''))) });
      $('answersStatus').textContent = res.ok ? '' : 'The answers were not saved. Try again.';
      if (res.ok) { celebrate('saved', btn); list = []; transcriptLines = undefined; await ctx.poll(); ctx.saved(); }
    } catch {
      $('answersStatus').textContent = 'The answers were not saved. Try again.';
    } finally {
      btn.disabled = false;
    }
  }, { signal });
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || !list.length) return;
    e.preventDefault();
    if (open < 0 || open === list.length - 1) { $('saveAnswers').click(); return; }
    open += 1; // the typed text or present answer stays as it is; an empty one stays open
    render('open');
  }, { signal });
  return { el, update, destroy() {}, dirty: () => !el.hidden && list.length > 0 && (answers.some((a) => a != null) || drafts.some((d) => d.trim())) };
};
