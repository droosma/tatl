import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal DOM shim: just what the editor uses.
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.value = ''; this.className = ''; this.textContent = ''; }
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attrs[k] = v; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  fire(t, e = {}) { const ev = { preventDefault() { ev.prevented = true; }, ...e }; (this.listeners[t] ?? []).forEach((f) => f(ev)); return ev; }
}
globalThis.document = { createElement: (t) => new Node_(t), createTextNode: (text) => ({ textContent: text }) };
const { createChipEditor, formEditors } = await import('./chip-editor.js');

const make = (o = {}) => createChipEditor({ id: 'tags', label: 'Tags', normalize: (s) => s.trim().toLowerCase(), max: 3, maxLength: 50, ...o });
const parts = (ed) => { const [chosen, input] = ed.element.children[1].children; return { input, chosen, matches: ed.element.children[2], hint: ed.element.children[3] }; };
const type = (input, text) => { input.value = text; input.fire('input'); };

test('Enter adds a chip and does not submit', () => {
  const ed = make(); const { input, chosen } = parts(ed);
  type(input, ' Weekly ');
  assert.equal(input.fire('keydown', { key: 'Enter' }).prevented, true);
  assert.deepEqual(chosen.children.map((c) => c.textContent), ['weekly ×']);
  assert.equal(input.value, '');
});

test('comma adds and × removes', () => {
  const ed = make(); const { input, chosen } = parts(ed);
  type(input, 'a,b');
  assert.deepEqual(ed.getValues(), ['a', 'b']);
  chosen.children[0].fire('click');
  assert.deepEqual(ed.getValues(), ['b']);
});

test('a duplicate is not added', () => {
  const ed = make({ values: ['a'] });
  type(parts(ed).input, 'A,');
  assert.deepEqual(ed.getValues(), ['a']);
});

test('the limit shows the text', () => {
  const ed = make({ values: ['a', 'b', 'c'] });
  const { input, hint } = parts(ed);
  type(input, 'd');
  input.fire('keydown', { key: 'Enter' });
  assert.equal(hint.textContent, 'At most 3 tags');
  assert.deepEqual(ed.getValues(), ['a', 'b', 'c']);
});

test('getValues commits the draft', () => {
  const ed = make(); type(parts(ed).input, 'draft');
  assert.deepEqual(ed.getValues(), ['draft']);
});

test('suggestions are options: first is active, Enter picks it, click picks too', () => {
  const ed = make({ suggestions: [{ value: 'Ann', count: 2 }, { value: 'Anton', count: 1 }] }); const { input, matches } = parts(ed);
  type(input, 'an');
  assert.deepEqual(matches.children.map((c) => c.children[0].children.map((p) => p.textContent).join('')), ['Ann', 'Anton']);
  assert.equal(input.attrs['aria-activedescendant'], 'tags-opt-0');
  input.fire('keydown', { key: 'ArrowDown' });
  assert.equal(input.attrs['aria-activedescendant'], 'tags-opt-1');
  input.fire('keydown', { key: 'Enter' });
  assert.deepEqual(ed.getValues(), ['anton']);
  type(input, 'an');
  matches.children[0].fire('click');
  assert.deepEqual(ed.getValues(), ['anton', 'ann']);
});

test('Esc closes the list and Enter then adds the typed text', () => {
  const ed = make({ suggestions: [{ value: 'Ann', count: 2 }] }); const { input, matches } = parts(ed);
  type(input, 'an');
  input.fire('keydown', { key: 'Escape' });
  assert.equal(matches.children.length, 0);
  input.fire('keydown', { key: 'Enter' });
  assert.deepEqual(ed.getValues(), ['an']);
});

test('setValues replaces the chips and keeps the draft and the list of a person who types', () => {
  const ed = make({ suggestions: [{ value: 'Ann', count: 1 }] });
  const { input, chosen, matches } = parts(ed);
  type(input, 'an');
  ed.setValues(['bob']);
  assert.deepEqual(chosen.children.map((c) => c.textContent), ['bob ×']);
  assert.equal(input.value, 'an');
  assert.equal(matches.children.length, 1);
});

test('a second form fill keeps the draft and the open list in the mounted editor and replaces its chips', async () => {
  const slots = { attendees: new Node_('div'), tags: new Node_('div') };
  const form = formEditors(slots, async () => [{ value: 'Ann', count: 1 }]);
  form.set({ tags: ['old'] });
  await new Promise(setImmediate); // the suggestions load
  type(parts({ element: slots.tags.children[0] }).input, 'an');
  form.set({ tags: ['bob'] });
  const { input, chosen, matches } = parts({ element: slots.tags.children[0] }); // what the slot shows now
  assert.deepEqual(chosen.children.map((c) => c.textContent), ['bob ×']);
  assert.equal(input.value, 'an');
  assert.equal(matches.children.length, 1);
});
