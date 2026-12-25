import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports with root paths ("/lib/..."). The DOM helpers, the chip editors and the outbox are stubs.
const stubs = {
  '/lib/recording/dom.js': 'export const html = () => globalThis.stubForm();',
  '/lib/light-boot.js': 'export const light = Promise.resolve({ seat: (spot) => globalThis.stubSeat?.(spot) });',
  '/lib/chip-editor.js': 'export const formEditors = (slots, load, prefix, onChange) => { const v = { attendees: [], tags: [] }; globalThis.stubPick = (name, list) => { v[name] = list; onChange(name); }; const get = () => ({ ...v }); return { set(form, names = []) { for (const n of names) v[n] = form[n] ?? []; }, get, peek: get }; };',
  '/lib/outbox.js': 'export const all = async () => []; export const get = async () => undefined; export const setMetadata = () => globalThis.stubWrite();',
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
  classList: { toggle() {} },
  append() {},
  contains: () => false,
  replaceChildren() {},
  querySelector(selector) { return (this.children[selector] ??= element()); },
});
globalThis.stubForm = element;
globalThis.Option = class {};
globalThis.addEventListener = () => {}; // Node has no window
globalThis.document = { activeElement: null };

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

// A recording on the page whose form is filled with `of(...)` answers.
const of = (title, attendees = []) => ({ id: 'r1', state: 'Done', title, attendees, tags: [], locales: 'nl-NL' });
function filled() {
  globalThis.fetch = async () => ({ ok: false });
  let saved;
  const ctx = { signal: new AbortController().signal, id: () => 'r1', toast() {}, detailsSaved() {}, api: {}, patch: async () => ({ ok: true, json: async () => saved }), poll: async () => {} };
  const view = details(ctx);
  ctx.apply = (r, o) => view.update(r, o);
  const form = view.el.querySelector('#form');
  form.querySelector('[type=submit]').parentElement = element();
  const title = view.el.querySelector('#title');
  return {
    view, title, ctx,
    fill: (r) => view.update(r, { fill: true }),
    type: (text) => { title.value = text; form.listeners.input({ target: { id: 'title' } }); },
    save: async (answer) => { saved = answer; await form.listeners.submit({ preventDefault() {} }); await new Promise((r) => setImmediate(r)); },
  };
}

test('a changed field stays over every later fill, and the others are filled', async () => {
  const { view, title, fill, type } = filled();
  type('Mine');
  globalThis.stubPick('attendees', ['Ann']);
  await fill(of('Old', ['Bob']));
  await fill(of('Newer', ['Cas']));
  assert.equal(title.value, 'Mine');
  assert.equal(view.dirty(), true);
});

test('after a Save the next fill replaces the values', async () => {
  const { view, title, fill, type, save } = filled();
  type('Mine');
  await fill(of('Old'));
  await save(of('Mine'));
  await fill(of('From another device'));
  assert.equal(title.value, 'From another device');
  assert.equal(view.dirty(), false);
});

test('while the details wait, she is seated only after the form has the values', async () => {
  const { view, fill } = filled();
  const seats = [];
  globalThis.stubSeat = (spot) => seats.push(spot);
  const title = view.el.querySelector('#title');
  await fill({ ...of('Has a title'), state: 'AwaitingDetails' });
  await new Promise((r) => setImmediate(r));
  assert.equal(title.value, 'Has a title');
  assert.deepEqual(seats.map((s) => s === view.el.querySelector('#peoplePerch')), [true]);
});

test('a start that failed keeps Save until the recording no longer waits', async () => {
  const { view, ctx, fill, save } = filled();
  ctx.api.confirm = async () => { throw new Error('the answer was lost'); };
  const bar = view.el.querySelector('#saveRow'), says = view.el.querySelector('#saveSays');
  const waiting = { ...of('Title'), state: 'AwaitingDetails' };
  await fill(waiting);
  await save(waiting);
  assert.equal(says.textContent, 'Saved, but not started.');
  view.update(waiting); // a poll that still waits
  assert.equal(says.textContent, 'Saved, but not started.');
  view.update({ ...waiting, state: 'Queued' }); // the start did reach the server
  assert.equal(bar.hidden, true);
});
