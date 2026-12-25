// The numbered lists of the Word for word tab: what Tatl was not sure about, and what Tatl corrected. The whole transcript
// (corrections.js) builds its marks and buttons with the same code.
// corrections.js does the requests; this file builds the rows. Every text from the transcript, a model or the owner goes in with textContent.
import { splitLine } from '/lib/status.js';
import { changedRange } from '/lib/changed-words.js';
import { html, el as node, button } from '/lib/recording/dom.js';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every place where `heard` stands as whole words in `text`: [{ start, end }]. Only those in the same case, when there are any. */
const findAll = (text, heard) => {
  if (!heard) return [];
  const word = `(?<![\\p{L}\\p{N}_])${escape(heard)}(?![\\p{L}\\p{N}_])`;
  const exact = [...text.matchAll(new RegExp(word, 'gu'))];
  const matches = exact.length ? exact : [...text.matchAll(new RegExp(word, 'giu'))];
  return matches.map((m) => ({ start: m.index, end: m.index + m[0].length }));
};

/** `text` with `likely` in every place of `heard`. */
export const replaceHeard = (text, heard, likely) =>
  findAll(text, heard).reduceRight((out, m) => out.slice(0, m.start) + likely + out.slice(m.end), text);

const words = (text) => [...text.matchAll(/\S+/g)].map((m) => ({ w: m[0], start: m.index, end: m.index + m[0].length }));

/** The words that `a` and `b` share in the same order (longest common subsequence): Map of index in a -> index in b. */
const shared = (a, b) => {
  const len = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) len[i][j] = a[i].w === b[j].w ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const map = new Map();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i].w === b[j].w) map.set(i++, j++);
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
    else j++;
  }
  return map;
};

/** The places where `b` differs from `a`: words [aFrom, aTo) of a became words [bFrom, bTo) of b. */
const hunks = (a, b) => {
  const out = [];
  let i = 0, j = 0;
  for (const [x, y] of [...shared(a, b), [a.length, b.length]]) {
    if (x > i || y > j) out.push({ aFrom: i, aTo: x, bFrom: j, bTo: y });
    i = x + 1;
    j = y + 1;
  }
  return out;
};

/** True when the words that `to` has in each changed place from `from` still stand, unbroken, in `text`. */
const stands = (from, to, text) => {
  const b = words(to), map = shared(b, words(text));
  return hunks(words(from), b).every(({ bFrom, bTo }) => {
    // Only removed words: the two neighbours of the gap must still be next to each other.
    const [first, end] = bTo > bFrom ? [bFrom, bTo] : [Math.max(0, bFrom - 1), Math.min(b.length, bFrom + 1)];
    for (let k = first; k < end; k++) if (!map.has(k) || map.get(k) !== map.get(first) + k - first) return false;
    return true;
  });
};

/** Claude's correction on a line that the owner also edited for a possible error: where it stands in `text`, and `text` without it. */
const correctionIn = (before, claude, text) => {
  const b = words(before), c = words(claude), t = words(text);
  const map = shared(c, t);
  const changes = hunks(b, c);
  if (!changes.length) return { range: null, old: '', restore: text }; // only the spaces differ
  const spans = changes.map(({ aFrom, aTo, bFrom, bTo }) => {
    const old = aTo > aFrom ? before.slice(b[aFrom].start, b[aTo - 1].end) : '';
    if (bTo > bFrom) return { start: t[map.get(bFrom)].start, end: t[map.get(bTo - 1)].end, put: old };
    const at = map.has(bFrom) ? t[map.get(bFrom)].start : text.length;
    return { start: at, end: at, put: at < text.length ? `${old} ` : ` ${old}` };
  });
  const restore = spans.reduceRight((out, x) => out.slice(0, x.start) + x.put + out.slice(x.end), text).replace(/ {2,}/g, ' ').trim();
  const mark = changedRange(before, claude);
  const marked = words(claude).map((w, i) => ({ ...w, i })).filter((w) => w.start < mark.end && w.end > mark.start && map.has(w.i));
  // A correction that only removed words has no new words to mark: an empty range puts the old ones at their place.
  const added = changes.some(({ bFrom, bTo }) => bTo > bFrom);
  const range = added && marked.length ? { start: t[map.get(marked[0].i)].start, end: t[map.get(marked.at(-1).i)].end } : { start: spans[0].start, end: spans[0].start };
  return { range, old: mark.heard, restore };
};

