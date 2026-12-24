// Edit the final text. The field has the place, the width and the letters of the text, so nothing jumps. Markdown, with its marks in quiet ink. Save stays in view.
import { h, fill, button, perch, notice, confirmIn, actionBar, marker } from '../kit.js';
import { when } from '../data.js';
import { readingFrame, copyButton, drafts, guard } from '../reading.js';
import { side } from './read.js';
import { textOf, wordsOf } from '../words.js';
import { toMarkdown, fromMarkdown } from '../text.js';

/** The version somebody saved on another device while you were typing (sample): the last cell or the last line is different. */
const elsewhere = (md) => { const l = md.split('\n'), i = l.findLastIndex((x) => x.startsWith('|')); if (i < 0) return `${md}\n\nMara calls Hendriks about it on Monday.`; l[i] = l[i].replace(/\| [^|]+ \|$/, '| Monday 4 January |'); return l.join('\n'); };
const differs = (a, b) => { const x = new Set(a.split('\n').map((s) => s.trim())); return b.split('\n').filter((s) => s.trim() && !x.has(s.trim())); };
const plain = (l) => l.startsWith('|') ? l.replace(/^\| | \|$/g, '').split(' | ').join(', ') : l.replace(/^(#+|-) /, '').replaceAll('**', '');

export default {
  route: 'edit', title: 'Edit the text', area: 'Reading', layout: 'split', group: 'reading', back: (ctx, { id }) => ['read', { id }],
  render(root, ctx, { id, conflict }) {
    const { store } = ctx, rec = store.get(id);
    if (!rec) return root.append(h('h1', 'This recording is gone'), h('p.meta', 'It was deleted.'), button({ label: 'All recordings', onClick: () => ctx.go('home') }));
    if (rec.state !== 'Done') return ctx.open(rec);
    const phone = ctx.size() === 'phone', d = drafts(rec); let base = toMarkdown(textOf(store, rec)), other = null, done = false;
    if (conflict && d.text === null) d.text = base.replace(/^(## [^\n]+\n\n[^\n]+)/, '$1 Mara tells Hendriks.');
    const area = h('textarea', { 'aria-label': 'The text, in Markdown', spellcheck: 'true', rows: 1, value: d.text ?? base }), ink = h('div.edit-ink', { 'aria-hidden': 'true' }), box = h('div.edit-box', ink, area);
    const slot = perch(40), cancel = button({ label: 'Cancel', kind: phone ? 'tonal' : 'text', onClick: leave }), save = button({ label: 'Save', kind: 'primary', cls: 'grow', onClick: keep }), room = h('div.edit-says'), error = h('p.r-wrong', { role: 'alert', hidden: true });
    const { body } = readingFrame(root, ctx, rec, 'edit', { acts: phone ? false : [cancel, slot, save] }), head = root.querySelector('.read-head'); root.classList.add('editing'); root.querySelector('.tabs').inert = true; root.querySelector('.tabs [data-id="read"]').setAttribute('aria-selected', 'true');
    body.removeAttribute('data-move'); (phone ? ink : slot).setAttribute('data-move', ''); // the text stays where it was
    const hers = rec.edited && button({ label: 'Back to Tatl’s version', kind: 'text', onClick: () => { const mine = area.value; area.value = toMarkdown(textOf(store, { ...rec, edited: false })); typed(); ctx.toast('This is my version. Save keeps it.', { undo: () => { area.value = mine; typed(); } }); } });
    const aside = side(ctx, rec); aside.inert = true; aside.setAttribute('aria-hidden', 'true');
    body.append(h('div.read-cols', h('div.read-text', room, h('div', box, error, h('div.edit-foot', h('p.meta', h('code', '##'), ' a heading  ', h('code', '-'), ' a list  ', h('code', '**bold**')), hers))), aside));

    /* The letters you see are drawn under the field, so that the marks can be quieter than the words. Same font, same width: every line breaks at the same place. */
    const dirty = () => !done && area.value !== base, check = guard(ctx, rec, dirty, 'Your text'); ctx.onLeave(() => { d.text = dirty() ? area.value : null; });
    function paint() {
      fill(ink, area.value.split('\n').flatMap((l, i) => { const m = /^(\s*(?:#{1,6}|[-*]) )(.*)$/.exec(l), rest = m ? m[2] : l, mark = (s) => h('span.mk', s); if (/^\|[\s:|-]+$/.test(l)) return [i ? '\n' : '', mark(l)]; const inner = rest.split(/(\*\*.+?\*\*|\|)/g).flatMap((s) => s === '|' ? mark(s) : /^\*\*.+\*\*$/.test(s) ? [mark('**'), h('b', s.slice(2, -2)), mark('**')] : s); return [i ? '\n' : '', m && mark(m[1]), m && m[1].includes('#') ? h('b.hd', inner) : inner]; }), '​');
      area.style.height = 'auto'; box.style.setProperty('--h', `${ink.offsetHeight}px`); area.style.height = '';
    }
    function typed() { error.hidden = true; paint(); check(); }
    area.addEventListener('input', typed); const eye = new ResizeObserver(paint); eye.observe(box); ctx.onLeave(() => eye.disconnect());
    area.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) { e.preventDefault(); keep(); } else if (e.key === 'Escape' && !dirty()) { e.preventDefault(); leave(); } });
    if (!phone) { const stuck = () => head.classList.toggle('stuck', ctx.scroller.scrollTop > 6); ctx.scroller.addEventListener('scroll', stuck, { passive: true }); ctx.onLeave(() => ctx.scroller.removeEventListener('scroll', stuck)); }

    const back = () => ctx.go('read', { id: rec.id });
    function leave() { if (!dirty()) return back(); confirmIn(cancel, { question: 'Throw away what you typed?', yes: 'Throw away', no: 'Keep writing', onYes: () => { done = true; back(); } }); }
    function keep() {
      const text = area.value.trim(); if (!text) { error.textContent = 'Not saved. The text is empty.'; error.hidden = false; area.focus(); return ctx.fairy.act('shake'); }
      if (area.value === base) return back(); // no change: the text stays hers
      if (conflict && other === null) return clash();
      const undo = put(text); done = true;
      back(); ctx.toast('Saved.', { undo: () => { undo(); back(); } }); ctx.later(() => ctx.fairy.act('nod'), 0);
    }
    /** Makes this the saved text. Gives the undo. */
    function put(text) {
      const hersNow = toMarkdown(textOf(store, { ...rec, edited: false })), own = text !== hersNow.trim(), undo = store.update(rec.id, { edited: own }), old = rec.own; rec.own = own ? fromMarkdown(text) : null; rec.webPage = 'none';
      return () => { undo(); rec.own = old; };
    }
    /* Saved on another device meanwhile. You see what is different, and you choose. Nothing you typed is lost. */
    function clash() {
      other = elsewhere(base); const news = differs(base, other).slice(0, 3), gone = differs(other, base).slice(0, 3), mine = button({ label: 'Save mine', kind: 'primary', onClick: keep }), spot = perch(40);
      const take = button({ label: 'Take the other one', onClick: () => { const typedText = area.value; area.value = base = other; put(other.trim()); conflict = false; shut(); typed(); ctx.toast('This is the text from the other device.', { undo: () => { area.value = typedText; typed(); } }); } });
      const box2 = h('section.notice.block.clash', { 'data-mood': 'ask', role: 'alert' }, spot, h('div.notice-text', h('h2', 'The text changed meanwhile'), h('p', `Saved on another device, ${when(new Date(2026, 11, 23, 14, 18)).toLowerCase()}. It says:`), h('ul.clash-lines', gone.map((l) => h('li', h('del', plain(l)))), news.map((l) => h('li', h('ins', plain(l)))))), h('div.row', mine, take, copyButton(ctx, () => area.value, 'Copy mine')));
      fill(room, box2); root.classList.add('clashing'); bar(); ctx.scroller.scrollTo({ top: 0, behavior: ctx.still() ? 'auto' : 'smooth' }); ctx.fairy.lookAt(null); ctx.seat(spot, 'ask', { act: 'startle' }); mine.focus({ preventScroll: true });
    }
    function shut() { fill(room); root.classList.remove('clashing'); bar(); seat(); area.focus({ preventScroll: true }); }
    const bar = () => ctx.bar(phone && !root.classList.contains('clashing') ? h('div.action-bar', h('div.acts', cancel, slot, save)) : null);
    const seat = () => { ctx.seat(slot, 'rest'); ctx.fairy.lookAt(area); }; ctx.onLeave(() => ctx.fairy.lookAt(null));
    bar(); seat(); paint(); requestAnimationFrame(() => { if (!root.isConnected) return; paint(); area.setSelectionRange(0, 0); area.focus({ preventScroll: true }); if (conflict) keep(); });
  },
};
