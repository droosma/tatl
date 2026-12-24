// Word for word: the lines of a recording, the words she was not sure about and the words she corrected. State only, no DOM. Owner: area "reading".
// An item is one place in one line: { id, n, kind: 'doubt' | 'fix', heard, likely, word, state: 'open' | 'changed' | 'kept' | 'back' }. `word` is what stands in the line now. n null: she cannot find it in the text.

const L = (...rows) => rows.map(([who, text], i) => ({ n: i + 1, who, text, at: 3 + i * 9 }));
/** The other sample recordings have a short transcript of their own; `done` and `ask` use the one of the store. */
const MORE = {
  d2: { lines: L(['Mara', 'Four talks, and two of them stay with me.'], ['Bram', 'The first one, for sure. She asked better questions than we did.'], ['Mara', 'And the second one built the cloud coat plug-in himself.'], ['Bram', 'Then I want to see that code. Not a quiz, a real case.'], ['Mara', 'Two hours at most, at home. Nobody should lose a weekend.'], ['Bram', 'Agreed. I write the case, you write to all four.']),
    items: [{ id: 'h1', n: 3, kind: 'doubt', heard: 'cloud coat', likely: 'Claude Code' }, { id: 'h2', n: null, kind: 'doubt', heard: 'a second bird', likely: 'a second pair' }, { id: 'h3', n: 6, kind: 'fix', heard: 'a greed', likely: 'Agreed' }] },
  d3: { lines: L(['Noor', 'Here is the sign-up without the address.'], ['Mara', 'So one step less. Where does the address go?'], ['Noor', 'To the first order. That is when people have it at hand.'], ['Mara', 'Good. And do we still need the dots at the top?'], ['Noor', 'No. Three steps do not need a map.']), items: [] },
  d4: { lines: L(['Mara', 'How did it start?'], ['Hendriks', 'With a drawer full of notes that nobody read.'], ['Mara', 'Nobody at all?'], ['Hendriks', 'Not even me. Eleven years of visits, and I only ever looked for one thing: what did we promise?'], ['Mara', 'And then you stopped writing during the talk.'], ['Hendriks', 'People tell you more when you look at them.']),
    items: [{ id: 'i1', n: 4, kind: 'fix', heard: 'premise', likely: 'promise' }, { id: 'i2', n: 2, kind: 'fix', heard: 'draw', likely: 'drawer' }] },
};
const NONE = new Set(['Uploading', 'Queued', 'Converting', 'Transcribing', 'AwaitingDetails', 'Failed']);
const book = new WeakMap();

/** The words of a recording, or null while nothing is written down yet. */
export function wordsOf(store, rec) {
  if (NONE.has(rec.state)) return null;
  const src = rec.id === 'done' ? store.doubts : MORE[rec.id] ?? store.transcript, have = book.get(rec); if (have?.src === src) return have;
  const own = MORE[rec.id], base = own?.lines ?? store.transcript;
  const items = own ? own.items : rec.id === 'done' ? [...store.doubts.map((d) => ({ id: d.id, n: d.n, kind: 'doubt', heard: d.heard, likely: d.likely })), ...store.corrections.map((c) => ({ id: c.id, n: c.n, kind: 'fix', heard: c.before, likely: c.after }))] : [];
  const w = { src, lines: base.map((l) => ({ ...l })), first: new Map(base.map((l) => [l.n, l.text])), items: items.map((i) => ({ ...i, state: 'open', word: i.kind === 'doubt' ? i.heard : i.likely })).sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9)) };
  for (const k of ['doubt', 'fix']) w.items.filter((i) => i.kind === k && i.n).forEach((i, x) => { i.no = x + 1; });
  w.written = new Map(w.first); rec.swaps = null; rec.own = null; book.set(rec, w); return w; // a new book: the recording was put back to how it was
}
export const line = (w, n) => w.lines.find((l) => l.n === n);
export const openDoubts = (w) => w ? w.items.filter((i) => i.kind === 'doubt' && i.state === 'open' && i.n) : [];
/** The lines whose words are not in the final text yet. */
export const waiting = (w) => w ? w.lines.filter((l) => l.text !== w.written.get(l.n)) : [];

const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}_])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'giu');
/** Where the word of an item stands in its line: [from, to] or null. */
export const spot = (text, w) => { const m = w ? word(w).exec(text) : null; return m && [m.index, m.index + m[0].length]; };
/** The words that differ between two versions of a line. */
function changed(a, b) { const x = a.split(' '), y = b.split(' '); let p = 0, s = 0; while (p < y.length && p < x.length && x[p] === y[p]) p++; while (s < y.length - p && s < x.length - p && x.at(-1 - s) === y.at(-1 - s)) s++; return y.slice(p, y.length - s).join(' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''); }

/** The four answers. Each one gives the word that says what happened. */
export function answer(store, w, item, how, typed) {
  const l = line(w, item.n);
  if (how === 'use' || how === 'back') { const to = how === 'use' ? item.likely : item.heard; l.text = l.text.replace(word(item.word), () => to); item.word = to; item.state = how === 'use' ? 'changed' : 'back'; }
  else if (how === 'keep') item.state = 'kept';
  else if (how === 'type') { if (typed === l.text) item.state = 'kept'; else { item.word = changed(l.text, typed); l.text = typed; item.state = 'changed'; } }
  else for (const i of w.items) if (i.n === item.n) { i.state = 'open'; i.word = i.kind === 'doubt' ? i.heard : i.likely; l.text = w.first.get(i.n); } // Undo: every answer in this line, as the server does it
  const d = store.doubts.find((x) => x.id === item.id); if (d) d.state = item.state === 'open' ? 'open' : 'answered';
}
export const SAID = { changed: 'Changed', kept: 'Kept', back: 'Put back' };

/** The final text now follows the words: remembers which words changed, so that a finished text can show them. */
export function writeAgain(rec, w) {
  const fresh = []; if (w) {
    // Her text holds what was heard for a doubt and the correction for a fix. The swaps start there each time, so an answer you take back is gone.
    const from = (i) => i.kind === 'doubt' ? i.heard : i.likely, items = w.items.filter((i) => i.n);
    for (const i of items) if (line(w, i.n).text !== w.written.get(i.n)) fresh.push([from(i), i.word]);
    rec.swaps = items.filter((i) => i.word !== from(i)).map((i) => [from(i), i.word]);
    w.written = new Map(w.lines.map((l) => [l.n, l.text]));
  }
  Object.assign(rec, { own: null, edited: false, outdated: false, webPage: 'none' }); return fresh;
}
const swapIn = (r, swaps) => typeof r === 'string' ? swaps.reduce((s, [a, b]) => a && b ? s.replace(word(a), () => b) : s, r) : Array.isArray(r) ? r.map((x) => swapIn(x, swaps)) : r && typeof r === 'object' ? Object.fromEntries(Object.entries(r).map(([k, v]) => [k, swapIn(v, swaps)])) : r;
/** The final text of a recording: your own version, else hers with your words in it. */
export const textOf = (store, rec) => rec.edited && rec.own ? rec.own : rec.swaps?.length ? swapIn(store.output(rec), rec.swaps) : store.output(rec);
/** The transcript as a file. */
export const transcriptText = (w, raw) => w ? w.lines.map((l) => { let t = raw ? w.first.get(l.n) : l.text; if (raw) for (const i of w.items) if (i.kind === 'fix' && i.n === l.n) t = t.replace(word(i.likely), () => i.heard); return raw ? t : `${l.who}: ${t}`; }).join('\n') : '';
