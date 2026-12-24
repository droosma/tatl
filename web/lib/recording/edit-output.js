// The owner's own version of the final text: one Markdown field at the place of the formatted text, Save and Cancel where the
// actions of the text were (the read view places them), the way back from that version (the read view holds its notice), the
// choice when the text changed on another device, and the one question before a run replaces it. The text goes in with `value`
// and text nodes only.
import { html, el as node, button } from '/lib/recording/dom.js';
import { changes } from '/lib/text-changes.js';
import { LOSE_TEXT } from '/lib/walk.js';
import { isPlainClick } from '/lib/work-pane.js';

export const REPLACE = 'Your own changes in the text will be replaced. Continue?';
export const CHANGED = 'The text changed meanwhile. Copy your text, then reload.';
const TAKEN = 'This is the text from the other device.';
const BACK = 'Your text is back.';

/** What shows. phase: 'closed' | 'editing' | 'saving' | 'clash' (the owner chooses a text) | 'refused' (only Copy is left). */
export function textView({ done, output, edited, phase }) {
  const open = phase !== 'closed';
  return {
    editButton: done && output && !open,
    field: open,
    mark: done && edited, // an open field leaves its room, so the text does not move (css/read.css)
    busy: phase === 'saving',
  };
}

/**
 * Starts a run that writes the text again. post(query) sends the request. With an own version the owner says yes first;
 * the server also refuses a run that would drop a version this page does not know about yet. null: the owner said no.
 */
export async function postRun(post, own, ask = confirm) {
  if (own && !ask(REPLACE)) return null;
  const res = await post(own ? '?replaceEdits=true' : '');
  if (own || res.status !== 409) return res;
  const body = await res.clone().json().catch(() => null);
  if (body?.reason !== 'output-edited') return res;
  return ask(REPLACE) ? post('?replaceEdits=true') : null;
}

// Save and Cancel, and what went wrong. Apart from the field, so that they stay in sight: the read view puts them in the title
// row or in the bar of a phone.
const ACTS = `<div class="edit-acts" hidden>
  <div class="edit-buttons" hidden>
    <button type="button" data-act="cancel">Cancel</button>
    <span class="edit-confirm" hidden><span>Throw away what you typed?</span> <button type="button" class="danger" data-act="throw">Throw away</button> <button type="button" data-act="keep">Keep writing</button></span>
    <span class="edit-seat" data-perch></span>
    <button type="button" class="primary" data-act="save">Save</button>
  </div>
  <p id="editStatus" role="alert"></p>
</div>`;
// The letters that show are drawn under the field, so that the marks of Markdown can be quieter than the words (css/read.css).
const MARKUP = `<div class="edit-output">
  <div id="editForm" hidden>
    <div class="edit-says"></div>
    <div class="edit-box"><div class="edit-ink" aria-hidden="true"></div><textarea id="editText" aria-label="Text in Markdown" spellcheck="true"></textarea></div>
    <p class="meta edit-hint"><code>##</code> a heading <code>-</code> a list <code>**bold**</code></p>
  </div>
  <p class="toast edit-toast" role="status"></p>
</div>`;

