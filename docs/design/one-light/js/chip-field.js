// One box with chips and the place to type the next one. Suggestions hang under it. Used for people and tags. Owner: area "reading".
import { h, fill, chip, icon, uid } from './kit.js';

/** chipField({ label, value: ['Mara'], options: () => [{ name, count }], placeholder, help, onChange(values) }). el.values() and el.half() (a name you typed and did not add yet). */
export function chipField({ label, value, options, placeholder, help, onChange }) {
  const id = uid('c'), list = [...value], said = h('span.vh', { role: 'status' }), pop = h('ul.chip-pop', { id: `${id}l`, role: 'listbox', 'aria-label': label, hidden: true }); let now = -1, rows = [];
  const input = h('input', { id, role: 'combobox', autocomplete: 'off', 'aria-expanded': 'false', 'aria-controls': `${id}l`, 'aria-autocomplete': 'list', 'aria-describedby': help ? `${id}h` : null, enterkeyhint: 'done', placeholder });
  const chips = h('div.chip-box', { onclick: (e) => { if (e.target === chips) input.focus(); } });
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  function paint() { fill(chips, list.map((v) => chip({ label: v, onRemove: () => { list.splice(list.indexOf(v), 1); said.textContent = `${v} removed`; paint(); input.focus(); onChange?.(list); } })), input); input.placeholder = placeholder; input.setAttribute('aria-label', `${label}. ${placeholder}`); }
  function add(name) { const v = name.trim().replace(/,$/, ''); if (!v) return; const known = options().find((o) => same(o.name, v))?.name ?? v; if (!list.some((x) => same(x, known))) { list.push(known); said.textContent = `${known} added`; } input.value = ''; paint(); input.focus(); suggest(); onChange?.(list); }
  function suggest(open = true) {
    const q = input.value.trim().toLowerCase(), all = options().filter((o) => !list.some((x) => same(x, o.name)) && o.name.toLowerCase().includes(q)).slice(0, 6); rows = all.map((o) => o.name); const fresh = q && !options().some((o) => same(o.name, q)) && !list.some((x) => same(x, q)); if (fresh) rows.push(input.value.trim());
    now = q && rows.length ? 0 : -1; fill(pop, rows.map((r, i) => h('li', { role: 'option', id: `${id}o${i}`, 'aria-selected': String(i === now), onpointerdown: (e) => { e.preventDefault(); add(r); } }, fresh && i === rows.length - 1 ? [icon('plus', 16), `Add “${r}”`] : [r, h('span.meta', String(all[i].count))])));
    const show = open && rows.length > 0; pop.hidden = !show; input.setAttribute('aria-expanded', String(show)); mark();
  }
  const mark = () => { [...pop.children].forEach((e, i) => e.setAttribute('aria-selected', String(i === now))); now >= 0 && !pop.hidden ? input.setAttribute('aria-activedescendant', `${id}o${now}`) : input.removeAttribute('aria-activedescendant'); };
  input.addEventListener('input', () => { if (input.value.includes(',')) { const parts = input.value.split(','), rest = parts.pop().trimStart(); parts.forEach(add); input.value = rest; } suggest(); onChange?.(list); });
  input.addEventListener('focus', () => suggest()); input.addEventListener('blur', () => suggest(false));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (now >= 0 && !pop.hidden) add(rows[now]); else add(input.value); }
    else if (e.key === 'Backspace' && !input.value && list.length) { said.textContent = `${list.at(-1)} removed`; list.pop(); paint(); input.focus(); suggest(); onChange?.(list); }
    else if (/^Arrow(Down|Up)$/.test(e.key)) { e.preventDefault(); if (pop.hidden) return suggest(); const down = e.key === 'ArrowDown'; now = now < 0 ? (down ? 0 : rows.length - 1) : (now + (down ? 1 : -1) + rows.length) % rows.length; mark(); }
    else if (e.key === 'Escape' && !pop.hidden) { e.stopPropagation(); suggest(false); }
  });
  paint(); const el = h('div.field.chip-field', h('label', { for: id }, label), h('div.box', chips), pop, said, help && h('p.help', { id: `${id}h` }, help)); return Object.assign(el, { values: () => list, half: () => input.value.trim(), control: input });
}
