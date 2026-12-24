// A finished recording: what was said. You read here most of the day, so the text comes first and nothing moves, except once: the first time you open a new text, she reads it in for you.
import { h, perch, prose, clip, chip, button, icon, notice } from '../kit.js';
import { minutes, when } from '../data.js';
import { readingFrame, notices, running, startUpdate, takeNews, changes, orAsk } from '../reading.js';
import { wordsOf, waiting, textOf, spot, transcriptText } from '../words.js';
import { toMarkdown, toPage } from '../text.js';

/** Texts you have opened before. The others are new: she reads them in, one time. */
const seen = new Set(['done', 'd3', 'd4']);

export default {
  route: 'read', title: 'What was said', area: 'Reading', layout: 'split', group: 'reading',
  render(root, ctx, params) {
    const { store } = ctx, rec = store.get(params.id);
    if (!rec) return root.append(h('h1', 'This recording is gone'), h('p.meta', 'It was deleted.'), button({ label: 'All recordings', onClick: () => ctx.go('home') }));
    if (rec.state !== 'Done' && !params.fresh) return ctx.open(rec); // no text yet: the screen of its state
    const fresh = params.fresh || !seen.has(rec.id); seen.add(rec.id); if (params.fresh) { delete params.fresh; ctx.tidy(); } // a second drawing of this page stays quiet
    if (!running(ctx, rec) && !rec.edited && waiting(wordsOf(store, rec)).length) startUpdate(ctx, rec); // you are done with the words: the text follows
    const run = running(ctx, rec), frame = readingFrame(root, ctx, rec, 'read'), text = prose(textOf(store, rec)), body = h('div.read-text', notices(ctx, rec), text);
    frame.body.append(h('div.read-cols', body, side(ctx, rec)));
    if (run) { const seat = perch(40), n = notice({ mood: 'think', text: `I am updating the text with your ${changes(run.n)}.` }); n.prepend(seat); body.prepend(n); n.setAttribute('role', 'status'); ctx.later(() => ctx.refresh(), run.left); return ctx.seat(seat, 'think'); }
    const news = takeNews(rec); if (news.length) { markNew(text, news); ctx.announce('The text is up to date'); requestAnimationFrame(() => root.isConnected && atTitle(ctx, frame, 'done')); return ctx.later(() => ctx.seat(null), 4600); }
    if (fresh) return ctx.still() ? requestAnimationFrame(() => root.isConnected && tell(ctx, frame)) : ctx.free(() => root.isConnected && readIn(ctx, text, frame, root));
    ctx.seat(null);
  },
};

/** Her place at the title; when the title fills its line, the end of her own line under it. */
function atTitle(ctx, frame, mood) {
  if (ctx.fits(frame.titlePerch)) return ctx.seat(frame.titlePerch, mood);
  frame.low ??= perch(28); if (!frame.low.isConnected) frame.told.append(h('span.title-perch', frame.low)); ctx.seat(frame.low, mood, { size: 28 });
}
/** She has told it: her line stands under the title for a moment, then she goes home. */
function tell(ctx, frame) {
  atTitle(ctx, frame, 'done'); ctx.later(() => frame.say(true), ctx.still() ? 0 : 950);
  const end = () => { frame.say(false); ctx.seat(null); }; ctx.later(end, 5400); ctx.scroller.addEventListener('scroll', end, { once: true, passive: true }); ctx.onLeave(() => ctx.scroller.removeEventListener('scroll', end));
}
/** The moment: from heading to heading, and a light runs through the lines below her as if she reads along. The text is there from the first frame, in quieter ink. Any key, press or scroll ends it. */
function readIn(ctx, text, frame, root) {
  const parts = []; for (const el of text.children) { if (el.tagName === 'H2' || !parts.length) parts.push({ head: el.tagName === 'H2' ? el : null, blocks: [] }); parts.at(-1).blocks.push(el); }
  for (const p of parts) for (const b of p.blocks) for (const e of b.tagName === 'H2' || b.tagName === 'P' ? [b] : b.querySelectorAll('li, tbody td')) { const s = h('span.line-in', { style: { '--d': `${Math.min(1150, Math.max(420, e.textContent.length * 6.4))}ms` } }); s.append(...e.childNodes); e.append(s); }
  for (const p of parts) if (p.head) p.head.append(h('span.title-perch', p.seat = perch(40)));
  text.classList.add('reading-in'); let stop = false; const timers = [], at = (ms, f) => timers.push(ctx.later(f, ms));
  const lit = (p) => p.blocks.forEach((b, i) => (b.tagName === 'UL' ? [...b.children] : b.tagName === 'TABLE' ? [...b.querySelectorAll('tr')] : [b]).forEach((e, k) => { e.style.setProperty('--wait', `${i * 60 + k * 110}ms`); e.classList.add('r-lit'); }));
  const off = () => { for (const t of ['pointerdown', 'keydown', 'wheel', 'touchmove']) document.removeEventListener(t, skip, true); };
  const rest = () => { for (const p of parts) p.head?.querySelector('.title-perch')?.remove(); text.classList.remove('reading-in'); };
  function skip() { if (stop) return; stop = true; off(); timers.forEach(clearTimeout); rest(); ctx.seat(null); }
  for (const t of ['pointerdown', 'keydown', 'wheel', 'touchmove']) document.addEventListener(t, skip, { capture: true, passive: true }); ctx.onLeave(off);
  requestAnimationFrame(() => {
    if (!root.isConnected) return; atTitle(ctx, frame, 'think');
    const low = ctx.scroller.getBoundingClientRect().bottom - 30, wide = text.getBoundingClientRect().right, shown = parts.filter((p) => p.seat && p.head.getBoundingClientRect().bottom < low && p.seat.getBoundingClientRect().right < wide).slice(0, 3); let t = 420;
    if (!shown.length) at(t, () => parts.forEach(lit));
    for (const p of shown) { at(t, () => ctx.seat(p.seat, 'think')); at(t + 520, () => lit(p)); t += 860; }
    at(t + 420, () => { stop = true; off(); parts.filter((p) => !shown.includes(p)).forEach(lit); tell(ctx, frame); }); ctx.later(rest, t + 2600);
  });
}
/** After an update: a mint line under the words that are new, once. */
function markNew(text, words) {
  for (const w of words) { const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT), nodes = []; while (walk.nextNode()) nodes.push(walk.currentNode); for (const n of nodes) { const at = spot(n.data, w); if (!at || n.parentElement.closest('.new-word')) continue; const m = n.splitText(at[0]); m.splitText(at[1] - at[0]); const s = h('span.new-word'); m.replaceWith(s); s.append(m); } }
}

