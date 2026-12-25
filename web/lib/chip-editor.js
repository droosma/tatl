import { matchChips, matchParts, normalizeTag, normalizeAttendee, splitComma } from './chips.js';

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (text, label, className, onClick) => {
  const b = el('button', className, text);
  b.type = 'button';
  b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  return b;
};

/**
 * Chip editor for a list of short strings. All text is set with textContent.
 * Returns { element, getValues(), setValues(list), setSuggestions(list) }. getValues() commits a pending draft.
 * setValues() replaces the chips and leaves the draft, the focus and the open list: a person may be typing.
 * noun: the plural for the limit text, "At most 20 tags".
 */
export function createChipEditor({ id, label, noun = label.toLowerCase(), placeholder = '', values = [], suggestions = [], normalize, max, maxLength, onChange = () => {} }) {
  let known = suggestions;
  const chosen = [...values];
  const element = el('div', 'chip-editor');
  const labelEl = el('label', '', label);
  labelEl.htmlFor = id;
  const chosenRow = el('div', 'chips');
  chosenRow.setAttribute('role', 'group');
  chosenRow.setAttribute('aria-label', label);
  const input = el('input');
  Object.assign(input, { id, type: 'text', autocomplete: 'off', enterKeyHint: 'done', placeholder, maxLength });
  input.setAttribute('autocapitalize', 'none');
  const hint = el('p', 'meta');
  hint.setAttribute('role', 'status');
  const list = el('div', 'suggest-list');
  list.id = `${id}-list`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', `Suggested ${noun}`);
  list.hidden = true;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  const box = el('div', 'chip-box'); // a form can draw the chips and the input as one field
  box.append(chosenRow, input);
  element.append(labelEl, box, list, hint);
  let matches = [];
  let active = 0;
  let open = true; // Esc closes the list until the next keystroke

  function pick(v) {
    input.value = '';
    open = false;
    add(v);
    render();
  }
  function renderList() {
    matches = open && chosen.length < max ? matchChips(input.value, known, chosen) : [];
    active = Math.min(active, Math.max(matches.length - 1, 0));
    list.replaceChildren(...matches.map((v, i) => {
      const opt = el('div', 'suggest-opt');
      opt.id = `${id}-opt-${i}`;
      opt.setAttribute('role', 'option');
      opt.setAttribute('aria-label', v); // the bold pieces would split the spoken name
      opt.setAttribute('aria-selected', String(i === active));
      const text = el('span'); // one flex child, so the spaces between the pieces stay
      for (const part of matchParts(v, input.value)) text.append(part.hit ? el('b', '', part.text) : document.createTextNode(part.text));
      opt.append(text);
      opt.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
      opt.addEventListener('click', () => pick(v));
      return opt;
    }));
    list.hidden = matches.length === 0;
    input.setAttribute('aria-expanded', String(matches.length > 0));
    if (matches.length) input.setAttribute('aria-activedescendant', `${id}-opt-${active}`);
    else input.removeAttribute('aria-activedescendant');
  }

  function add(raw) {
    const value = normalize(raw);
    if (!value || chosen.some((c) => c.toLowerCase() === value.toLowerCase())) return true;
    if (chosen.length >= max) { hint.textContent = `At most ${max} ${noun}`; return false; }
    chosen.push(value);
    render();
    onChange();
    return true;
  }
  function commit() {
    if (input.value.trim() === '') return;
    if (add(input.value)) { input.value = ''; render(); }
  }
  function render() {
    if (chosen.length < max) hint.textContent = '';
    chosenRow.replaceChildren(...chosen.map((v) => button(`${v} ×`, `Remove ${v}`, 'chip-btn', () => {
      chosen.splice(chosen.indexOf(v), 1);
      render();
      onChange();
    })));
    renderList();
  }
  input.addEventListener('input', () => {
    if (input.value.includes(',')) { // a comma ends a chip
      const { chips, rest } = splitComma(input.value);
      input.value = rest;
      for (const p of chips) add(p);
    }
    open = true;
    active = 0;
    render();
  });
  input.addEventListener('blur', () => { open = false; renderList(); });
  input.addEventListener('keydown', (e) => {
    const n = matches.length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      renderList();
    } else if (e.key === 'Escape' && n) {
      e.preventDefault();
      open = false;
      renderList();
    } else if ((e.key === 'Enter' || e.key === 'Tab') && n) {
      e.preventDefault();
      pick(matches[active]);
    } else if (e.key === 'Enter') {
      e.preventDefault(); // Enter adds a chip. It must not submit the form.
      commit();
    }
  });
  render();

  return {
    element,
    getValues() { commit(); return [...chosen]; },
    peek: () => [...chosen], // the chips so far, without a half-typed draft
    draft: () => input.value.trim(),
    setValues(list) { chosen.splice(0, chosen.length, ...list); render(); },
    setSuggestions(list) { known = list; render(); },
  };
}

const SPECS = {
  attendees: { label: 'People', placeholder: 'Add a name', normalize: normalizeAttendee, max: 30, maxLength: 50 },
  tags: { label: 'Tags', placeholder: 'Add a tag', normalize: normalizeTag, max: 20, maxLength: 50 },
};

/** The People (attendees) and Tags editors of a form. Suggestions load once; the editors work without them. onChange(name): a person added or removed a chip; set() does not call it. */
export function formEditors(slots, load, prefix = '', onChange = () => {}) {
  const cache = {};
  const editors = {};
  const mount = (name, values) => {
    editors[name] = createChipEditor({ id: prefix + name, ...SPECS[name], values, suggestions: cache[name] ?? [], onChange: () => onChange(name) });
    slots[name].replaceChildren(editors[name].element);
  };
  for (const name of Object.keys(SPECS)) {
    load(name).then((list) => { cache[name] = list; editors[name]?.setSuggestions(list); });
  }
  return {
    set: (v, names = Object.keys(SPECS)) => {
      for (const name of names) editors[name] ? editors[name].setValues(v[name] ?? []) : mount(name, v[name] ?? []);
    },
    // Like get(), but a half-typed draft counts as a value and stays in its input.
    peek: () => Object.fromEntries(Object.keys(SPECS).map((n) => [n, [...editors[n].peek(), ...[editors[n].draft()].filter(Boolean)]])),
    get: () => Object.fromEntries(Object.keys(SPECS).map((n) => [n, editors[n].getValues()])),
  };
}
