import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkPane, isPlainClick } from './work-pane.js';

const els = () => ({ root: { dataset: {} }, title: {}, date: {}, open: {}, body: { textContent: 'x' } });

test('show fills the head and tells the host', () => {
  const e = els(), seen = [];
  const pane = createWorkPane(e, { onChange: (id) => seen.push(id) });
  pane.show({ id: 'a', title: 'A' }, 'when');
  assert.equal(pane.id, 'a');
  assert.equal(e.title.textContent, 'A');
  assert.equal(e.open.href, '/recording.html?id=a');
  assert.equal(e.body.textContent, '');
  assert.equal(e.root.dataset.open, 'true');
  assert.deepEqual(seen, ['a']);
});

test('clear empties the pane', () => {
  const e = els(), seen = [];
  const pane = createWorkPane(e, { onChange: (id) => seen.push(id) });
  pane.show({ id: 'a', title: 'A' }, 'x');
  pane.clear();
  assert.equal(pane.id, null);
  assert.deepEqual(seen, ['a', null]);
  assert.equal(e.root.dataset.open, undefined);
});

test('only a plain left click opens the pane', () => {
  assert.equal(isPlainClick({ button: 0 }), true);
  for (const k of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) assert.equal(isPlainClick({ button: 0, [k]: true }), false);
  assert.equal(isPlainClick({ button: 1 }), false);
});
