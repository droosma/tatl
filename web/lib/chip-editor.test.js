import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal DOM shim: just what the editor uses.
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.value = ''; this.className = ''; this.textContent = ''; }
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(t, f) { (this.listeners[t] ??= []).push(f); }
  fire(t, e = {}) { const ev = { preventDefault() { ev.prevented = true; }, ...e }; (this.listeners[t] ?? []).forEach((f) => f(ev)); return ev; }
}
globalThis.document = { createElement: (t) => new Node_(t) };
const { createChipEditor } = await import('./chip-editor.js');

const make = (o = {}) => createChipEditor({ id: 'tags', label: 'Tags', normalize: (s) => s.trim().toLowerCase(), max: 3, maxLength: 50, ...o });
const parts = (ed) => ({ input: ed.element.children[2], chosen: ed.element.children[1], hint: ed.element.children[3], matches: ed.element.children[4] });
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

test('prefix suggestions are chips that add on click', () => {
  const ed = make({ suggestions: [{ value: 'Ann', count: 2 }] }); const { input, matches } = parts(ed);
  type(input, 'an');
  assert.deepEqual(matches.children.map((c) => c.textContent), ['+ Ann']);
  matches.children[0].fire('click');
  assert.deepEqual(ed.getValues(), ['ann']);
});