/** A line of Markdown as it reads, without its marks. */
const plainLine = (line) => (line.startsWith('|') ? line.replace(/^\|\s*|\s*\|$/g, '').split(/\s*\|\s*/).join(', ') : line.replace(/^(#+|[-*]) /, '').replaceAll('**', ''));

/** What the other text changed: the lines that went, the lines that came, and how many more there are. */
const difference = (before, after) => {
  const found = changes(before, after);
  if (!found.out.length && !found.in.length) return [node('p', 'No line of words is different.')];
  const list = node('ul', '', 'clash-lines');
  for (const [tag, texts] of [['del', found.out], ['ins', found.in]]) {
    for (const text of texts) list.appendChild(node('li')).append(node(tag, plainLine(text)));
  }
  return found.more ? [list, node('p', `and ${found.more} more`)] : [list];
};

/** The line of Markdown as text nodes: the same characters, with the marks in their own element. */
const inkLine = (line) => {
  const el = (tag, cls, ...kids) => { const e = Object.assign(document.createElement(tag), { className: cls }); e.append(...kids); return e; };
  const mark = (text) => el('span', 'mk', text);
  if (/^\|[\s:|-]+$/.test(line)) return [mark(line)]; // the rule under the head of a table
  const found = /^(\s*(?:#{1,6}|[-*]) )(.*)$/.exec(line);
  const inner = (found ? found[2] : line).split(/(\*\*.+?\*\*|\|)/g).flatMap((s) => (s === '|' ? [mark(s)] : /^\*\*.+\*\*$/.test(s) ? [mark('**'), el('b', '', s.slice(2, -2)), mark('**')] : [s]));
  if (!found) return inner;
  return [mark(found[1]), ...(found[1].includes('#') ? [el('b', 'hd', ...inner)] : inner)];
};

// The text without its marks, so that a drawn block can be found again in the Markdown.
const plain = (text) => text.replace(/[^\p{L}\p{N}]/gu, '');

/** Where each drawn text starts in the Markdown. blocks: the texts of the blocks in their order, none inside another.
 *  null: the block is not found. Pure. */
export function sourceOffsets(markdown, blocks) {
  let letters = '';
  const at = []; // at[i]: the place of letters[i] in the Markdown
  let start = 0;
  for (const line of markdown.split('\n')) {
    // The address of a link is not drawn, and the number of a list item is a marker.
    const shown = line.replace(/\]\([^)]*\)/g, (m) => ' '.repeat(m.length)).replace(/^\s*\d+[.)] /, (m) => ' '.repeat(m.length));
    for (const found of shown.matchAll(/[\p{L}\p{N}]/gu)) { letters += found[0]; at.push(start); }
    start += line.length + 1;
  }
  let from = 0;
  return blocks.map((block) => {
    const text = plain(block), key = text.slice(0, 40);
    const found = key ? letters.indexOf(key, from) : -1;
    if (found < 0) return null;
    // Past the whole block, so that a later block with the same words is not found inside this one.
    from = found + (letters.startsWith(text, found) ? text.length : key.length);
    return at[found];
  });
}

/** The top of the first line of the text in a node, in the window. */
const lineTop = (node, offset) => {
  const range = document.createRange();
  if (offset === undefined) range.selectNodeContents(node);
  else { range.setStart(node, offset); range.setEnd(node, offset + 1); }
  return range.getClientRects()[0]?.top;
};

/** The top of one character of the drawn Markdown. */
const inkTop = (ink, offset) => {
  const walker = document.createTreeWalker(ink, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(), seen = 0; node; seen += node.length, node = walker.nextNode()) {
    if (offset < seen + node.length) return lineTop(node, offset - seen);
  }
};

/** What scrolls the element: the work area, or else the page. */
const scrollerOf = (el) => {
  for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) return e;
  }
  return window;
};

/**
 * editButton opens the field. reload() draws the formatted text again. shown(open) tells the read view that the field opened or closed,
 * marked(on) that the "Edited by you" notice shows or not. acts holds Save and Cancel. drawn is the formatted text.
 */
