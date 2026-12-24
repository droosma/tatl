// She corrects and writes. Correcting: she goes from wrong word to wrong word. Writing: the page fills from the end of her pen. The final version: she carries your answers into the text.
import { h, voice, perch, prose, icon } from '../kit.js';
import { info } from '../data.js';
import { textOf } from '../words.js';
import { goOn, progress, follow, frames, gone, head, stepLine, carry, questionsOf, UNKNOWN, said } from '../work.js';

const placed = new WeakMap(); // recording -> answers that are in the text already

export default {
  route: 'write', title: 'Writing', area: 'At work', layout: 'split', group: 'work',
  render(root, ctx, { id }) {
    const { store } = ctx, rec = store.get(id); if (!rec) return gone(root, ctx);
    goOn(store, rec, rec.id === 'write' ? { ms: 12000 } : undefined);
    const line = stepLine(ctx, rec, { room: 50, seat: 40 }), body = h('div.write-body', { 'data-move': '' }), fix = rec.state === 'Correcting';
    const word = !fix && store.types.find((t) => t.id === rec.typeId)?.says, talk = rec.state === 'Writing' && word && word !== 'Writing it up' ? `${word}.` : info(rec).voice;
    head(root, ctx, rec); root.append(h('section.work-stage.low', { 'data-mood': 'think', 'aria-label': 'What I do now' }, line, h('div.stage-say', voice(talk, true), h('p.meta', 'You can leave. I keep working.'))), body);
    line.set(info(rec).step ?? 4, 0); ctx.seat(line.perch, 'think');
    const clock = { t: 0 }, part = () => progress(rec) ?? Math.min(0.98, clock.t / 6);
    let next = 0; frames(ctx, (t) => { clock.t = t; if (t > next) { next = t + 0.12; if (rec.state !== 'Done') line.set(info(rec).step ?? 4, part()); } });
    if (fix) correct(ctx, rec, body, part); else compose(ctx, rec, body, part, line);
    follow(ctx, rec, 'write', root, { before: (s) => { if (s !== 'Done') return 0; line.finish(); ctx.seat(line.perch, 'done'); body.classList.add('told'); return ctx.still() ? 0 : 900; }, changed: () => ctx.refresh() });
  },
};

/* ---------- correcting ---------- */
function correct(ctx, rec, body, part) {
  const { store } = ctx, wrong = store.corrections.map((c) => ({ ...c })).sort((a, b) => a.n - b.n), rows = store.transcript.slice(0, 9).map((l) => {
    const c = wrong.find((w) => w.n === l.n), cut = c ? l.text.indexOf(c.after) : -1, spot = perch(40);
    if (c && cut >= 0) { c.word = h('span.mend', c.before); c.spot = spot; } return h('li', spot, h('span.speaker', l.who), h('p', cut >= 0 && c ? [l.text.slice(0, cut), c.word, l.text.slice(cut + c.after.length)] : l.text));
  }), todo = wrong.filter((w) => w.word), n = todo.length;
  body.append(h('h2', 'Word for word'), h('ol.fix-list', rows)); let at = -1;
  const right = (w) => { if (w.done) return; w.done = true; w.word.textContent = w.after; w.word.classList.add('right'); };
  frames(ctx, () => { // each word has its own part of the time: she goes there, then it is right
    const p = (part() - 0.12) / 0.84 * n, k = Math.min(n - 1, Math.floor(p)); if (p < 0) return; for (let i = 0; i < n; i++) if (p > i + 0.72) right(todo[i]);
    if (k !== at) { at = k; ctx.seat(todo[k].spot, 'think'); ctx.fairy.lookAt(todo[k].word); }
  });
  ctx.onLeave(() => ctx.fairy.lookAt(null));
}

/* ---------- writing ---------- */
/** The page to come: the headings, and strokes with the length of the words. */
function strokes(blocks) {
  const el = prose(blocks), parts = []; let now = null; el.setAttribute('aria-hidden', 'true'); el.classList.add('strokes'); el.dataset.air = ''; // strokes are no text: she flies straight over them
 
  const wrap = (node) => { for (const n of [...node.childNodes]) { if (n.nodeType !== 3) { wrap(n); continue; } n.replaceWith(...n.data.split(/(\s+)/).filter(Boolean).map((w) => { if (!w.trim()) return w; const s = h('span.w', w); now.words.push(s); return s; })); } };
  for (const b of el.children) { if (b.tagName === 'H2' || !now) parts.push(now = { head: b.tagName === 'H2' ? b : null, words: [] }); if (b.tagName !== 'H2') { b.querySelector('thead')?.classList.add('quiet'); for (const x of b.tagName === 'TABLE' ? b.querySelectorAll('td') : [b]) wrap(x); } }
  return { el, parts };
}
/** A place for her at the end of a word, in the space where nothing is written yet. */
const most = (page) => { const a = page.getBoundingClientRect(), s = page.closest('[data-scroll]')?.getBoundingClientRect(); return s ? s.right - a.left - 48 : a.width - 34; }; // the last place in a line that keeps her whole on the page
function placeAt(page, el, spot = perch(40)) { const a = page.getBoundingClientRect(), b = el.getBoundingClientRect(); spot.classList.add('pen-seat'); if (!spot.isConnected) page.append(spot); spot.style.left = `${Math.min(b.right - a.left + 2, most(page))}px`; spot.style.top = `${b.bottom - a.top - 37}px`; return spot; }

