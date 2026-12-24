// What the tabs of a recording share: title row, meta, tabs, notices, the update of a text. Used by read, words, details and edit. Owner: area "reading".
import { h, icon, button, iconButton, tabs, voice, perch, notice, confirmIn } from './kit.js';
import { when, minutes, info } from './data.js';
import { toMarkdown } from './text.js';
import { wordsOf, openDoubts, waiting, textOf, writeAgain } from './words.js';

export const REPLACE = 'Your own changes in the text will be replaced.';
/** What you typed and did not save, per recording: { text, form }. It survives when you look at something else. */
const kept = new WeakMap();
export const drafts = (rec) => { let d = kept.get(rec); if (!d) kept.set(rec, d = { text: null, form: null }); return d; };
addEventListener('beforeunload', (e) => { if (unsaved) e.preventDefault(); });
let unsaved = false;
/** A screen with a form calls this with a function that says whether something is not saved. */
export function guard(ctx, rec, dirty, what) { ctx.onLeave(() => { unsaved = dirty(); if (unsaved && ctx.store.get(rec.id)) ctx.toast(`${what} in ${rec.title} ${what.endsWith('s') ? 'are' : 'is'} not saved yet. I keep ${what.endsWith('s') ? 'them' : 'it'} here.`); }); return () => { unsaved = dirty(); }; }

async function toClipboard(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* no permission: the old way */ }
  const t = h('textarea', { value: text, style: { position: 'fixed', opacity: 0 } }), back = document.activeElement; document.body.append(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch { /* no */ } t.remove(); back?.focus({ preventScroll: true }); return ok;
}
/** A Copy button that says "Copied" for a moment. text: a function. */
export function copyButton(ctx, text, label = 'Copy') {
  const b = button({ label, icon: 'copy', onClick: async () => {
    if (!await toClipboard(text())) return ctx.toast('Copy failed. Use the download.');
    const set = (l, i, on) => { b.querySelector('span').textContent = l; b.querySelector('.icon').replaceWith(icon(i)); b.classList.toggle('did', on); }; b.style.minWidth = `${b.offsetWidth}px`;
    set('Copied', 'check', true); ctx.announce('Copied'); ctx.fairy.act('nod'); ctx.later(() => set(label, 'copy', false), 1600);
  } }); return b;
}

/** The actions of a finished text: { copy, edit, done } as buttons. The same three stand in the title row on a desktop and in the bar on a phone. */
export function actions(ctx, rec) {
  const { store, go, next, toast, narrow } = ctx, phone = ctx.size() === 'phone';
  const copy = copyButton(ctx, () => toMarkdown(textOf(store, rec)));
  const edit = button({ label: 'Edit', icon: 'edit', onClick: () => go('edit', { id: rec.id }) });
  const done = rec.processedAt
    ? button({ label: 'Back to open', icon: 'undo', cls: 'grow', onClick: () => { store.update(rec.id, { processedAt: null }); toast(`${rec.title} is open again.`); ctx.refresh(); } })
    : button({ label: ['Processed', !phone && h('span.more-words', ', next one')], icon: 'check', kind: 'primary', onClick: () => { const undo = store.update(rec.id, { processedAt: new Date().toISOString() }); narrow() ? go('home') : next(rec.id); toast(`${rec.title} is processed.`, { undo: () => { undo(); ctx.open(rec); } }); } });
  return { copy, edit, done };
}
/** Under 1200 the quiet actions go behind three dots, so that the title keeps its line. */
const others = (ctx, rec) => { const b = iconButton({ icon: 'more', label: 'More', 'aria-haspopup': 'menu', onClick: () => ctx.menu(b, [{ label: 'Edit', icon: 'edit', onClick: () => ctx.go('edit', { id: rec.id }) }, { label: ctx.app.hasAttribute('data-alone') ? 'Show the list again' : 'Open on its own page', icon: 'expand', onClick: () => { ctx.app.toggleAttribute('data-alone'); if (!/^(read|words|details)$/.test(ctx.app.dataset.screen)) return ctx.go('read', { id: ctx.params.id }); ctx.refresh(); } }]) }); return b; };
const alone = (ctx) => { const name = () => ctx.app.hasAttribute('data-alone') ? 'Show the list again' : 'Open on its own page', b = iconButton({ icon: 'expand', label: name(), onClick: () => { ctx.app.toggleAttribute('data-alone'); if (!/^(read|words|details)$/.test(ctx.app.dataset.screen)) return ctx.go('read', { id: ctx.params.id }); b.setAttribute('aria-label', name()); b.dataset.tip = name(); } }); return b; };

