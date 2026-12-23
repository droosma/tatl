// The numbered lists of the Word for word tab: what Tatl was not sure about, and what Tatl corrected.
// corrections.js does the requests; this file builds the rows. Every text from the transcript, a model or the owner goes in with textContent.
import { splitLine } from '/lib/status.js';
import { changedRange } from '/lib/changed-words.js';
import { html, el as node, button, glyph } from '/lib/recording/dom.js';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where `heard` stands as whole words in `text`: { start, end } or null. The same case wins. */
const find = (text, heard) => {
  if (!heard) return null;
  const word = `(?<![\\p{L}\\p{N}_])${escape(heard)}(?![\\p{L}\\p{N}_])`;
  const m = new RegExp(word, 'u').exec(text) ?? new RegExp(word, 'iu').exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
};

const cut = (text, range) => (range ? { pre: text.slice(0, range.start), now: text.slice(range.start, range.end), post: text.slice(range.end) } : { pre: text, now: '', post: '' });

/**
 * The items of both lists in transcript order, numbered from 1 within each list. `transcript` is the text the page shows,
 * `file` the answer of /corrections. A sentence is pre + (heard, or old and now) + post. A possible error without a line has line null and comes last.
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
      const item = { ...blank, ...s, label: splitLine(l.after).label, doubt: d.heard, likely, state: l.state ?? (l.edit === 'edited' ? 'changed' : 'open') };
      if (item.state === 'changed') {
        const range = changedRange(splitLine(l.before).text, s.text);
        return { ...item, ...cut(s.text, range), old: range?.heard ?? '' };
      }
      const found = cut(s.text, find(s.text, d.heard));
      return { ...item, pre: found.pre, heard: found.now, post: found.post };
    });
  });
  const corrected = (file?.changes ?? []).map((c) => {
    const s = sentence(c.line, c.after);
    const state = c.edit === 'reverted' ? 'putback' : c.edit ? 'changed' : 'open';
    // After Put it back the words of Claude are the old ones, and the restored words are the new ones.
    const range = changedRange(splitLine((state === 'putback' ? c.claudeAfter : c.before) ?? c.before).text, s.text);
    return { ...blank, ...s, label: splitLine(c.after).label, ...cut(s.text, range), old: range?.heard ?? '', state };
  });
  const order = (items) => items.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity)).map((item, i) => ({ n: i + 1, ...item }));
  return { unsure: order(unsure), corrected: order(corrected) };
};

const MARKUP = `<div class="wl" hidden>
  <div class="wl-filters" role="group" aria-label="Show">
    <button type="button" data-filter="unsure" aria-pressed="true">Not sure <span class="wl-n">0</span></button>
    <button type="button" data-filter="corrected" aria-pressed="false">Corrected <span class="wl-n">0</span></button>
    <button type="button" data-filter="all" aria-pressed="false"><span class="wl-long">Whole transcript</span><span class="wl-short">All</span></button>
  </div>
  <p class="wl-voice tattle"></p>
  <ol class="wl-list"></ol>
</div>`;

const DONE = { changed: 'Changed.', kept: 'Kept as it was.', putback: 'Put back.' };

/**
 * The filter chips and the list. `save(line, method, body, { box, btn, done })` sends one request and calls done when it worked;
 * `filtered(filter)` tells which part to show; `drawn()` runs after rows were built.
 */
