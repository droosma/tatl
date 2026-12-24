// Questions: one is open, she sits at it. An answer goes to her, she nods and takes you to the next one. After the last she waits at the button.
import { h, fill, button, icon, clip, heading, perch, field, actionBar } from '../kit.js';
import { run, follow, gone, head, handOver, questionsOf, UNKNOWN, said, onCtrlEnter } from '../work.js';

const title = (n) => n === 0 ? 'That is all I wanted to know' : n === 1 ? 'One question left' : `${n} questions for you`;

export default {
  route: 'questions', title: 'Questions', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id, auto }) {
    const { store } = ctx, rec = store.get(id); if (!rec) return gone(root, ctx);
    const list = questionsOf(store, rec, auto), phone = ctx.size() === 'phone', box = h('div.q-list'), h2 = heading(' ', h('span.meta')), barPerch = perch(40), wide = {}; let at = list.findIndex((q) => !q.answer), rows = [], write;

    const nextOpen = (i) => [...list.keys()].map((k) => (i + 1 + k) % list.length).find((k) => !list[k].answer) ?? -1;
    function answer(i, text, from) {
      list[i].answer = text; list[i].draft = text === UNKNOWN ? '' : text; if (from) handOver(ctx, from); ctx.fairy.act('nod'); at = nextOpen(i); paint(true); ctx.announce(h2.firstChild.textContent);
      if (at < 0) { ctx.seat(barPerch, 'ask'); write.focus({ preventScroll: true }); } else { ctx.seat(rows[at].spot, 'ask'); rows[at].querySelector('.q-answers button')?.focus({ preventScroll: true }); rows[at].scrollIntoView({ block: 'nearest', behavior: ctx.still() ? 'auto' : 'smooth' }); }
    }
    const finish = () => { ctx.fairy.act('nod'); const n = list.filter((q) => q.answer && q.answer !== UNKNOWN).length; const joy = ctx.size() === 'desk' && !ctx.still() && store.needs().length === 1 ? 2700 : 0; /* the last one that needed you: she goes to the strip first */ run(store, rec.id, 'Finalizing', { ms: (n ? 1500 + n * 2300 : 5600) + joy }); };

    /* what was said around it */
    function quote(q, spot) {
      const lines = h('div.q-lines'), c = clip({ label: 'this part', seconds: 6, seed: q.line + 4, wave: false, onPlay: () => { ctx.seat(spot, 'listen'); lines.classList.add('playing'); }, onStop: () => { lines.classList.remove('playing'); if (spot.isConnected) ctx.seat(spot, 'ask'); }, onLevel: ctx.fairy.hear });
      const from = Math.max(1, q.context[0].n - (wide[q.id] ?? 0)), to = Math.min(store.transcript.length, q.context.at(-1).n + (wide[q.id] ?? 0)), full = from === 1 && to === store.transcript.length;
      fill(lines, store.transcript.slice(from - 1, to).map((l) => h('p', { class: l.n === q.line ? 'cited' : '' }, h('b', l.who), ' ', l.text)), !full && button({ label: 'Show more around it', kind: 'text', onClick: () => { wide[q.id] = (wide[q.id] ?? 0) + 3; const a = quote(q, spot); el.replaceWith(a); (a.querySelector('.btn') ?? a.querySelector('button')).focus({ preventScroll: true }); } }));
      const el = h('div.q-quote', c.play, lines); return el;
    }
    function row(q, i) {
      const on = i === at, spot = perch(40), given = q.answer != null, num = h('span.q-mark', { class: given ? 'done' : '', 'aria-hidden': 'true' }, given && !on ? icon('check', 18) : on ? null : String(i + 1));
      const top = h('button.q-head', { 'aria-expanded': String(on), onclick: () => { at = on ? -1 : i; paint(true); rows[i].querySelector('.q-head').focus({ preventScroll: true }); ctx.seat(at >= 0 ? rows[at].spot : barPerch, 'ask'); } }, h('span.q-text', q.text), given && !on && h('span.q-given', said(q.answer)));
      const el = h('section.q-item', { class: `${on ? 'on' : ''} ${given ? 'given' : ''}`, 'data-mood': 'ask' }, h('div.q-lead', num, spot), h('div.q-main', top)); el.spot = spot; if (!on) return el;
      const mine = field({ label: `Your answer to: ${q.text}`, hideLabel: true, placeholder: 'Or say it in your own words', value: given && !q.options.includes(q.answer) && q.answer !== UNKNOWN ? q.answer : q.draft && !q.options.includes(q.draft) ? q.draft : '', cls: 'q-own', onEnter: (v) => v.trim() && answer(i, v.trim(), mine), onInput: (v) => { q.draft = v; const had = q.answer; q.answer = v.trim() ? v.trim() : null; send.hidden = !v.trim(); for (const b of opts.children) b.setAttribute('aria-pressed', 'false'); if (!had !== !q.answer) status(); }, end: button({ label: 'Answer', kind: 'tonal', onClick: () => answer(i, mine.control.value.trim(), send) }) }), send = mine.querySelector('.btn'); send.hidden = !mine.control.value.trim();
      mine.control.addEventListener('focus', () => ctx.fairy.lookAt(mine)); mine.control.addEventListener('blur', () => ctx.fairy.lookAt(null));
      const opts = h('div.q-answers', q.options.map((o) => { const b = button({ label: o, 'aria-pressed': String(q.answer === o), onClick: () => answer(i, o, b) }); return b; }), button({ label: 'I don’t know', kind: 'text', 'aria-pressed': String(q.answer === UNKNOWN), onClick: (e) => answer(i, UNKNOWN, e.currentTarget) }));
      el.lastChild.append(h('div.q-body', h('p.meta', `${q.why} ${q.changes}`), quote(q, spot), opts, mine)); return el;
    }
    function status() {
      const left = list.filter((q) => !q.answer).length, stay = list.filter((q) => !q.answer || q.answer === UNKNOWN).length, some = left < list.length;
      h2.firstChild.textContent = title(left); h2.lastChild.textContent = left && left < list.length ? `${list.length - left} of ${list.length} answered` : '';
      write = button({ label: some ? 'Write the final version' : 'Write it without answers', kind: some ? 'primary' : 'tonal', cls: 'grow', onClick: finish });
      ctx.bar(actionBar({ status: some && stay ? (stay === 1 ? '1 question stays open in the text.' : `${stay} questions stay open in the text.`) : '', actions: [barPerch, write] }));
    }
    function paint(move) { rows = list.map(row); fill(box, rows); if (move && at >= 0) { const b = rows[at].querySelector('.q-body'); b.classList.add('enter'); b.style.setProperty('--dy', '-6px'); } status(); }

    head(root, ctx, rec); root.append(h('div.q-page', { 'data-move': '' }, h2, rec.kept ? h('p.meta', `I kept your ${rec.kept} earlier ${rec.kept === 1 ? 'answer' : 'answers'}.`) : null, box, ctx.size() === 'desk' && h('p.work-keys', h('kbd', 'Ctrl'), ' + ', h('kbd', 'Enter'), ' goes to the next question, and writes after the last one')));
    paint(); ctx.seat(at >= 0 ? rows[at].spot : barPerch, 'ask');
    onCtrlEnter(ctx, () => { if (at < 0 || at === list.length - 1) return write.click(); at += 1; paint(true); ctx.seat(rows[at].spot, 'ask'); rows[at].querySelector('.q-answers button')?.focus(); });
    if (auto) [1500, 3200, 4900].forEach((ms, k) => ctx.later(() => rows[at]?.querySelector('.q-answers button')?.click(), ms)); // the story presses for you
    follow(ctx, rec, 'questions', root);
  },
};
