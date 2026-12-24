// Word for word: what she was not sure about, what she corrected, and every line. One row is open at a time; its answers are words, not icons. On a phone they stand under your thumb.
import { h, fill, perch, clip, button, icon, field, tabs, voice, confirmIn, actionBar } from '../kit.js';
import { info } from '../data.js';
import { readingFrame, running, startUpdate, takeNews, changes, REPLACE } from '../reading.js';
import { wordsOf, line, openDoubts, waiting, answer, spot, SAID } from '../words.js';

const places = new WeakMap(); // where you were, per recording
const PARTS = ['unsure', 'fixed', 'all'];

export default {
  route: 'words', title: 'Word for word', area: 'Reading', layout: 'split', group: 'reading',
  render(root, ctx, { id, part }) {
    const { store } = ctx, rec = store.get(id);
    if (!rec) return root.append(h('h1', 'This recording is gone'), h('p.meta', 'It was deleted.'), button({ label: 'All recordings', onClick: () => ctx.go('home') }));
    running(ctx, rec); takeNews(rec);
    const w = wordsOf(store, rec), frame = readingFrame(root, ctx, rec, 'words', { acts: false }), phone = ctx.size() === 'phone', busy = info(rec).mood === 'think';
    if (!w) { frame.body.append(h('div.words-none', voice('I have not written anything down yet.'), h('p.meta', 'The lines appear here when I have listened to all of it.'))); return ctx.seat(null); }
    let at = places.get(w); if (!at) places.set(w, at = { part: w.items.length ? 'unsure' : 'all', active: null, query: '', hit: -1 }); if (PARTS.includes(part)) at.part = part;
    const rows = new Map(), head = h('div.words-head'), says = h('div.words-says'), list = h('ol.words-list'), rest = h('div'), linePerch = perch(40); let typing = null, playing = null, thanks = false, told = '', bar = null;
    const of = (kind) => w.items.filter((i) => i.kind === kind && i.n), item = () => w.items.find((i) => i.id === at.active) ?? null, shown = () => of(at.part === 'fixed' ? 'fix' : 'doubt'), can = !busy;
    const count = () => ({ unsure: openDoubts(w).length, fixed: of('fix').filter((i) => i.state === 'open').length });

    /* ---------- a sentence with its marks ---------- */
    const hits = (text) => { const q = at.part === 'all' ? at.query.trim().toLowerCase() : ''; if (!q) return [text]; const out = []; let from = 0, i; while ((i = text.toLowerCase().indexOf(q, from)) >= 0) { out.push(text.slice(from, i), h('mark.w-hit', text.slice(i, i + q.length))); from = i + q.length; } out.push(text.slice(from)); return out; };
    function sentence(l, items, press) {
      const p = h('p.w-sent'), run = h('span.w-run'), found = items.map((i) => ({ i, s: spot(l.text, i.word) })).filter((x) => x.s).sort((a, b) => a.s[0] - b.s[0]); let from = 0; p.append(run);
      for (const { i, s } of found) {
        if (s[0] < from) continue; run.append(...hits(l.text.slice(from, s[0]))); from = s[1];
        const word = hits(l.text.slice(...s)), open = i.state === 'open', asks = open && i.kind === 'doubt', dot = asks ? /^[.,;:!?…]+/.exec(l.text.slice(from))?.[0] ?? '' : '', on = []; from += dot.length; // the comma or full stop stays with the word, before her suggestion
        if (open && i.kind === 'doubt') on.push(h('span.w-heard', word), dot); else if (open && i.kind === 'fix') on.push(h('del', i.heard), ' ', h('ins', word)); else if (i.state === 'changed' || i.state === 'back') on.push(h('ins', word)); else on.push(...word);
        if (press) run.append(h('button.w-mark', { 'data-item': i.id, 'aria-expanded': String(at.active === i.id), 'aria-label': `${i.kind === 'fix' ? 'Correction' : 'Not sure'} ${i.no}: ${i.word}${open && i.kind === 'doubt' && i.likely ? `, maybe ${i.likely}` : ''}`, onclick: () => press(i) }, on, open && i.kind === 'doubt' && (phone || at.active !== i.id) && h('span.w-maybe', i.likely || '?')));
        else { run.append(...on); if (open && i.kind === 'doubt' && can && (phone || at.active !== i.id)) run.append(' ', h('button.w-maybe', { 'aria-label': i.likely ? `Use “${i.likely}”` : 'Type the words', onclick: (e) => { e.stopPropagation(); at.active = i.id; i.likely ? act('use') : openForm(i); } }, i.likely || '?')); }
      }
      run.append(...hits(l.text.slice(from))); return p;
    }

    /* ---------- the answers ---------- */
    const answers = (i, short) => i.kind === 'doubt'
      ? [i.likely && ['use', short ? 'Use it' : `Use “${i.likely}”`, 'check', `Use “${i.likely}”`], ['keep', short ? 'Keep' : `Keep “${i.heard}”`, null, `Keep “${i.heard}”`], ['type', short ? 'Type' : 'Type it', 'edit', 'Type it']].filter(Boolean)
      : [['back', short ? 'Put it back' : `Put “${i.heard}” back`, 'undo', `Put “${i.heard}” back`], ['type', 'Change it', 'edit', 'Change it']];
    const answerButtons = (i, short) => answers(i, short).map(([how, label, ic, full], k) => button({ label, icon: short ? null : ic, keyHint: short || ctx.size() !== 'desk' ? null : String(k + 1), 'aria-keyshortcuts': String(k + 1), kind: how === 'use' ? 'mood' : 'tonal', cls: `w-ans how-${how}`, 'aria-label': full, onClick: () => how === 'type' ? openForm(i) : act(how) }));
    function form(i) {
      const l = line(w, i.n), save = () => { const v = f.control.value.trim(); if (!v) return f.control.focus(); act('type', v); };
      const f = field({ label: `The whole line, as ${l.who} said it`, value: typing.text ?? l.text, onInput: (v) => { typing.text = v; }, onEnter: save, end: phone ? null : button({ label: 'Save', kind: 'primary', onClick: save }) });
      typing.save = save; const el = h('div.words-form', { onclick: (e) => e.stopPropagation(), onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeForm(); } } }, f, !phone && button({ label: 'Cancel', kind: 'text', onClick: closeForm })); typing.control = f.control; return el;
    }
    function openForm(i) { at.active = i.id; typing = { id: i.id, text: null }; draw(); const c = typing.control, s = spot(c.value, i.word); c.focus({ preventScroll: true }); if (s) c.setSelectionRange(...s); rowOf(i)?.scrollIntoView({ block: 'nearest' }); }
    function closeForm() { const i = item(); typing = null; draw(); focusAnswer(i); }
    function act(how, typed) {
      const i = item(), had = openDoubts(w).length; if (!i || !can) return; answer(store, w, i, how, typed); typing = null; const left = openDoubts(w).length;
      if (how === 'undo') { thanks = false; at.active = i.id; } else {
        const all = shown(), k = all.indexOf(i), next = i.kind === 'doubt' && [...all.slice(k + 1), ...all.slice(0, k)].find((x) => x.state === 'open'); at.active = next ? next.id : null; ctx.fairy.act('nod');
        thanks = i.kind === 'doubt' && had > 0 && left === 0; if (thanks) ctx.later(() => { if (thanks) { thanks = false; seat(); } }, waiting(w).length && !rec.edited ? 1e6 : 5000); if (thanks && waiting(w).length && !rec.edited) ctx.later(() => { if (thanks && !openDoubts(w).length) begin(); }, 2000);
      }
      told = ''; frame.count(left); draw(); ctx.announce(how === 'undo' ? 'Open again' : `${SAID[i.state]}. ${i.kind === 'doubt' ? left ? `${left} left` : 'Nothing left to check' : ''}`);
      const now = item() ?? i; focusAnswer(now); (rowOf(now) ?? says).scrollIntoView({ block: 'nearest', behavior: ctx.still() ? 'auto' : 'smooth' });
    }
    const focusAnswer = (i) => { const b = (phone ? bar : rowOf(i))?.querySelector('.w-ans') ?? rowOf(i)?.querySelector('button.undo, .w-mark'); b?.focus({ preventScroll: true }); };
    const choose = (i) => { if (typing) { if (typing.text !== null && typing.text !== line(w, item().n).text) return typing.control.focus(); typing = null; } at.active = i && at.active !== i.id ? i.id : at.part === 'unsure' ? at.active : null; draw(); };

    /* ---------- rows ---------- */
    const rowOf = (i) => i && rows.get(at.part === 'all' ? i.n : i.id);
    function player(row, l) {
      const c = clip({ label: `line ${l.n}, ${l.who}`, seconds: Math.max(1.6, l.text.split(' ').length * 0.34), seed: l.n * 3, wave: false, onPlay: () => { row.classList.add('playing'); playing = row; seat(); }, onStop: () => { row.classList.remove('playing'); if (playing === row) { playing = null; setTimeout(() => root.isConnected && seat()); } }, onLevel: (v) => { ctx.fairy.hear(v); row.style.setProperty('--at', c.play.style.getPropertyValue('--at') || 0); } });
      return c;
    }
    /** What changes in a row: the sentence, its answers, what it says at the end. The play button stays, so a sound goes on. */
    function paint(row, l, i, items) {
      const on = Boolean(i) && at.active === i.id, open = i?.state === 'open', edit = on && typing?.id === i.id, all = at.part === 'all';
      row.className = `word-row ${all ? 'plain' : ''} ${on ? 'on' : ''} ${i && !open && !all ? 'answered' : ''} ${playing === row ? 'playing' : ''}`; row.dataset.mood = i?.kind === 'fix' ? 'rest' : 'ask';
      fill(row.main, sentence(l, items, all ? (can ? choose : null) : null), edit ? form(i) : on && can && (all || open) && (!phone || !open) && h('div.word-acts', open ? answerButtons(i) : [h('span.w-said', icon('check', 16), SAID[i.state]), undo(i)]));
      fill(row.end, all ? null : !open ? [h('span.w-said', icon('check', 16), SAID[i.state]), can && undo(i)] : !on && can ? button({ label: i.kind === 'doubt' ? 'Check' : 'Change', kind: 'text', cls: 'open', onClick: () => { choose(i); focusAnswer(i); } }) : null);
      return row;
    }
    const undo = (i) => { const several = w.items.filter((x) => x.n === i.n && x.state !== 'open').length > 1; return button({ label: several ? 'Undo all in this line' : 'Undo', kind: 'text', cls: 'undo', onClick: () => { at.active = i.id; act('undo'); } }); };
    function row(l, { no, same, i }) {
      const slot = perch(36), el = h('li.word-row', { onclick: (e) => { if (i && at.part !== 'all' && at.active !== i.id && i.state === 'open' && can && !e.target.closest('button, input') && !String(getSelection())) choose(i); } }); el.main = h('div.word-main'); el.end = h('div.word-end'); el.her = slot;
      el.append(h('span.w-no', no), player(el, l).play, h('span.w-who', { class: same ? 'same' : '' }, l.who), slot, el.main, el.end); return el;
    }
    const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    function draw() {
      const n = count(); if (seg) for (const [k, v] of [['unsure', n.unsure], ['fixed', n.fixed]]) { const t = seg.querySelector(`[data-id="${k}"]`); t.querySelector('.count')?.remove(); if (v) t.append(h('span.count', { class: k === 'fixed' ? 'calm' : '' }, String(v))); }
      if (at.part === 'unsure' && item()?.kind !== 'doubt') at.active = openDoubts(w)[0]?.id ?? null; if (at.part === 'fixed' && item()?.kind !== 'fix') at.active = null;
      if (at.part === 'unsure' && item()?.state !== 'open') at.active = openDoubts(w)[0]?.id ?? null;
      const make = at.part === 'all' ? w.lines.map((l, k) => [l.n, l, { no: clock(l.at), same: w.lines[k - 1]?.who === l.who }]) : shown().map((i) => [i.id, line(w, i.n), { no: String(i.no), i }]);
      for (const [key, l, o] of make) { if (!rows.has(key)) { const r = row(l, o); rows.set(key, r); list.append(r); } const its = o.i ? [o.i] : w.items.filter((x) => x.n === l.n); paint(rows.get(key), l, o.i ?? its.find((x) => x.id === at.active) ?? null, its); }
      fill(says, voice(at.part === 'all' ? 'Everything that was said, with my marks in it.' : at.part === 'fixed' ? (of('fix').length ? 'I corrected these myself. Did I do it right?' : 'I did not correct anything.') : n.unsure ? 'I was not sure about these. Can you help me?' : of('doubt').length ? 'Thank you. Nothing left to check.' : 'I was sure of every word.'), linePerch, at.part === 'unsure' && n.unsure > 0 && can && !phone && h('p.w-keys', { 'aria-hidden': 'true' }, h('kbd', '↑'), h('kbd', '↓'), 'go to the next one'));
      const lost = at.part === 'unsure' ? w.items.filter((i) => !i.n) : []; fill(rest, lost.length ? h('section.words-lost', h('h3', 'I could not find these in the text'), h('ul', lost.map((i) => h('li', 'I heard “', h('span.w-heard', i.heard), `”, likely ${i.likely ? `“${i.likely}”` : 'something else'}.`)))) : null);
      paintBar(); seat();
    }

    /* ---------- the bar: your answers on a phone, and what waits for the text ---------- */
    function begin() { const go = () => { thanks = false; startUpdate(ctx, rec); draw(); const r = running(ctx, rec); if (r) ctx.later(() => { running(ctx, rec); takeNews(rec); told = 'The text is up to date.'; ctx.announce(told); draw(); }, r.left + 20); }; go(); }
    function paintBar() {
      const run = running(ctx, rec), n = waiting(w).length, i = item(), had = bar?.contains(document.activeElement); let status = '', acts = [];
      const mine = phone && can ? typing ? [button({ label: 'Cancel', onClick: closeForm }), button({ label: 'Save', kind: 'primary', onClick: () => typing.save() })] : i?.state === 'open' ? answerButtons(i, true) : [] : [];
      if (run) status = h('span.bar-says', { 'data-mood': 'think' }, barPerch, `I am updating the text with your ${changes(run.n)}.`);
      else if (told) { status = h('span.bar-says', { 'data-mood': 'done' }, barPerch, told); acts = [button({ label: 'Read it', kind: 'primary', end: 'next', onClick: () => ctx.go('read', { id: rec.id }) })]; }
      else if (n && rec.state === 'Done') { const now = button({ label: phone ? 'Update now' : 'Update the text now', kind: phone ? 'text' : rec.edited ? 'primary' : 'tonal', onClick: () => rec.edited ? confirmIn(now, { question: REPLACE, yes: 'Replace', no: 'Keep mine', onYes: begin }) : begin() }); status = rec.edited ? `${changes(n)}. The text is edited by you, so I ask first.` : thanks ? `${changes(n)}. I update the text now.` : `${changes(n)}. I update the text when you are done.`; acts = [now]; }
      if (phone && mine.length) bar = h('div.action-bar.words-bar', { 'data-mood': 'done' }, status || acts.length ? h('div.status', { role: 'status' }, status, acts) : null, h('div.acts.w-answers', mine)); else bar = !status && !acts.length ? null : phone && !told ? h('div.action-bar.words-bar', h('div.status', { role: 'status' }, status, acts)) : actionBar({ status, actions: acts });
      ctx.bar(bar); if (had) bar?.querySelector('.w-ans')?.focus({ preventScroll: true });
    }
    const barPerch = perch(36);

    /* ---------- her place ---------- */
    function seat() {
      const i = item(), r = rowOf(i), run = running(ctx, rec); ctx.fairy.lookAt(typing?.control ?? null);
      if (playing) return ctx.seat(playing.her, 'listen', { size: 36 }); if (run) return ctx.seat(barPerch, 'think', { size: 36 }); if (told) return ctx.seat(barPerch, 'done', { size: 36 }); if (thanks) return ctx.seat(linePerch, 'done', { size: 40 });
      if (r && i && can && i.state === 'open') return ctx.seat(r.her, i.kind === 'doubt' ? 'ask' : 'rest', { size: 36 }); ctx.seat(null);
    }

    /* ---------- parts, find ---------- */
    const seg = tabs({ label: 'Which lines', kind: 'segment', value: at.part, items: [{ id: 'unsure', label: 'Not sure' }, { id: 'fixed', label: 'Corrected' }, { id: 'all', label: phone ? 'All' : 'Whole transcript' }], onChange: (id) => { at.part = id; at.active = null; typing = null; thanks = false; rows.clear(); list.replaceChildren(); list.className = `words-list is-${id}`; tools(); draw(); } });
    const found = h('span.meta.n', { role: 'status' }), jump = button({ label: 'Next mark', kind: 'text', onClick: () => step() });
    const find = field({ label: 'Find in this transcript', hideLabel: true, placeholder: phone ? 'Find a word' : 'Find in this transcript', type: 'search', icon: 'search', value: at.query, cls: 'words-find', onInput: (v) => { at.query = v; at.hit = -1; draw(); tally(); }, onEnter: () => step() });
    function tally() { const n = list.querySelectorAll('.w-hit').length, q = at.query.trim(); found.textContent = q ? n ? at.hit < 0 ? `${n} found` : `${at.hit + 1} of ${n}` : 'Not found' : ''; jump.querySelector('span').textContent = q ? 'Next match' : 'Next mark'; jump.hidden = q ? !n : !w.items.some((i) => i.n); }
    function step() { const all = [...list.querySelectorAll(at.query.trim() ? '.w-hit' : '.w-mark')]; if (!all.length) return; at.hit = (at.hit + 1) % all.length; all.forEach((e, k) => e.classList.toggle('now', k === at.hit)); all[at.hit].scrollIntoView({ block: 'center', behavior: ctx.still() ? 'auto' : 'smooth' }); if (!at.query.trim()) all[at.hit].focus({ preventScroll: true }); tally(); }
    const tools = () => { fill(head, seg, at.part === 'all' && h('div.words-tools', find, found, jump)); head.classList.toggle('sticks', at.part === 'all'); if (at.part === 'all') queueMicrotask(tally); };
    list.className = `words-list is-${at.part}`; tools();
    frame.body.append(...[head, says, list, rest]); draw();
    { const r = running(ctx, rec); if (r) ctx.later(() => { running(ctx, rec); takeNews(rec); told = 'The text is up to date.'; draw(); }, r.left + 20); }

    /* ---------- keys: up and down move, 1 2 3 answer ---------- */
    const keys = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('input, textarea, select, .list-col, .layer, .demo') || ctx.app.hasAttribute('data-layer')) return; const i = item();
      if (/^[123]$/.test(e.key) && i?.state === 'open' && can) { const how = answers(i)[e.key - 1]?.[0]; if (how) { e.preventDefault(); how === 'type' ? openForm(i) : act(how); } }
      else if (/^Arrow(Up|Down)$/.test(e.key) && at.part !== 'all') { const all = shown().filter((x) => x.state === 'open'), k = all.indexOf(i), next = all[k < 0 ? 0 : k + (e.key === 'ArrowDown' ? 1 : -1)]; if (all.length) e.preventDefault(); if (next && next !== i) { at.active = next.id; typing = null; draw(); focusAnswer(next); rowOf(next).scrollIntoView({ block: 'nearest' }); } }
    };
    document.addEventListener('keydown', keys); ctx.onLeave(() => { document.removeEventListener('keydown', keys); ctx.fairy.lookAt(null); });
  },
};
