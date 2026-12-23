import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports with root paths ("/lib/..."). The DOM helpers, the chip editors and the outbox are stubs.
const stubs = {
  '/lib/recording/dom.js': 'export const html = () => globalThis.stubForm();',
  '/lib/chip-editor.js': 'export const formEditors = () => ({ set() {}, get: () => ({ attendees: [], tags: [] }) });',
  '/lib/outbox.js': 'export const get = async () => undefined; export const setMetadata = () => globalThis.stubWrite();',
};
register('data:text/javascript,' + encodeURIComponent(`const stubs = ${JSON.stringify(stubs)};
export const resolve = (spec, context, next) => {
  if (stubs[spec]) return { url: 'data:text/javascript,' + encodeURIComponent(stubs[spec]), shortCircuit: true };
  return next(spec.startsWith('/lib/') ? new URL('.' + spec, ${JSON.stringify(new URL('../../', import.meta.url).href)}).href : spec, context);
};`));
const { details } = await import('./details.js');

const element = () => ({
  value: '', hidden: false, listeners: {}, children: {},
  addEventListener(type, fn) { this.listeners[type] = fn; },
  replaceChildren() {},
  querySelector(selector) { return (this.children[selector] ??= element()); },
});
globalThis.stubForm = element;
globalThis.Option = class {};
globalThis.addEventListener = () => {}; // Node has no window

// A Save during the upload with a write that stays open, then the owner types.
function saveThenType() {
  let write;
  globalThis.stubWrite = () => new Promise((resolve, reject) => { write = { resolve, reject }; });
  const view = details({ signal: new AbortController().signal, id: () => null, localId: 'A', toast() {} });
  const form = view.el.querySelector('#form');
  form.listeners.input();
  const saving = form.listeners.submit({ preventDefault() {} });
  return { view, saving, type: form.listeners.input, write: async () => { await new Promise((r) => setImmediate(r)); return write; } };
}

test('text typed while the details are kept is still unsaved after the write', async () => {
  const { view, saving, type, write } = saveThenType();
  const pending = await write();
  assert.equal(view.dirty(), false);
  type();
  assert.equal(view.dirty(), true);
  pending.resolve();
  await saving;
  assert.equal(view.dirty(), true);
});

test('a failed write leaves the form unsaved', async () => {
  const { view, saving, write } = saveThenType();
  (await write()).reject(new Error('storage full'));
  await assert.rejects(saving, /storage full/);
  assert.equal(view.dirty(), true);
});
