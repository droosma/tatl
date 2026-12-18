// The part that opens inside the selection panel: People, Tag or Delete. All text goes in with textContent.
import { exact, ignoreCase } from '/lib/bulk.js';
import { normalizeTag, normalizeAttendee, splitComma } from '/lib/chips.js';

const SHOWN = 12; // with many names the most used ones show first; the field filters the rest
const el = (tag, className, text) => {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
};
const button = (className, text) => { const b = el('button', className, text); b.type = 'button'; return b; };
export const plural = (n) => `${n} recording${n === 1 ? '' : 's'}`;

const KINDS = {
  people: { intro: 'Who was there? I add them to every selected recording.', field: 'Name', same: ignoreCase, normalize: normalizeAttendee, label: (c, n) => `Add ${c.length === 1 ? c[0] : `${c.length} people`} to ${plural(n)}` },
  tag: { intro: 'Pick a tag, or make a new one.', field: 'New tag', same: exact, normalize: normalizeTag, label: (c, n) => `Tag ${plural(n)} with ${c.length === 1 ? c[0] : `${c.length} tags`}` },
};

/** Fills host for People or Tag. count() is the number of selected recordings. suggestions: { value, count }[]. onApply(chosen[]). Returns { setAsk, focus }. present(): { value, count }[] that the selected recordings have. onRemove(value) takes it off them. */
export function fillChoosePart(host, { kind, count, suggestions, onApply, present = () => [], onRemove = () => {} }) {
  const k = KINDS[kind];
  const items = suggestions.map((s) => s.value); // the server sends the most used first
  const chosen = [];
  let draft = '';
  const intro = el('p', 'bulk-hint', k.intro);
  const chips = el('div', 'chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', kind === 'people' ? 'People' : 'Tags');
  const on = el('div', 'bulk-on');
  const form = el('form', 'bulk-new');
  const input = el('input');
  input.type = 'text';
  input.placeholder = k.field;
  input.setAttribute('aria-label', k.field);
  input.autocomplete = 'off';
  const add = el('button', '', 'Add');
  add.type = 'submit';
  form.append(input, add);
  const ask = el('p', 'bulk-ask', 'I will ask who is who in finished recordings with unknown speakers.');
  ask.hidden = true;
  const apply = button('primary bulk-apply');
  host.replaceChildren(intro, chips, on, form, ...(kind === 'people' ? [ask] : []), apply);

  const toggle = (v) => { const i = chosen.findIndex((c) => k.same(c, v)); if (i < 0) chosen.push(v); else chosen.splice(i, 1); update(); };
  function update() {
    const q = draft.trim().toLowerCase();
    const shown = items.filter((v) => !q || v.toLowerCase().includes(q)).slice(0, SHOWN);
    for (const c of chosen) if (!shown.some((v) => k.same(v, c))) shown.push(c); // a chosen chip never hides
    chips.replaceChildren(...shown.map((v) => {
      const b = button('chip-btn', v);
      b.setAttribute('aria-pressed', String(chosen.some((c) => k.same(c, v))));
      b.addEventListener('click', () => toggle(v));
      return b;
    }));
    const have = present();
    on.hidden = have.length === 0;
    on.replaceChildren(el('span', 'bulk-hint', 'On the selected recordings. Press to take off:'), ...have.map(({ value, count: n }) => {
      const b = button('chip-btn', `${value} ${n}`);
      const x = el('span', 'bulk-x', '×');
      x.setAttribute('aria-hidden', 'true');
      b.append(x);
      b.setAttribute('aria-label', `Take ${value} off ${plural(n)}`);
      b.addEventListener('click', () => onRemove(value));
      return b;
    }));
    apply.hidden = chosen.length === 0;
    if (chosen.length) apply.textContent = k.label(chosen, count());
  }
  const choose = (text) => {
    const v = k.normalize(text);
    if (!v) return;
    const known = items.find((i) => k.same(i, v)) ?? chosen.find((c) => k.same(c, v)); // a name in other letters is not made twice
    if (!known) items.unshift(v);
    if (!chosen.some((c) => k.same(c, known ?? v))) chosen.push(known ?? v);
  };
  input.addEventListener('input', () => {
    const { chips: made, rest } = splitComma(input.value); // a comma ends a chip, as in the chip editor
    for (const c of made) choose(c);
    draft = rest; input.value = rest;
    update();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!k.normalize(draft)) return;
    choose(draft);
    draft = ''; input.value = '';
    update();
    input.focus();
  });
  apply.addEventListener('click', () => onApply([...chosen]));
  update();
  return { setAsk: (on) => { ask.hidden = !on; }, focus: () => input.focus(), update };
}

/** Fills host with the delete question. */
export function fillDeletePart(host, { count, onYes, onKeep }) {
  count = count(); // a new count fills the part again
  const one = count === 1;
  const yes = button('bulk-yes', one ? 'Delete it' : `Delete ${count}`);
  const keep = button('bulk-keep', one ? 'Keep it' : 'Keep them');
  const row = el('div', 'bulk-row');
  row.append(yes, keep);
  host.replaceChildren(el('strong', '', one ? 'Delete this recording?' : `Delete these ${count} recordings?`), el('span', 'bulk-hint', 'The audio, the transcript and the write-up go too.'), row);
  yes.addEventListener('click', onYes);
  keep.addEventListener('click', onKeep);
  return { focus: () => keep.focus() };
}