/**
 * The range of a suggestion that contains the heard words ("Mira" to "Mira Jansen"): a comparison of the words would show only
 * the added ones. null for another suggestion, or when `text` does not have it.
 */
const longer = (before, text, heard, likely) => {
  const olds = findAll(before, heard), news = findAll(text, likely);
  if (!findAll(likely, heard).length || !olds.length || !news.length) return null;
  return { start: news[0].start, end: news.at(-1).end, heard: before.slice(olds[0].start, olds.at(-1).end) };
};

const cut = (text, range) => (range ? { pre: text.slice(0, range.start), now: text.slice(range.start, range.end), post: text.slice(range.end) } : { pre: text, now: '', post: '' });

/** A correction that still waits for an answer, on a line that the owner also edited. */
const open = (item, before, claude, text) => {
  const { range, old, restore } = correctionIn(before, claude, text);
  return { ...item, ...cut(text, range), old, restore, state: 'open' };
};

/**
 * The items of both lists in transcript order, numbered from 1 within each list. `transcript` is the text the page shows,
 * `file` the answer of /corrections. A sentence is pre + (heard, or old and now) + post. A possible error without a line has
 * line null, no number and comes last. `checks` says that the line of a correction has a possible error; `restore` is the line
 * without that correction, null when its words cannot be told apart from the other words of the line.
 */
export const wordItems = (transcript, file) => {
  const lines = (transcript ?? '').replace(/\r\n/g, '\n').split('\n').map(splitLine);
  const sentence = (line, row) => {
    const at = lines[line - 1] ?? splitLine(row ?? '');
    return { line, who: at.label.replace(/: $/, ''), text: at.text };
  };
  const blank = { pre: '', heard: '', likely: '', old: '', now: '', post: '' };
  const unsure = (file?.doubts ?? []).flatMap((d) => {
    const likely = /^unclear\.?$/i.test(d.likely ?? '') ? '' : d.likely ?? '';
    if (!d.lines?.length) return [{ ...blank, line: null, who: '', text: '', label: '', doubt: d.heard, heard: d.heard, likely, state: 'open' }];
    return d.lines.map((l) => {
      const s = sentence(l.line, l.after);
      const item = { ...blank, ...s, label: splitLine(l.after).label, doubt: d.heard, likely, state: l.state };
      if (item.state === 'changed') {
        const before = splitLine(l.before).text;
        const range = longer(before, s.text, d.heard, likely) ?? changedRange(before, s.text);
        return { ...item, ...cut(s.text, range), old: range?.heard ?? '' };
      }
      const found = cut(s.text, findAll(s.text, d.heard)[0]);
      return { ...item, pre: found.pre, heard: found.now, post: found.post };
    });
  });
  const doubted = new Set((file?.doubts ?? []).flatMap((d) => (d.lines ?? []).map((l) => l.line)));
  const retyped = new Set((file?.doubts ?? []).flatMap((d) => (d.lines ?? []).filter((l) => l.state === 'changed').map((l) => l.line)));
  const corrected = (file?.changes ?? []).map((c) => {
    const s = sentence(c.line, c.after);
    const item = { ...blank, ...s, label: splitLine(c.after).label, ...(doubted.has(c.line) ? { checks: true } : {}) };
    const before = splitLine(c.before).text, claude = splitLine(c.claudeAfter ?? c.after).text;
    let state = c.edit === 'reverted' ? 'putback' : c.edit ? 'changed' : 'open';
    // The host says whether words were typed for the correction. If not, the edit answered a possible error or put it back.
    if (state === 'changed' && c.changed === false) {
      if (stands(before, claude, s.text)) return open(item, before, claude, s.text);
      if (!stands(claude, before, s.text)) return { ...item, state: 'open', restore: null };
      state = 'putback';
    }
    // An edit from before the host stored that: with a changed possible error only the corrected words tell.
    if (state === 'changed' && c.changed == null && retyped.has(c.line)) {
      if (stands(before, claude, s.text)) return open(item, before, claude, s.text);
      if (stands(claude, before, s.text)) state = 'putback';
    }
    // After Put it back the words of Claude are the old ones, and the restored words are the new ones.
    const range = changedRange(state === 'putback' ? claude : before, s.text);
    return { ...item, ...cut(s.text, range), old: range?.heard ?? '', state };
  });
  const order = (items) => items.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity)).map((item, i) => ({ n: item.line == null ? null : i + 1, ...item }));
  return { unsure: order(unsure), corrected: order(corrected) };
};

