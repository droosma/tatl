// "How carefully I work": each step with its switch where it has one, and the model in plain words.
import { stepRows, stepPayload, stepErrors } from './settings-steps.js';
import { h, btn, field, json } from './settings-dom.js';

export const CHOICES = [['haiku', 'Quick'], ['sonnet', 'Careful'], ['opus', 'Thorough']];
const WORDS = { correct: ['Correct', 'Fix words I misheard'], speakers: ['Who is who', 'Prepare the voices'], output: ['Write it up', 'The text you read'] };

export function modelCard() {
  const status = h('p', { role: 'status', id: 'steps-status' });
  const list = h('div', { id: 'steps' });
  const lead = h('p', { className: 'muted set-lead', textContent: 'Quick is done soonest. Thorough thinks longest. Choose it for each step.' });
  const root = h('section', { className: 'card set-card', id: 'steps-card' }, h('h2', { textContent: 'How carefully I work' }), lead, list, status);

  function stepRow(row) {
    const id = `step-${row.step}`;
    const [name, what] = WORDS[row.step] ?? [row.label, ''];
    const state = { enabled: row.enabled, model: row.model, other: !CHOICES.some(([m]) => m === row.model) };
    const err = h('p', { id: `${id}-err`, role: 'alert' });
    const put = async (said) => {
      err.textContent = '';
      const response = await json('PUT', `/api/settings/steps/${row.step}`, stepPayload(state));
      if (response.ok) { model.defaultValue = state.model; status.textContent = `Saved. ${said}`; return true; }
      err.textContent = response.status === 400 ? (stepErrors((await response.json()).errors).model ?? 'Rejected.') : 'Save failed.';
      return false;
    };
    const group = h('div', { className: 'seg-group', role: 'group', ariaLabel: name });
    const model = h('input', { id: `${id}-model`, type: 'text', value: row.model, maxLength: 64, required: true });
    model.defaultValue = row.model;
    model.setAttribute('aria-describedby', err.id);
    const custom = h('form', { className: 'set-other' }, field(model.id, 'Model', model), h('div', { className: 'actions' }, h('button', { type: 'submit', className: 'primary', textContent: 'Save' })));
    const draw = () => {
      const inList = CHOICES.some(([m]) => m === state.model);
      group.replaceChildren(...CHOICES.map(([m, label]) => {
        const b = btn(label, async () => {
          const before = { ...state };
          Object.assign(state, { model: m, other: false });
          if (await put(`${name} is now ${label}.`)) model.value = m; else Object.assign(state, before);
          draw();
        });
        b.setAttribute('aria-pressed', String(!state.other && state.model === m));
        b.disabled = !state.enabled;
        return b;
      }), Object.assign(btn('Other', () => { state.other = true; draw(); model.focus(); }), { ariaPressed: String(state.other), disabled: !state.enabled }));
      custom.hidden = !state.other || !state.enabled;
    };
    custom.addEventListener('submit', async (event) => {
      event.preventDefault();
      const before = state.model;
      state.model = model.value.trim();
      if (!await put(`${name} now uses ${state.model}.`)) state.model = before;
      draw();
    });
    const head = h('div', { className: 'set-step-name' }, h('strong', { textContent: name }), h('span', { className: 'muted', textContent: what }));
    const toggle = h('div', { className: 'set-switch' }); // empty for a step that cannot be off, so that the rows are equal
    if (row.canSwitchOff) {
      const on = h('input', { id: `${id}-on`, type: 'checkbox', checked: row.enabled });
      on.addEventListener('change', async () => {
        state.enabled = on.checked;
        if (!await put(`${name} is ${on.checked ? 'on' : 'off'}.`)) { state.enabled = !on.checked; on.checked = state.enabled; }
        draw();
      });
      toggle.append(h('label', { className: 'switch', htmlFor: on.id }, on, h('span', { className: 'vh', textContent: `${name} is on` })));
    }
    draw();
    return h('div', { className: 'set-step' }, head, group, toggle, custom, err);
  }

  (async () => {
    const response = await fetch('/api/settings/steps');
    if (!response.ok) { status.textContent = 'Could not load the steps.'; return; }
    list.replaceChildren(...stepRows(await response.json()).map(stepRow));
  })();
  return root;
}
