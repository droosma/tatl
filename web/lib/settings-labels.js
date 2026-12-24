// People and Tags: the values as chips with their count. One pressed chip opens Rename and Remove.
// Two chosen chips give "Make <second> the same person as <first>", with a question first. Values go in as textContent only.
import { matchChips } from './chips.js';
import { renameMode } from './labels.js';
import { h, btn, json, recordings } from './settings-dom.js';

const KINDS = {
  attendees: { kind: 'attendee', id: 'people', title: 'People', one: 'person', hint: 'Press a name to rename or remove it. Choose two to make them one person, for a name that I spelled twice.' },
  tags: { kind: 'tag', id: 'tags', title: 'Tags', one: 'tag', hint: 'Press a tag to rename or remove it. Choose two to make them one tag.' },
};

function labelCard(name) {
  const { kind, id, title, one, hint } = KINDS[name];
  let items = [];
  let chosen = []; // values in the order they were pressed: at most two
  const filter = h('input', { type: 'search', id: `${name}-filter`, placeholder: `Filter ${title.toLowerCase()}`, autocomplete: 'off' });
  const chips = h('div', { className: 'set-chips' });
  const panel = h('div', { className: 'set-panel' }); // in the list of chips, under the row of the chip pressed last
  const status = h('p', { role: 'status', id: `${name}-status` });
  const post = (action, body) => json('POST', `/api/${name}/${action}`, body);
  const count = (v) => items.find((x) => x.value === v)?.count ?? 0;

  async function reload(message) {
    const response = await fetch(`/api/${name}`);
    items = response.ok ? ((await response.json())[name] ?? []) : [];
    chosen = chosen.filter((v) => items.some((x) => x.value === v));
    status.textContent = response.ok ? (message ?? '') : `Could not load ${title.toLowerCase()}.`;
    draw();
  }
  function draw() {
    const shown = filter.value.trim() ? new Set(matchChips(filter.value, items, [], Infinity)) : null;
    chips.replaceChildren(...items.filter((x) => !shown || shown.has(x.value) || chosen.includes(x.value)).map((x) => {
      const b = h('button', { type: 'button', className: 'set-chip', onclick: () => press(x.value) }, h('span', { textContent: x.value }), h('span', { className: 'count', textContent: String(x.count) }));
      b.setAttribute('aria-pressed', String(chosen.includes(x.value)));
      b.setAttribute('aria-label', `${x.value}, ${recordings(x.count)}`);
      return b;
    }));
    panel.replaceChildren(...(chosen.length === 2 ? merging() : chosen.length === 1 ? editing(chosen[0]) : []));
    place();
  }
  const chipOf = (value) => [...chips.children].find((b) => b !== panel && b.firstChild.textContent === value);
  /** Puts the panel after the last chip of the row that holds the chip pressed last. */
  function place() {
    const last = chosen.length ? chipOf(chosen.at(-1)) : null;
    if (!last) return panel.remove();
    const row = [...chips.children].filter((b) => b !== panel && b.offsetTop === last.offsetTop).at(-1);
    if (row.nextSibling !== panel) {
      const focused = panel.contains(document.activeElement) ? document.activeElement : null;
      row.after(panel);
      focused?.focus(); // a move takes the focus away
    }
    panel.style.setProperty('--tip', `${last.offsetLeft + last.offsetWidth / 2 - panel.offsetLeft}px`);
  }
  function press(value) {
    chosen = chosen.includes(value) ? chosen.filter((v) => v !== value) : [...chosen, value].slice(-2);
    draw();
    chipOf(value)?.focus(); // draw made new buttons: keep the keyboard place
  }
  const done = async (response, verb, fail) => {
    if (!response.ok) { status.textContent = fail; return; }
    chosen = [];
    await reload(`${verb} ${recordings((await response.json()).changed)}.`);
  };
  function editing(value) {
    const input = h('input', { type: 'text', value, maxLength: 64, id: `${name}-rename` });
    input.defaultValue = value;
    input.setAttribute('aria-label', `New name for ${value}`);
    const save = h('button', { type: 'submit', className: 'primary' });
    const note = h('span', { className: 'note' });
    const sync = () => {
      const mode = renameMode(items, value, input.value, kind);
      save.textContent = mode === 'merge' ? 'Merge' : 'Rename';
      save.disabled = mode === 'same' || mode === 'invalid';
      note.textContent = mode === 'merge' ? 'This name exists. The two become one.' : '';
    };
    input.addEventListener('input', sync);
    sync();
    const form = h('form', { className: 'edit' }, input, save, note);
    form.addEventListener('submit', async (event) => { event.preventDefault(); await done(await post('rename', { from: value, to: input.value }), 'Renamed in', 'Rename failed.'); });
    const remove = h('div', { className: 'confirm' }, btn('Remove', () => ask(), 'danger'));
    remove.firstChild.setAttribute('aria-label', `Remove ${value}`);
    function ask() {
      remove.replaceChildren(h('span', { className: 'value', textContent: `Remove ${value} from ${recordings(count(value))}?` }),
        btn('Remove', async () => done(await post('delete', { value }), 'Removed from', 'Remove failed.'), 'danger'), btn('Cancel', () => draw()));
    }
    return [form, remove];
  }
  function merging() {
    const [first, second] = chosen;
    const ask = h('div', { className: 'confirm' }, btn(`Make ${second} the same ${one} as ${first}`, () => {
      ask.replaceChildren(h('span', { className: 'value', textContent: `Make ${second} the same ${one} as ${first}? ${recordings(count(second))} change.` }),
        btn('Make them one', async () => done(await post('rename', { from: second, to: first }), 'Merged in', 'Merge failed.'), 'primary'), btn('Cancel', () => draw()));
    }, 'primary'));
    return [ask];
  }
  filter.addEventListener('input', draw);
  // A new width makes new rows. The panel is taken out first, so that the rows are those of the chips alone.
  let width = 0;
  new ResizeObserver(() => {
    if (chips.clientWidth === width) return;
    width = chips.clientWidth;
    if (!chosen.length) return;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    panel.remove();
    place();
    focused?.focus();
  }).observe(chips);
  reload();
  return h('section', { className: 'card set-card', id }, h('h2', { textContent: title }), h('p', { className: 'muted', textContent: hint }),
    h('label', { htmlFor: filter.id, className: 'vh', textContent: `Filter ${title.toLowerCase()}` }), filter, chips, status);
}

export const peopleCard = () => labelCard('attendees');
export const tagsCard = () => labelCard('tags');