/** Who spoke, tags, downloads. */
export function side(ctx, rec) {
  const { store } = ctx, w = wordsOf(store, rec);
  const voices = rec.people.map((name, i) => {
    const row = h('li.voice-row'), seat = perch(36), c = clip({ label: name, seconds: 5, seed: 3 + i * 5, bars: 24, onPlay: () => { row.classList.add('on'); ctx.seat(seat, 'listen', { size: 36 }); }, onStop: () => { row.classList.remove('on'); ctx.seat(null); }, onLevel: ctx.fairy.hear });
    row.append(c.play, h('span.name', name), c.wave, seat); return row;
  });
  const save = (name, ext, type, text) => { const url = URL.createObjectURL(new Blob([text], { type })), a = h('a', { href: url, download: `${rec.title.replace(/[^\p{L}\p{N} -]+/gu, '')}.${ext}` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000); ctx.toast(`${name} is in your downloads.`); };
  const file = (name, ext, type, text) => h('button.r-file', { onclick: () => save(name, ext, type, text()) }, icon('download'), h('span', name));
  const web = h('li'), paintWeb = () => web.replaceChildren(rec.webPage === 'ready' ? file('Web page', 'html', 'text/html', () => toPage(rec.title, `${when(rec.recordedAt, 'long')}, ${minutes(rec.minutes)}. ${rec.people.join(', ')}`, textOf(store, rec))) : h('button.r-file', { onclick: make, disabled: rec.webPage === 'busy' }, icon('web'), h('span', 'Web page'), h('span.meta', { role: 'status' }, rec.webPage === 'busy' ? 'Making it' : 'Make')));
  const make = () => { rec.webPage = 'busy'; paintWeb(); setTimeout(() => { rec.webPage = 'ready'; if (web.isConnected) { paintWeb(); ctx.announce('The web page is ready'); } }, 2200); }; paintWeb();
  const who = button({ label: 'Change who is who', kind: 'text', onClick: () => orAsk(rec, who, () => ctx.go('who', { id: rec.id })) });
  return h('aside.read-side', { 'aria-label': 'Beside the text' },
    voices.length ? h('section', h('h3', 'Who spoke'), h('ul', voices), who) : null,
    h('section', h('h3', 'Tags'), h('div.row', rec.tags.map((t) => chip({ label: t })), button({ label: rec.tags.length ? 'Change' : 'Add a tag', kind: 'text', onClick: () => ctx.go('details', { id: rec.id, at: 'tags' }) }))),
    h('section', h('h3', 'Take it with you'), h('ul', web, h('li', file('Markdown', 'md', 'text/markdown', () => toMarkdown(textOf(store, rec)))), h('li', file('Transcript with names', 'txt', 'text/plain', () => transcriptText(w))), h('li', file('Transcript, corrected', 'corrected.txt', 'text/plain', () => transcriptText(w).replace(/^[^:\n]+: /gm, ''))), h('li', file('Transcript, as I heard it', 'raw.txt', 'text/plain', () => transcriptText(w, true))))));
}