function compose(ctx, rec, body, part, line) {
  const { store } = ctx, { el: page, parts } = strokes(textOf(store, rec)), answers = rec.state === 'Finalizing' ? questionsOf(store, rec).filter((q) => q.answer && q.answer !== UNKNOWN) : []; let at = -1;
  if (answers.length) return deliver(ctx, rec, body, page, parts, answers);
  body.append(page);
  /** She is at the place where the line begins: only then it begins. Without her (still, or below the fold) or when she is late, it does not wait. */
  const near = (s, late) => { const f = ctx.fairy.state(); if (late || ctx.still() || !f || !s.spot || s.far) return true; const a = ctx.app.getBoundingClientRect(), b = s.spot.getBoundingClientRect(); return Math.hypot(b.left + b.width / 2 - a.left - f.x, b.bottom - a.top - 12 - f.y) < 40; };
  frames(ctx, () => { // one part after the other: she flies to its first line, writes it, and the rest runs from it
    const p = (part() - 0.07) / 0.9 * parts.length, k = Math.min(parts.length - 1, Math.floor(p)); if (p < 0) return;
    parts.forEach((s, i) => { if (s.from === undefined && i <= at && near(s, i < k || p > i + 0.62)) s.from = Math.min(p, i + 0.7); const u = s.from === undefined ? 0 : (p - s.from) / (i + 0.97 - s.from), n = u <= 0 ? 0 : Math.ceil(Math.min(1, u) * s.words.length); s.head?.classList.toggle('in', s.from !== undefined); if (n !== s.n) { s.words.forEach((w, j) => w.classList.toggle('in', j < n)); s.n = n; if (i === k && s.spot && n) { const w = s.words[n - 1]; if (Math.abs(w.getBoundingClientRect().top - s.words[0].getBoundingClientRect().top) < 4) placeAt(page, w, s.spot); } } });
    if (k !== at) { at = k; const s = parts[k], w = s.words[0]; s.spot = placeAt(page, w); s.spot.style.left = `${Math.max(0, w.getBoundingClientRect().left - page.getBoundingClientRect().left - 4)}px`; s.far = w.getBoundingClientRect().bottom > ctx.scroller.getBoundingClientRect().bottom - 6; ctx.seat(s.far ? line.perch : s.spot, 'think'); } // below the fold: she writes from the step line
  });
}

/* ---------- the final version, with your answers ---------- */
function deliver(ctx, rec, body, page, parts, answers) {
  const did = placed.get(rec) ?? new Set(); placed.set(rec, did); for (const s of parts) { s.head?.classList.add('in'); for (const w of s.words) w.classList.add('in'); } page.classList.add('draft');
  const slips = answers.map((q) => { const spot = perch(40), li = h('li', { class: did.has(q.id) ? 'taken' : '' }, spot, h('span.slip', q.answer), h('span.meta', q.text), h('span.took', { 'aria-hidden': 'true' }, icon('check', 18))); return { q, spot, li, slip: li.children[1] }; });
  body.append(h('section.slips', h('h2', answers.length === 1 ? 'Your answer goes in' : 'Your answers go in'), h('ul', slips.map((s) => s.li))), page);
  /* Where an answer lands: the line that is about it, when you can see that line; else another line in sight, from the last one up. Each answer has its own line. */
  const want = [/regression/, /budget|numbers/i, /first|release|Hendriks/], used = new Set(); let lines = [];
  const look = () => { const low = ctx.scroller.getBoundingClientRect().bottom - 12, all = new Map(); for (const w of page.querySelectorAll('.w')) { const box = w.closest('li, td, p'), y = Math.round(w.getBoundingClientRect().bottom); if (y > low || (box.tagName === 'TD' && box.cellIndex > 0)) continue; const last = all.get(y); all.set(y, { y, box, words: last && last.box === box ? [...last.words, w] : [w] }); } lines = [...all.values()].sort((a, b) => a.y - b.y); if (!lines.length) lines = [{ y: 0, box: page, words: parts[0].words.slice(0, 6) }]; };
  const target = (q) => { const n = Number(q.id.slice(1)) - 1, left = lines.filter((l) => !used.has(l)), a = page.getBoundingClientRect(), roomy = left.filter((l) => l.words.at(-1).getBoundingClientRect().right - a.left < most(page)), free = roomy.length ? roomy : left, t = free.findLast((l) => want[n]?.test(l.box.textContent)) ?? free.at(-1) ?? lines.at(-1); used.add(t); return t; };
  const put = (s, light) => { did.add(s.q.id); s.li.classList.add('taken'); const words = s.to.words.filter((w) => w.isConnected), mark = h('span.answer-in', { class: light ? 'lit' : '' }, said(s.q.answer)); words.at(-1).after(mark); let room = mark.offsetWidth; while (room > 0 && words.length > 1) { const w = words.pop(); room -= w.offsetWidth + 4; w.remove(); } };
  requestAnimationFrame(() => {
    look(); slips.forEach((s) => { s.to = target(s.q); if (did.has(s.q.id)) put(s); }); const left = slips.filter((s) => !did.has(s.q.id)); if (ctx.still()) return left.forEach((s) => put(s));
    const go = (i) => { const s = left[i]; if (!s) return ctx.later(() => ctx.fairy.act('nod'), 300); ctx.seat(s.spot, 'think'); ctx.fairy.lookAt(null);
      ctx.later(() => { const end = s.to.words.findLast((w) => w.isConnected); s.li.classList.add('taken'); const spot = placeAt(page, end); ctx.seat(spot, 'think'); carry(ctx, s.q.answer, () => { put(s, true); ctx.later(() => go(i + 1), 260); }); }, i ? 940 : 1000); };
    ctx.later(() => ctx.free(() => go(0)), 260); // on a desktop she may still be at the strip: the last one was answered
  });
}
