import { matchChips, normalizeTag, normalizeAttendee } from './chips.js';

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
 * Returns { element, getValues(), setSuggestions(list) }. getValues() commits a pending draft.
 * noun: the plural for the limit text, "At most 20 tags".
 */
export function createChipEditor({ id, label, noun = label.toLowerCase(), values = [], suggestions = [], normalize, max, maxLength, onChange = () => {} }) {
  let known = suggestions;
  const chosen = [...values];
  const element = el('div', 'chip-editor');
  const labelEl = el('label', '', label);
  labelEl.htmlFor = id;
  const chosenRow = el('div', 'chips');
  chosenRow.setAttribute('aria-label', label);
  const input = el('input');
  Object.assign(input, { id, type: 'text', autocomplete: 'off', enterKeyHint: 'done', maxLength });
  input.setAttribute('autocapitalize', 'none');
  const hint = el('p', 'meta');
  hint.setAttribute('role', 'status');
  const matchRow = el('div', 'chips');
  matchRow.setAttribute('aria-label', `Suggested ${noun}`);
  element.append(labelEl, chosenRow, input, hint, matchRow);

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
    matchRow.replaceChildren(...(chosen.length >= max ? [] : matchChips(input.value, known, chosen)).map((v) => button(`+ ${v}`, `Add ${v}`, 'chip-btn suggest', () => {
      input.value = '';
      add(v);
    })));
  }
  input.addEventListener('input', () => {
    if (input.value.includes(',')) { // a comma ends a chip
      const parts = input.value.split(',');
      input.value = parts.pop();
      for (const p of parts) add(p);
    }
    render();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // Enter adds a chip. It must not submit the form.
    commit();
  });
  render();

  return {
    element,
    getValues() { commit(); return [...chosen]; },
    setSuggestions(list) { known = list; render(); },
  };
}

const SPECS = {
  attendees: { label: 'Attendees', normalize: normalizeAttendee, max: 30, maxLength: 50 },
  tags: { label: 'Tags', normalize: normalizeTag, max: 20, maxLength: 50 },
};

/** The Attendees and Tags editors of a form. Suggestions load once; the editors work without them. */
export function formEditors(slots, load, prefix = '') {
  const cache = {};
  const editors = {};
  const mount = (name, values) => {
    editors[name] = createChipEditor({ id: prefix + name, ...SPECS[name], values, suggestions: cache[name] ?? [] });
    slots[name].replaceChildren(editors[name].element);
  };
  for (const name of Object.keys(SPECS)) {
    load(name).then((list) => { cache[name] = list; editors[name]?.setSuggestions(list); });
  }
  return {
    set: (v) => { for (const name of Object.keys(SPECS)) mount(name, v[name] ?? []); },
    get: () => Object.fromEntries(Object.keys(SPECS).map((n) => [n, editors[n].getValues()])),
  };
}
