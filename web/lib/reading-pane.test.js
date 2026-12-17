import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadingPane, isPlainClick } from './reading-pane.js';

const els = () => ({
  root: { dataset: {} }, title: {}, date: {}, open: {}, download: {}, body: { innerHTML: '', textContent: '' },
  copy: { addEventListener() {}, textContent: 'Copy' },
});
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const reply = (html, status = 200) => ({ ok: status === 200, status, text: async () => html });

test('a slow answer for an earlier row does not replace a later row', async () => {
  const slow = deferred();
  const fetchImpl = (url) => (url.includes('/a/') ? slow.promise : Promise.resolve(reply('<p>B</p>')));
  const e = els();
  const pane = createReadingPane(e, { fetchImpl });
  const first = pane.show({ id: 'a', title: 'A' }, 'x');
  await pane.show({ id: 'b', title: 'B' }, 'y');
  slow.resolve(reply('<p>A</p>'));
  await first;
  assert.equal(e.body.innerHTML, '<p>B</p>');
  assert.equal(pane.id, 'b');
  assert.equal(e.open.href, '/recording.html?id=b');
});

test('clear empties the pane and drops a late answer', async () => {
  const slow = deferred();
  const seen = [];
  const e = els();
  const pane = createReadingPane(e, { fetchImpl: () => slow.promise, onChange: (id) => seen.push(id) });
  const p = pane.show({ id: 'a', title: 'A' }, 'x');
  pane.clear();
  slow.resolve(reply('<p>A</p>'));
  await p;
  assert.equal(e.body.innerHTML, '');
  assert.equal(pane.id, null);
  assert.deepEqual(seen, ['a', null]);
  assert.equal(e.root.dataset.open, undefined);
});

test('a 404 empties the pane', async () => {
  const pane = createReadingPane(els(), { fetchImpl: async () => reply('', 404) });
  await pane.show({ id: 'a', title: 'A' }, 'x');
  assert.equal(pane.id, null);
});

test('only a plain left click opens the pane', () => {
  assert.equal(isPlainClick({ button: 0 }), true);
  for (const k of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) assert.equal(isPlainClick({ button: 0, [k]: true }), false);
  assert.equal(isPlainClick({ button: 1 }), false);
});
