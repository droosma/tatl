// The questions card: a carousel of the questions Claude asks, each with its transcript lines and an answer field.
import { viewModel, contextTranscript } from '/lib/status.js';
import { answersPayload, contextLabel, kindLabel, snippets, widen, slideState } from '/lib/questions.js';
import { celebrate } from '/lib/fairy.js';
import { html, ctxLine, swipeable } from '/lib/recording/dom.js';

const MARKUP = `<section id="questions" class="card" hidden>
  <div class="label-row"><h2>Questions <span class="count" id="questionCount"></span></h2><button type="button" class="info" aria-label="About Questions" popovertarget="tip-questions"><span aria-hidden="true">i</span></button></div>
  <p id="keptAnswers" class="muted" hidden></p>
  <form id="answersForm">
    <div class="carousel-head"><strong id="slideLabel"></strong><span id="dots" class="dots" aria-hidden="true"></span></div>
    <p id="slideLive" class="vh" role="status" aria-live="polite"></p>
    <div id="questionList" class="carousel"></div>
    <p class="tip" id="tip-questions" popover>Leave a field empty, or type unknown, to keep a question open.</p>
    <p class="keys"><kbd>Ctrl+Enter</kbd> next question, saves on the last one</p>
    <div class="actions"><button type="button" id="backSlide">Back</button><button type="button" id="nextSlide" class="primary">Next</button><button class="primary" type="submit" id="saveAnswers">Save answers and finish</button><button type="button" id="skipAnswers">Skip all</button></div>
  </form>
  <p id="answersStatus" role="alert"></p>
</section>`;

export const questions = (ctx) => {
  const el = html(MARKUP);
  const $ = (id) => el.querySelector('#' + id);
  const { signal } = ctx;
  // Question and context text come from the model and the transcript: textContent only.
  let questionCount = 0, slide = 0, current = {};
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
      box.append(...q.context.map((c) => ctxLine(c.line, c.text, (q.lines ?? []).includes(c.line))));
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
  const showSlide = (i, focus) => { // focus: 'input' (answer field), 'label' (arrows, swipe) or falsy
    const count = questionCount;
    slide = Math.max(0, Math.min(count - 1, i));
    const st = slideState(slide, count);
    [...$('questionList').children].forEach((q, n) => { q.hidden = n !== slide; });
    $('slideLabel').textContent = st.label;
    $('backSlide').disabled = !st.canBack;
    $('nextSlide').hidden = st.isLast;
    $('saveAnswers').hidden = !st.isLast;
    [...$('dots').children].forEach((d, n) => { d.classList.toggle('now', n === slide); });
    if (focus) {
      $('slideLive').textContent = st.label;
      if (focus === 'input') { const a = $('answer' + slide); a.focus(); a.setSelectionRange(a.value.length, a.value.length); }
      else $('questionList').children[slide].querySelector('label').focus();
    }
  };
  const markAnswered = () => [...$('dots').children].forEach((d, n) => d.classList.toggle('done', $('answer' + n).value.trim() !== ''));
  const fill = async () => {
    const res = await ctx.get(ctx.url() + '/questions');
    if (!res.ok) { $('answersStatus').textContent = 'The questions did not load. Reload the page.'; return; }
    const { questions: list, keptAnswers = 0 } = await res.json();
    $('keptAnswers').hidden = !(keptAnswers > 0 && list.length);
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
    questionCount = list.length;
    $('questionCount').textContent = questionCount;
    $('questionList').replaceChildren(...list.map((q, i) => {
      const div = document.createElement('div');
      div.className = 'slide';
      const kind = div.appendChild(document.createElement('span'));
      kind.className = 'chip tone-attn q-kind';
      kind.textContent = kindLabel(q.kind, q.changes);
      const label = div.appendChild(document.createElement('label'));
      label.className = 'q-text';
      label.htmlFor = 'answer' + i;
      label.tabIndex = -1;
      label.textContent = q.text;
      if (q.why) {
        const why = div.appendChild(document.createElement('p'));
        why.className = 'tattle q-why';
        why.textContent = 'Psst. ' + q.why;
      }
      div.appendChild(ctxWindow(q));
      const area = div.appendChild(document.createElement('textarea'));
      area.id = 'answer' + i;
      area.addEventListener('input', markAnswered);
      return div;
    }));
    $('dots').replaceChildren(...list.map(() => Object.assign(document.createElement('span'), { className: 'dot' })));
    showSlide(0, false);
  };
  const update = async (r) => {
    current = r;
    const on = viewModel(r).showQuestions;
    el.hidden = !on;
    if (!on || questionCount) return;
    el.classList.add('pending'); // reserve the space for a late answer
    try { await fill(); } finally { el.classList.remove('pending'); }
  };

  const send = async (answers) => {
    $('saveAnswers').disabled = $('skipAnswers').disabled = true;
    try {
      const res = await ctx.fetch(ctx.url() + '/answers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }) });
      $('answersStatus').textContent = res.ok ? '' : 'The answers were not saved. Try again.';
      if (res.ok) { celebrate('saved', $('saveAnswers')); questionCount = 0; transcriptLines = undefined; await ctx.poll(); }
    } catch {
      $('answersStatus').textContent = 'The answers were not saved. Try again.';
    } finally {
      $('saveAnswers').disabled = $('skipAnswers').disabled = false;
    }
  };
  $('backSlide').addEventListener('click', () => showSlide(slide - 1, 'input'), { signal });
  $('nextSlide').addEventListener('click', () => showSlide(slide + 1, 'input'), { signal });
  $('answersForm').addEventListener('submit', (event) => {
    event.preventDefault();
    send(answersPayload([...el.querySelectorAll('#questionList textarea')].map((t) => t.value)).answers);
  }, { signal });
  $('skipAnswers').addEventListener('click', () => send(Array(questionCount).fill(null)), { signal });
  document.addEventListener('keydown', (e) => {
    if (el.hidden || !questionCount) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.closest?.('#questions')) {
      e.preventDefault();
      if (slide < questionCount - 1) showSlide(slide + 1, 'input'); else $('answersForm').requestSubmit();
      return;
    }
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key) || e.target.closest('textarea, input, select')) return;
    showSlide(slide + (e.key === 'ArrowRight' ? 1 : -1), 'label');
  }, { signal });
  swipeable($('questionList'), (d) => showSlide(slide + d, 'label'), signal);
  return { el, update, destroy() {} };
};