/** The other places of the heard words after the marked one. They are marked too: the green box replaces them all. */
export const moreHeard = (item) => (item.heard ? findAll(item.post, item.doubt) : []);

const wrap = (tag, cls, kids) => {
  const e = node(tag, '', cls);
  e.append(...kids);
  return e;
};

/** The marks of an item: the old words crossed out, the new ones in a green box, or the heard words. */
export const marks = (item, now = item.now && [item.now], heard = item.heard && [item.heard]) => [
  ...(item.old ? [node('del', item.old, 'wl-old'), ' '] : []),
  ...(now ? [wrap('ins', 'wl-now', now)] : []),
  ...(heard ? [wrap('mark', 'wl-heard', heard)] : []),
];

/** The text of the dashed green box: the words that a press on it can use, else "?". */
export const suggestion = (item) => (item.likely && item.heard ? item.likely : '?');

/** What to say for heard words that the sentence does not have. */
export const unfound = (item) => node('span', `I heard “${item.doubt}”${item.likely ? `, likely “${item.likely}”` : ''}.`, 'meta');

const MARKUP = `<div class="wl" hidden>
  <div class="wl-filters seg" role="group" aria-label="Show">
    <button type="button" data-filter="unsure" aria-pressed="true">Not sure <span class="wl-n">0</span></button>
    <button type="button" data-filter="corrected" aria-pressed="false">Corrected <span class="wl-n">0</span></button>
    <button type="button" data-filter="all" aria-pressed="false"><span class="wl-long">Whole transcript</span><span class="wl-short">All</span></button>
  </div>
  <div class="wl-says"><p class="wl-voice tattle"></p><p class="wl-keys" aria-hidden="true" hidden><kbd>↑</kbd><kbd>↓</kbd> go to the next one</p></div>
  <ol class="wl-list"></ol>
  <div class="wl-lost" hidden>
    <p>I could not find these in the text.</p>
    <ul class="wl-list"></ul>
  </div>
</div>`;

const DONE = { changed: 'Changed', kept: 'Kept', putback: 'Put back' };
const PHONE = '(max-width: 700px)'; // the same as in css/read.css
const TYPING = 'input, textarea, select, [contenteditable]';

/**
 * The segmented control and the list. One row is active at a time: it has the answers, on a phone in `bar`.
 * `save(line, method, body, { box, btn, done })` sends one request and calls done when it worked; `filtered(filter)` tells which
 * part to show; `drawn()` runs after buttons were built; `canEdit()` is false while the server takes no answers; `sit(el)` seats the fairy at the number of the active row, null sends her home.
 */