/** Builds the head and gives the empty body of the tab. acts: false leaves the title row without buttons, an array puts its own there. */
export function readingFrame(root, ctx, rec, tab, { acts = true } = {}) {
  const phone = ctx.size() === 'phone', tight = ctx.size() === 'desk' && ctx.app.clientWidth < 1200 && !ctx.app.hasAttribute('data-alone'), finished = rec.state === 'Done', a = acts === true && finished && actions(ctx, rec), spot = perch(40), told = voice('All told.'), body = h('div.tab-body', { 'data-move': '' });
  const meta = h('p.meta', [when(rec.recordedAt), minutes(rec.minutes), rec.people.join(', ')].filter(Boolean).flatMap((x, i) => i ? [h('i.dot'), x] : [x])), line = h('div.read-meta', meta, told); told.setAttribute('aria-hidden', 'true');
  const items = [finished && { id: 'read', label: 'What was said' }, { id: 'words', label: 'Word for word', count: openDoubts(wordsOf(ctx.store, rec)).length }, { id: 'details', label: 'Details' }].filter(Boolean);
  const bar = tabs({ label: 'Parts of this recording', value: tab, items, onChange: (id) => ctx.go(id, { id: rec.id }) });
  root.append(h('header.read-head', h('div.read-title', h('h1', { class: rec.title.length > 48 ? 'long' : '' }, rec.title, h('span.title-perch', spot)), (a || Array.isArray(acts)) && !phone && h('div.row.read-acts', a ? tight ? [a.copy, others(ctx, rec), a.done] : [a.copy, a.edit, a.done] : acts, a && !tight && ctx.size() === 'desk' && alone(ctx))), line), bar, body);
  if (!finished && info(rec).screen !== tab) body.append(notice({ cls: 'state', mood: info(rec).mood, shape: info(rec).shape, text: tab === 'words' && info(rec).mood === 'think' ? 'I am working on this recording. You can change words when I am done.' : info(rec).line ?? info(rec).word, actions: [button({ label: 'Show me', kind: 'text', onClick: () => ctx.open(rec) })] }));
  if (a && phone && tab === 'read') ctx.bar(h('div.action-bar', h('div.acts', a.copy, a.edit, a.done)));
  /** Her line in the place of the meta line, and back. */
  const say = (on) => { line.classList.toggle('telling', on); told.setAttribute('aria-hidden', String(!on)); };
  /** The number on the tab Word for word. */
  const count = (n) => { const t = bar.querySelector('[data-id="words"]'); t.querySelector('.count')?.remove(); if (n) t.append(h('span.count', { 'aria-label': `${n} open` }, String(n))); };
  return { body, titlePerch: spot, told, say, count, tabs: bar, ...a };
}

/* ================= the text follows the words ================= */
const RUN = 2800, runs = new WeakMap();
/** The update that runs: { n, left } or null. When its time is over the text is new, also when you looked at something else. */
export function running(ctx, rec) { const r = runs.get(rec); if (!r) return null; if (performance.now() >= r.end) { finish(ctx, rec); return null; } return { n: r.n, left: r.end - performance.now() }; }
export function startUpdate(ctx, rec) { const n = waiting(wordsOf(ctx.store, rec)).length; if (!n && !rec.edited) return; runs.set(rec, { n, end: performance.now() + RUN }); }
const news = new WeakMap();
function finish(ctx, rec) { runs.delete(rec); news.set(rec, writeAgain(rec, wordsOf(ctx.store, rec)).map(([, to]) => to)); }
/** The new words in the text, once. */
export const takeNews = (rec) => { const n = news.get(rec) ?? []; news.delete(rec); return n; };
export const changes = (n) => `${n} ${n === 1 ? 'change' : 'changes'}`;

/** Does something that replaces your own version of the text: asks in place first when there is one. */
export const orAsk = (rec, btn, run) => rec.edited ? confirmIn(btn, { question: REPLACE, yes: 'Replace', no: 'Keep mine', onYes: run }) : run();

/** The lines above a text that say why it is not the last word. Reason and button, only when true. */
export function notices(ctx, rec) {
  const { store } = ctx, d = drafts(rec), old = rec.outdated || (rec.edited && waiting(wordsOf(store, rec)).length > 0);
  const again = button({ label: 'Write it again', kind: 'text', onClick: () => orAsk(rec, again, () => { writeAgain(rec, wordsOf(store, rec)); store.update(rec.id, { state: 'Finalizing' }); ctx.open(rec); }) });
  const hear = button({ label: 'Transcribe again', kind: 'text', onClick: () => confirmIn(hear, { question: 'I listen to all of it once more. This calls Azure again.', yes: 'Listen again', no: 'Not now', onYes: () => { rec.languageChanged = false; store.update(rec.id, { state: 'Transcribing' }); ctx.open(rec); } }) });
  return [
    d.text !== null && notice({ mood: 'rest', text: 'You have changes here that are not saved.', actions: [button({ label: 'Go on editing', kind: 'text', onClick: () => ctx.go('edit', { id: rec.id }) })] }),
    d.form && notice({ mood: 'rest', text: 'The details are not saved yet.', actions: [button({ label: 'Show them', kind: 'text', onClick: () => ctx.go('details', { id: rec.id }) })] }),
    rec.languageChanged && notice({ mood: 'ask', text: 'The language changed.', actions: [hear] }),
    old && !rec.languageChanged && notice({ mood: 'ask', text: 'The text is older than your last change.', actions: [again] }),
    rec.typeId && !store.typeName(rec) && notice({ mood: 'rest', cls: 'calm', text: 'The type of this text is deleted. The text stays as it is.' }),
    rec.edited && notice({ mood: 'rest', cls: 'calm', text: 'Edited by you.', actions: [button({ label: 'Back to Tatl’s version', kind: 'text', onClick: () => { const own = rec.own, undo = store.update(rec.id, { edited: false }); ctx.refresh(); ctx.toast('This is my version again.', { undo: () => { undo(); rec.own = own; ctx.refresh(); } }); } })] }),
  ].filter(Boolean);
}