export const wordList = (ctx, { save, filtered = () => {}, drawn = () => {} }) => {
  const el = html(MARKUP);
  const list = el.querySelector('.wl-list');
  const voice = el.querySelector('.wl-voice');
  const rows = new Map(); // item key -> li
  const plays = new Map(); // item key -> play button; it lives as long as the view, so a redraw keeps a playing sound
  const seen = new Set(); // the items shown as open since the filter was chosen: they stay after an answer
  let items = null, filter = 'unsure', active = null, answered = null;

  const keyOf = (i) => `${filter}|${i.line}|${i.doubt ?? ''}`;
  const all = () => (filter === 'all' ? [] : items?.[filter] ?? []);
  const shown = () => all().filter((i) => filter !== 'unsure' || i.state === 'open' || seen.has(keyOf(i)));
  const needsEdit = (b) => { b.dataset.needsEdit = '1'; return b; };
  const action = (name, label, cls, onclick) => {
    const b = needsEdit(button('', () => onclick(b), `wl-act ${cls}`));
    b.title = label;
    b.append(glyph(name), node('span', label, 'wl-label'));
    return b;
  };

  // The next open item after this one, or the first open one: the phone shows its buttons.
  const nextOpen = (key) => {
    const list = shown();
    const at = list.findIndex((i) => keyOf(i) === key);
    return [...list.slice(at + 1), ...list.slice(0, at + 1)].find((i) => i.state === 'open' && i.line != null && keyOf(i) !== key);
  };

  const send = (item, method, body, btn) => {
    const key = keyOf(item);
    const li = rows.get(key);
    return save(item.line, method, body, {
      box: li.querySelector('.wl-msg'), btn,
      done: () => {
        delete li.dataset.editing;
        delete li.dataset.sig; // build again with the new answer
        answered = key;
        const next = method === 'DELETE' ? null : nextOpen(key);
        active = next ? keyOf(next) : key;
      },
    });
  };

  const openField = (li, item) => {
    if (li.dataset.editing) { li.querySelector('input').focus(); return; }
    const opener = document.activeElement;
    active = keyOf(item);
    mark();
    li.dataset.editing = '1';
    const input = Object.assign(document.createElement('input'), { value: item.text, ariaLabel: `Line ${item.line} text` });
    const submit = () => {
      const v = input.value.trim();
      if (v) send(item, 'PUT', { after: item.label + v, ...(item.doubt == null ? {} : { checked: [item.doubt] }) }, saveBtn);
    };
    const saveBtn = needsEdit(button('Save', submit, 'primary'));
    const close = () => { delete li.dataset.editing; box.remove(); render(); if (opener?.isConnected) opener.focus(); };
    const box = node('div', '', 'edit-form');
    box.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } else if (e.key === 'Enter' && e.target === input) { e.preventDefault(); if (!saveBtn.disabled) submit(); } };
    box.append(input, saveBtn, button('Cancel', close));
    li.querySelector('.wl-msg').before(box);
    drawn();
    input.focus();
    input.select();
  };

  const words = (li, item) => {
    const p = node('p', '', 'wl-text');
    if (item.line == null) {
      p.textContent = `Heard “${item.doubt}”, likely ${item.likely ? `“${item.likely}”` : 'Unclear'}`;
      p.append(node('span', 'Not fixed', 'mark'));
      return p;
    }
    p.append(item.pre);
    const asks = filter === 'unsure' && item.state === 'open';
    if (item.old) p.append(node('del', item.old, 'wl-old'), ' ');
    if (item.now) p.append(node('ins', item.now, 'wl-now'));
    if (item.heard) p.append(node('mark', item.heard, 'wl-heard'));
    p.append(asks && item.heard ? ' ' : '');
    if (asks) {
      const usable = item.likely && item.heard;
      const likely = needsEdit(button(usable ? item.likely : '?', () => (usable ? use(item, likely) : openField(li, item)), 'wl-likely'));
      likely.setAttribute('aria-label', usable ? `Use “${item.likely}”` : 'Type the words');
      if (!item.heard) p.append(' ');
      p.append(likely);
    }
    p.append(item.post);
    if (asks && !item.heard) p.append(' ', node('span', `I heard “${item.doubt}”${item.likely ? `, likely “${item.likely}”` : ''}.`, 'meta'));
    return p;
  };

  const use = (item, btn) => send(item, 'PUT', { after: item.label + item.pre + item.likely + item.post, checked: [item.doubt] }, btn);

  const actions = (li, item) => {
    const box = node('div', '', 'wl-actions');
    if (item.state !== 'open') {
      const undo = needsEdit(button('Undo', () => send(item, 'DELETE', null, undo), 'wl-undo'));
      box.append(node('span', DONE[item.state], 'wl-done'), undo);
      return box;
    }
    const type = (label) => action('edit', label, '', () => openField(li, item));
    if (filter === 'corrected') {
      box.append(action('undo', 'Put it back', '', (b) => send(item, 'PUT', { revert: true }, b)), type('Change it'));
    } else {
      if (item.likely && item.heard) box.append(action('check', 'Use it', 'wl-use', (b) => use(item, b)));
      box.append(action('keep', 'Keep', '', (b) => send(item, 'PUT', { checked: [item.doubt] }, b)), type('Type'));
    }
    return box;
  };

  const build = (item, key) => {
    const li = node('li', '', 'witem');
    li.dataset.line = item.line ?? '';
    li.append(node('span', `${item.n}`, 'wl-num'));
    if (item.line == null) { li.append(words(li, item)); return li; }
    if (!plays.has(key)) plays.set(key, ctx.player.playButton(item.line, el.parentElement, el.parentElement.querySelector('#clipError'), '', 'transcript'));
    li.append(plays.get(key), node('strong', item.who, 'spk'), words(li, item));
    li.append(node('div', '', 'wl-msg'));
    const acts = actions(li, item);
    li.append(acts);
    if (item.state === 'open') {
      li.append(button('Check', () => {
        active = key;
        mark();
        acts.querySelector('button')?.focus();
      }, 'wl-check'));
    }
    return li;
  };

  // The open item whose buttons a phone shows.
  function mark() {
    const open = shown().filter((i) => i.state === 'open' && i.line != null).map(keyOf);
    if (!open.includes(active)) active = open[0] ?? null;
    for (const [key, li] of rows) li.classList.toggle('on', key === active);
  }

  function render() {
    const counts = [items?.unsure, items?.corrected].map((l) => (l ?? []).filter((i) => i.state === 'open').length);
    el.querySelectorAll('.wl-n').forEach((n, i) => { n.textContent = counts[i]; });
    for (const b of el.querySelectorAll('[data-filter]')) b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
    voice.textContent = filter === 'all' ? 'Everything that was said, with my marks in it.'
      : filter === 'corrected' ? (all().length ? 'I corrected these myself. Did I do it right?' : 'I did not correct anything.')
        : counts[0] ? 'I was not sure about these. Can you help me?' : 'Thank you. Nothing left to check.';
    const visible = shown();
    const keys = new Set(visible.map(keyOf));
    for (const [key, li] of rows) if (!keys.has(key)) { li.remove(); rows.delete(key); }
    let built = false, refocus = null;
    visible.forEach((item, at) => {
      const key = keyOf(item);
      if (item.state === 'open') seen.add(key);
      const sig = JSON.stringify(item);
      let li = rows.get(key);
      // A poll leaves a row alone while its field is open, and every row that did not change.
      if (!li || (li.dataset.sig !== sig && !li.dataset.editing)) {
        const fresh = build(item, key);
        fresh.dataset.sig = sig;
        // The focus goes back into a row that had it, or whose button was just pressed.
        if (li?.contains(document.activeElement) || (answered === key && document.activeElement === document.body)) refocus = fresh;
        if (answered === key) answered = null;
        li?.replaceWith(fresh);
        rows.set(key, li = fresh);
        built = true;
      }
      if (list.children[at] !== li) list.insertBefore(li, list.children[at] ?? null);
    });
    mark();
    if (built) drawn();
    refocus?.querySelector('.wl-actions button:enabled')?.focus({ preventScroll: true });
  }

  const choose = (next) => {
    if (next === filter) return;
    filter = next;
    seen.clear();
    rows.clear();
    list.replaceChildren();
    ctx.player.stop();
    filtered(filter);
    render();
  };
  for (const b of el.querySelectorAll('[data-filter]')) b.addEventListener('click', () => choose(b.dataset.filter), { signal: ctx.signal });

  return {
    el,
    // null: there are no corrections yet (no corrected transcript), so there is nothing to filter.
    update(next) {
      items = next;
      el.hidden = !next;
      filtered(next ? filter : 'all');
      if (next) render();
    },
    destroy() {},
  };
};