export const wordList = (ctx, { save, bar, filtered = () => {}, drawn = () => {}, sit = () => {}, canEdit = () => true }) => {
  const el = html(MARKUP);
  const list = el.querySelector('ol.wl-list');
  const lost = el.querySelector('.wl-lost');
  const lostList = lost.querySelector('ul');
  const voice = el.querySelector('.wl-voice');
  const rows = new Map(); // item key -> li
  const plays = new Map(); // item key -> play button; it lives as long as the view, so a redraw keeps a playing sound
  const seen = new Set(); // the items shown as open since the filter was chosen: they stay after an answer
  const keys = el.querySelector('.wl-keys');
  const phone = matchMedia(PHONE);
  let items = null, filter = 'unsure', answered = null, barRow = null, seated = false;
  // Where the owner is: the key of a row, also after its answer closed it, or in the whole transcript the box under a line.
  let present = null;
  const go = (next) => { present = next; };

  const keyOf = (i) => `${filter}|${i.line}|${i.doubt ?? ''}`;
  const all = () => (filter === 'all' ? [] : items?.[filter] ?? []);
  const shown = () => all().filter((i) => filter !== 'unsure' || i.state === 'open' || seen.has(keyOf(i)));
  const answersOn = (line) => [...items.unsure, ...items.corrected].filter((i) => i.line === line && i.state !== 'open').length;
  const needsEdit = (b) => { b.dataset.needsEdit = '1'; return b; };
  const isOpen = (i) => i.state === 'open' && i.line != null;
  // The row that has the answers. An answered row has none.
  const activeRow = () => { const li = rows.get(present); return li?.classList.contains('on') ? li : null; };
  // The next open item after this one, or the first open one: it opens after an answer.
  const nextOpen = (key) => {
    const list = shown();
    const at = list.findIndex((i) => keyOf(i) === key);
    return [...list.slice(at + 1), ...list.slice(0, at + 1)].find((i) => isOpen(i) && keyOf(i) !== key);
  };

  // `li` is a row of a list, or the box under a line of the whole transcript.
  const send = (li, item, method, body, btn) => {
    const key = keyOf(item), was = present;
    return save(item.line, method, body, {
      box: li.querySelector('.wl-msg'), btn,
      done: () => {
        delete li.dataset.editing;
        delete li.dataset.sig; // build again with the new answer
        answered = key;
        li.answered?.();
        const next = method === 'DELETE' || filter !== 'unsure' ? null : nextOpen(key);
        if (filter !== 'all' && present === was) go(next ? keyOf(next) : key); // the owner can open another row while the save runs
      },
    });
  };

  const openField = (row, item, btn) => {
    if (row.dataset.editing) { row.querySelector('input').focus(); return; }
    // A save runs: the refresh after it builds the row again, so typed text would be lost.
    if (btn.getAttribute('aria-disabled') === 'true') return;
    const opener = document.activeElement;
    const listed = row.classList.contains('witem');
    if (listed) { go(keyOf(item)); render(); }
    const li = listed ? rows.get(keyOf(item)) : row;
    li.dataset.editing = '1';
    const input = Object.assign(document.createElement('input'), { defaultValue: item.text, ariaLabel: `Line ${item.line} text` });
    const key = keyOf(item);
    let known = item.text;
    const submit = () => {
      const v = input.value.trim();
      if (!v) return;
      // Another answer can change the line while the field is open. Say so before the old text replaces it.
      const latest = [...items.unsure, ...items.corrected].find((i) => i.line === item.line && i.doubt === item.doubt)?.text ?? known;
      if (latest !== known) {
        known = latest;
        li.querySelector('.wl-msg').replaceChildren(Object.assign(node('span', `The line changed to “${latest}”. Press Save again to replace it.`, 'edit-msg err'), { role: 'alert' }));
        return;
      }
      send(li, item, 'PUT', item.doubt == null ? rewrite(item, v) : { after: item.label + v, checked: [item.doubt] }, saveBtn);
    };
    const saveBtn = needsEdit(button('Save', submit, 'primary'));
    // Only the field answers the row while it is open: another button would replace the line with the text from before.
    const others = (off) => {
      for (const b of li.querySelectorAll('.wl-actions button')) b.hidden = off;
      // inert, not disabled: a poll sets disabled again.
      for (const b of li.querySelectorAll('.wl-likely')) b.inert = off;
    };
    const close = () => {
      delete li.dataset.editing;
      box.remove();
      others(false);
      if (!listed) { if (opener?.isConnected) opener.focus(); return; }
      delete li.dataset.sig;
      render();
      (phone.matches && present === key ? bar : rows.get(key))?.querySelector('[data-how="type"], .wl-open')?.focus();
    };
    const box = node('div', '', 'edit-form');
    box.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); if (!saveBtn.disabled) submit(); } };
    box.append(input, saveBtn, button('Cancel', close));
    li.querySelector('.wl-msg').before(box);
    others(true);
    if (listed) render(); // the bar of a phone has no answers beside an open field
    drawn();
    input.focus();
    input.select();
  };

  const words = (li, item, on) => {
    const p = node('p', '', 'wl-text');
    if (item.line == null) {
      p.textContent = `Heard “${item.doubt}”, likely ${item.likely ? `“${item.likely}”` : 'Unclear'}`;
      p.append(node('span', 'Not fixed', 'mark'));
      return p;
    }
    p.append(item.pre);
    if (item.old && item.pre && !/\s$/.test(item.pre)) p.append(' '); // words removed at the end of the sentence
    const asks = filter === 'unsure' && item.state === 'open';
    p.append(...marks(item));
    // The active row of a wide page says the suggestion on its button.
    const offers = asks && (phone.matches || !on);
    p.append(offers && item.heard ? ' ' : '');
    if (offers) {
      const usable = item.likely && item.heard;
      const likely = needsEdit(button('', () => (usable ? use(li, item, likely) : openField(li, item, likely)), 'wl-likely'));
      likely.append(node('span', suggestion(item)));
      likely.setAttribute('aria-label', usable ? `Use “${item.likely}”` : 'Type the words');
      if (!item.heard) p.append(' ');
      p.append(likely);
    }
    let from = 0;
    for (const m of moreHeard(item)) {
      p.append(item.post.slice(from, m.start), node('mark', item.post.slice(m.start, m.end), 'wl-heard'));
      from = m.end;
    }
    p.append(item.post.slice(from));
    if (asks && !item.heard) p.append(' ', unfound(item));
    return p;
  };

  // New words for a correction. On a line with a possible error, the empty list says that they answer none of them.
  const rewrite = (item, text) => ({ after: item.label + text, ...(item.checks ? { checked: [] } : {}) });

  const use = (li, item, btn) => send(li, item, 'PUT', { after: item.label + replaceHeard(item.text, item.doubt, item.likely), checked: [item.doubt] }, btn);

  // `short`: the words of the bar of a phone, where the three buttons share one line.
  const actions = (li, item, short = false) => {
    const box = node('div', '', 'wl-actions');
    if (item.state !== 'open') {
      // Undo removes every answer of the line, so the button says so when there is more than this one.
      const undo = needsEdit(button(answersOn(item.line) > 1 ? 'Undo all in this sentence' : 'Undo', () => send(li, item, 'DELETE', null, undo), 'wl-undo'));
      box.append(node('span', DONE[item.state], 'wl-done'), undo);
      return box;
    }
    const answer = (how, brief, full, onclick) => {
      const key = String(box.childElementCount + 1);
      const b = needsEdit(button(short ? brief : full, () => onclick(b), `wl-ans how-${how}`));
      b.dataset.how = how;
      b.setAttribute('aria-label', full);
      b.setAttribute('aria-keyshortcuts', key);
      if (!phone.matches) b.append(node('kbd', key));
      box.append(b);
    };
    const type = (label) => answer('type', label === 'Type it' ? 'Type' : label, label, (b) => openField(li, item, b));
    if (item.doubt == null) {
      // With an answer to a possible error on the line, only the corrected words go back.
      const back = item.restore === undefined ? { revert: true } : { after: item.label + item.restore, checked: [], putBack: true };
      // restore null: a revert would also remove the other new words of the line, so only Change it is offered.
      if (item.restore !== null) answer('back', 'Put it back', item.old ? `Put “${item.old}” back` : 'Put it back', (b) => send(li, item, 'PUT', back, b));
      type('Change it');
    } else {
      if (item.likely && item.heard) answer('use', 'Use it', `Use “${item.likely}”`, (b) => use(li, item, b));
      answer('keep', 'Keep', `Keep “${item.heard || item.doubt}”`, (b) => send(li, item, 'PUT', { checked: [item.doubt] }, b));
      type('Type it');
    }
    return box;
  };

  // The active row has the class and the perch. A row with an open field is not built again, so both are set here.
  const activate = (li, on) => {
    li.classList.toggle('on', on);
    const num = li.querySelector('.wl-num'), perch = num?.querySelector('.wl-perch');
    if (!on) perch?.remove();
    else if (num && !perch) num.append(Object.assign(node('span', '', 'wl-perch'), { ariaHidden: 'true' }));
  };

  // A closed row is one line: what happened and Undo, or the button that opens it.
  const build = (item, key, on) => {
    const li = node('li', '', 'witem');
    li.classList.toggle('answered', item.state !== 'open');
    li.dataset.line = item.line ?? '';
    if (item.line == null) { li.append(words(li, item, on)); return li; }
    const num = node('span', `${item.n}`, 'wl-num');
    if (!plays.has(key)) plays.set(key, ctx.player.playButton(item.line, el.parentElement, el.parentElement.querySelector('#clipError'), '', 'transcript'));
    li.append(num, plays.get(key), node('strong', item.who, 'spk'), words(li, item, on), node('div', '', 'wl-msg'));
    if (item.state !== 'open' || (on && !phone.matches)) li.append(actions(li, item));
    else if (!on) {
      const fix = item.doubt == null;
      const open = button(fix ? 'Change' : 'Check', () => { go(key); render(); focusAnswer(); }, 'wl-open');
      li.append(open);
    }
    return li;
  };

  const answerHolder = () => (phone.matches ? bar : activeRow());
  const focusAnswer = () => {
    const b = answerHolder()?.querySelector('.wl-ans:enabled');
    b?.focus({ preventScroll: true });
    activeRow()?.scrollIntoView({ block: 'nearest' });
    return b;
  };

  // The answers of the active row in the bar of a phone. They change with the row that holds its messages.
  // While the server takes no answers, the bar has none: dead buttons would cover the page.
  function drawBar() {
    const li = phone.matches ? activeRow() : null;
    const item = li && shown().find((i) => keyOf(i) === present);
    const row = canEdit() && item && !li.dataset.editing ? li : null;
    if (row === barRow) return false;
    const had = bar.contains(document.activeElement);
    barRow = row;
    bar.replaceChildren(...(row ? [actions(row, item, true)] : []));
    drawn();
    if (had) bar.querySelector('.wl-ans:enabled')?.focus({ preventScroll: true });
    return true;
  }

  // She sits at the number of the active row while it shows. A hidden perch sends her home by itself.
  const seat = () => {
    const perch = el.getClientRects().length ? activeRow()?.querySelector('.wl-perch') : null;
    if (perch) sit(perch);
    else if (seated) sit(null);
    seated = Boolean(perch);
  };

  function render() {
    const counts = [items?.unsure, items?.corrected].map((l) => (l ?? []).filter((i) => i.state === 'open' && i.line != null).length);
    el.querySelectorAll('.wl-n').forEach((n, i) => { n.textContent = counts[i]; });
    for (const b of el.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
    voice.textContent = filter === 'all' ? 'Everything that was said, with my marks in it.'
      : filter === 'corrected' ? (all().length ? 'I corrected these myself. Did I do it right?' : 'I did not correct anything.')
        : counts[0] ? 'I was not sure about these. Can you help me?' : 'Thank you. Nothing left to check.';
    keys.hidden = filter !== 'unsure' || !counts[0];
    const visible = shown();
    // One row is active. A possible error opens by itself; a correction opens when the owner asks.
    const open = visible.filter(isOpen).map(keyOf);
    if (filter === 'unsure' && !open.includes(present) && open.length) go(open[0]);
    const on = open.includes(present) ? present : null;
    const found = visible.filter((i) => i.line != null).length;
    lost.hidden = found === visible.length;
    const shownKeys = new Set(visible.map(keyOf));
    for (const [key, li] of rows) if (!shownKeys.has(key)) { li.remove(); rows.delete(key); }
    let built = false, refocus = null, after = null;
    visible.forEach((item, at) => {
      const key = keyOf(item);
      if (item.state === 'open') seen.add(key);
      // The text of Undo depends on the other answers of the line.
      const sig = JSON.stringify([item, answersOn(item.line), key === on, phone.matches]);
      let li = rows.get(key);
      // A poll leaves a row alone while its field is open, and every row that did not change.
      if (!li || (li.dataset.sig !== sig && !li.dataset.editing)) {
        const fresh = build(item, key, key === on);
        fresh.dataset.sig = sig;
        if (li?.contains(document.activeElement)) refocus = fresh;
        if (answered === key) after = fresh;
        li?.replaceWith(fresh);
        rows.set(key, li = fresh);
        built = true;
      }
      activate(li, key === on);
      // Items without a line come last, in their own list.
      const [into, pos] = item.line == null ? [lostList, at - found] : [list, at];
      if (into.children[pos] !== li) into.insertBefore(li, into.children[pos] ?? null);
    });
    if (built) drawn();
    drawBar();
    seat();
    // After an answer the next row comes into view, and the focus goes to its answers, else to Undo. A field keeps both.
    const at = document.activeElement;
    if (after) {
      answered = null;
      if (!at.matches(TYPING)) {
        // The focus can be elsewhere, on the tab: then the keys still answer the active row, so it must be in view.
        activeRow()?.scrollIntoView({ block: 'nearest' });
        if ((at === document.body || el.contains(at) || bar.contains(at)) && !focusAnswer()) after.querySelector('.wl-undo')?.focus({ preventScroll: true });
      }
    } else if (refocus) refocus.querySelector('.wl-ans:enabled, .wl-open, .wl-undo:enabled')?.focus({ preventScroll: true });
  }

  const choose = (next) => {
    if (next === filter) return;
    filter = next;
    go(null);
    answered = null;
    seen.clear();
    rows.clear();
    list.replaceChildren();
    lostList.replaceChildren();
    ctx.player.stop();
    filtered(filter);
    render();
  };
  for (const b of el.querySelectorAll('[data-filter]')) b.addEventListener('click', () => choose(b.dataset.filter), { signal: ctx.signal });
  phone.addEventListener('change', () => { if (items) render(); }, { signal: ctx.signal });

  // 1, 2 and 3 press the answers of the active row, or of the box under a line. Up and down go through the open rows.
  document.addEventListener('keydown', (e) => {
    const at = e.target, view = el.parentElement, recording = view?.closest('.read'); // the tab that was pressed has the focus
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || !items || !view?.getClientRects().length) return;
    if ((at !== document.body && !recording?.contains(at) && !bar.contains(at)) || at.matches(TYPING)) return;
    if (/^[123]$/.test(e.key)) {
      // In the whole transcript no row is active. The focus can be on a mark or on nothing: then the box of that line, or the present one.
      // A new draw of the lines takes a box from the page, and its buttons must not answer then.
      const box = at.closest('.wbox') ?? (filter === 'all' ? at.closest('.wline')?.querySelector('.wbox') ?? (present?.getClientRects?.().length ? present : null) : null);
      const b = (box ?? (activeRow()?.dataset.editing ? null : answerHolder()))?.querySelector(`[aria-keyshortcuts="${e.key}"]`);
      if (!b || box?.dataset.editing) return;
      e.preventDefault();
      if (!e.repeat) b.click();
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && filter !== 'all') {
      // From the present row, also when it is answered: the next open one above or below it.
      const visible = shown(), k = visible.findIndex((i) => keyOf(i) === present);
      const next = (k < 0 ? visible : e.key === 'ArrowDown' ? visible.slice(k + 1) : visible.slice(0, k).reverse()).find(isOpen);
      if (!next) return;
      e.preventDefault();
      go(keyOf(next));
      render();
      focusAnswer();
    }
  }, { signal: ctx.signal });

  return {
    el,
    seat,
    drawBar, // for a change of canEdit, which changes no item
    // null: there are no corrections yet (no corrected transcript), so there is nothing to filter.
    update(next) {
      items = next;
      el.hidden = !next;
      filtered(next ? filter : 'all');
      if (next) render();
      else { bar.replaceChildren(); barRow = null; }
    },
    // The buttons of one item, for the box under its line. `doubt` is '' for a correction.
    panel(box, line, doubt, answered) {
      const item = [...items.unsure, ...items.corrected].find((i) => i.line === line && (i.doubt ?? '') === doubt);
      if (!item) return;
      box.answered = answered;
      go(box);
      box.append(node('div', '', 'wl-msg'), actions(box, item));
    },
    // The box under a line was closed or drawn again.
    shut(box) { if (present === box) go(null); },
    destroy() {},
  };
};