export const editOutput = (ctx, { editButton, drawn, reload, shown, marked }) => {
  const el = html(MARKUP), acts = html(ACTS);
  const $ = (id) => el.querySelector('#' + id) ?? acts.querySelector('#' + id);
  const { signal } = ctx;
  const field = $('editText'), ink = el.querySelector('.edit-ink');
  const buttons = acts.querySelector('.edit-buttons'), cancel = acts.querySelector('[data-act="cancel"]'), confirmRow = acts.querySelector('.edit-confirm');
  const says = el.querySelector('.edit-says'), toast = el.querySelector('.edit-toast'), saveButton = acts.querySelector('[data-act="save"]');
  // theirs: the other text that the notice shows. held: the texts of the owner that Undo can bring back, the next one last.
  let phase = 'closed', last = null, original = '', version = null, row = null, theirs = null, held = [];

  // The drawn text is in the flow, so it gives the field its height. The last space keeps the room of a last empty line.
  const paint = () => ink.replaceChildren(...field.value.split('\n').flatMap((line, i) => (i ? ['\n', ...inkLine(line)] : inkLine(line))), '\u200b');
  const dirty = () => phase !== 'closed' && (field.value !== original || held.some((text) => text !== field.value));
  // With no button and no words there is nothing to show: the bar of a phone then stays away (css/read.css).
  const tidy = () => { acts.hidden = buttons.hidden && !$('editStatus').textContent; };
  const say = (text) => { acts.hidden = false; $('editStatus').textContent = text; tidy(); };
  const ask = (on) => { confirmRow.hidden = !on; cancel.hidden = on; };
  // She waits at the left of Save, or at the notice when there is one.
  const seat = () => import('/lib/light-boot.js').then((m) => m.light).then((light) => {
    const spot = says.querySelector('.clash-seat');
    if (spot) light.seat(spot, 'ask', { act: 'startle' });
    else light.seat(phase === 'closed' ? null : acts.querySelector('.edit-seat'));
  });
  const draw = () => {
    const view = textView({ done: last?.state === 'Done', output: last?.artifacts?.output === true, edited: last?.outputEdited === true, phase });
    editButton.hidden = !view.editButton;
    $('editForm').hidden = !view.field;
    buttons.hidden = !view.field || theirs !== null; // the notice holds the ways on
    saveButton.hidden = phase === 'refused';
    marked(view.mark);
    field.readOnly = view.busy;
    for (const b of [acts, says, toast].flatMap((part) => [...part.querySelectorAll('button')])) b.disabled = view.busy;
    tidy();
  };
  const set = (next) => {
    const was = phase !== 'closed', is = next !== 'closed';
    phase = next;
    ask(false);
    draw();
    if (was === is) return;
    if (!is && row) { row.style.minHeight = ''; row = null; }
    shown(is);
    seat();
  };
  const discard = () => {
    if (phase === 'closed') return;
    say('');
    theirs = null;
    held = [];
    says.replaceChildren();
    toast.textContent = '';
    set('closed');
  };

  const copyMine = async (status) => {
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = 'Copied.';
    } catch {
      status.textContent = 'Copy failed. Select your text and copy it.';
    }
  };
  // Undo walks back through the held texts. What it replaces joins them at the far end, so that each one can come back.
  const offer = (message) => {
    toast.replaceChildren(message, ' ', button('Undo', () => {
      const now = field.value;
      field.value = held.pop();
      if (now !== original && now !== field.value && !held.includes(now)) held.unshift(now);
      paint();
      toast.textContent = '';
      if (held.length) offer(BACK);
      field.focus({ preventScroll: true });
    }, 'btn quiet'));
  };
  const take = () => {
    const mine = field.value;
    field.value = original = theirs;
    paint();
    theirs = null;
    says.replaceChildren();
    say('');
    held = [...held.filter((text) => text !== mine), mine];
    offer(TAKEN);
    set('editing');
    seat();
    field.focus({ preventScroll: true });
  };
  // Draws the notice anew, so that it is said again. theirs === null: there is no text to choose, only yours to keep.
  // typing: the owner is in the field, so the caret stays there.
  const notice = (next, other, typing = false) => {
    theirs = other;
    const box = node('section', '', 'notice clash'), words = node('div', '', 'clash-text'), ways = node('div', '', 'clash-ways');
    box.dataset.mood = 'ask';
    box.setAttribute('role', 'alert');
    const status = node('span', '', 'meta');
    status.setAttribute('role', 'status');
    const copy = button('Copy mine', () => copyMine(status));
    if (theirs === null) {
      words.append(node('p', CHANGED));
      ways.append(copy, status);
    } else {
      words.append(node('h2', 'The text changed meanwhile'), node('p', 'Saved on another device. It says:'), ...difference(original, theirs));
      ways.append(button('Save mine', () => save(), 'primary'), button('Take the other one', take), copy, status);
    }
    const spot = node('span', '', 'clash-seat');
    spot.setAttribute('data-perch', '');
    box.append(spot, words, ways);
    says.replaceChildren(box);
    set(next);
    seat();
    box.scrollIntoView({ block: 'nearest' });
    if (!typing) ways.firstElementChild.focus({ preventScroll: true });
  };

  // The version first: a change between the two requests then refuses the save.
  const read = async () => {
    const record = await ctx.fetch(ctx.url(), { cache: 'no-store' });
    const text = record.ok ? await ctx.fetch(ctx.url() + '/artifacts/output.md', { cache: 'no-store' }) : null;
    if (!text?.ok) throw new Error();
    return { record: await record.json(), text: await text.text() };
  };

  const open = async () => {
    editButton.disabled = true;
    say('');
    try {
      const found = await read();
      version = found.record.outputVersion;
      field.value = found.text;
      original = field.value;
      paint();
      // The blocks of the formatted text and where they are now: the field has another height, so the place is kept by block.
      // Only the outermost block of a piece of text counts (a list item can hold a paragraph with the same words).
      let outer = null;
      const nodes = [...drawn.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr,pre')].filter((n) => !outer?.contains(n) && (outer = n));
      const places = sourceOffsets(field.value, nodes.map((n) => n.textContent));
      const tops = nodes.map((n) => lineTop(n));
      const whole = drawn.getBoundingClientRect();
      const scroller = scrollerOf(drawn);
      // Save and Cancel are narrower than the actions they replace: the title row keeps its height, so the text stays.
      row = acts.closest('.title-row');
      if (row) row.style.minHeight = row.offsetHeight + 'px';
      set('editing');
      // The block at the top of the window: the first that starts below what stays in sight there, else the one that fills it.
      const covered = row && getComputedStyle(row).position === 'sticky' ? row.getBoundingClientRect().bottom : 0;
      let top = tops.findIndex((y) => y >= covered && y < innerHeight);
      if (top < 0) top = tops.findLastIndex((y) => y < covered);
      // A block that is not found cannot hold the place: the last one above it that is found does.
      let known = top;
      while (known >= 0 && places[known] === null) known--;
      let caret = places[known], move = 0;
      if (known >= 0) move = inkTop(ink, caret) - tops[known];
      else {
        // No place is certain: the same share of the text stays above the window.
        const share = whole.height ? Math.min(1, Math.max(0, (covered - whole.top) / whole.height)) : 0;
        caret = share ? field.value.lastIndexOf('\n', Math.round(share * field.value.length) - 1) + 1 : 0;
        const now = ink.getBoundingClientRect();
        if (share) move = now.top + share * now.height - covered;
      }
      scroller.scrollBy({ top: move, behavior: 'instant' });
      field.setSelectionRange(caret, caret);
      field.focus({ preventScroll: true });
    } catch {
      say('I could not read this output. Try again.');
    } finally {
      editButton.disabled = false;
    }
  };

  const close = async () => {
    discard();
    await ctx.poll().catch(() => {}); // a correction update that waited for the field can start now
  };

  // The save was refused: the other text is read, and the owner chooses.
  const meet = async () => {
    const found = await read().catch(() => null);
    if (phase !== 'saving') return; // closed meanwhile
    if (found?.record.state !== 'Done' || last?.state !== 'Done') return notice('refused', null); // also a run that started during the reads
    if (found.text === field.value) { // both sides hold the same words
      await reload();
      return close();
    }
    version = found.record.outputVersion;
    notice('clash', found.text);
  };

  const save = async () => {
    const clash = theirs !== null; // Save mine sends the text also when it is the one that was opened
    if (!clash && field.value === original) return close(); // no change: the text stays the one of Tatl
    say('');
    set('saving');
    const res = await ctx.fetch(ctx.url() + '/output', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: field.value, baseVersion: version }),
    }).catch(() => null);
    if (res?.status === 409) return meet();
    if (!res?.ok) {
      if (clash && last?.state !== 'Done') return notice('refused', null); // a run started while this saved
      set(clash ? 'clash' : 'editing');
      say(res?.status === 400 ? 'Not saved. The text is empty or too long.' : 'Not saved. Try again.');
      return;
    }
    await reload(); // before the field closes, so the old text does not show again
    await close();
  };

  const back = async (pressed) => {
    if (!confirm(REPLACE)) return;
    pressed.disabled = true;
    say('');
    try {
      const res = await ctx.fetch(ctx.url() + '/output/edit', { method: 'DELETE' }).catch(() => null);
      if (!res?.ok) { say('That did not work. Try again.'); return; }
      await reload();
      await ctx.poll().catch(() => {});
    } finally {
      pressed.disabled = false;
    }
  };

  editButton.addEventListener('click', open, { signal });
  field.addEventListener('input', paint, { signal });
  acts.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'save') save();
    else if (act === 'throw' || (act === 'cancel' && !dirty())) close();
    else if (act === 'cancel') { ask(true); confirmRow.querySelector('[data-act="keep"]').focus(); }
    else if (act === 'keep') { ask(false); field.focus({ preventScroll: true }); }
  }, { signal });
  confirmRow.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation(); // the work area closes at Escape
    ask(false);
    cancel.focus();
  }, { signal });
  addEventListener('beforeunload', (e) => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } }, { signal });
  // Safari on iOS does not reliably ask at beforeunload, so a link that leaves the page asks here. In the work area the list
  // asks first: then the click is prevented, or the view is gone and this listener with it. A download stays on the page.
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[href]');
    if (!link || link.matches('[download], [target="_blank"], [href*="/artifacts/"]')) return;
    if (e.defaultPrevented || !isPlainClick(e) || !dirty()) return;
    if (confirm(LOSE_TEXT)) discard(); else e.preventDefault(); // discarded: the page does not ask a second time
  }, { signal });

  const update = (r) => {
    last = r;
    // A recording that runs again takes no text: Save mine goes.
    if (phase === 'clash' && r.state !== 'Done') notice('refused', null, document.activeElement === field);
    else draw();
  };

  return { el, acts, update, open: () => phase !== 'closed', dirty, discard, back };
};
