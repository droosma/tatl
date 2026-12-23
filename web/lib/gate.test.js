import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewForSession, viewForList, showView } from './gate.js';

test('the session chooses the view; offline keeps the app', () => {
  assert.deepEqual(['login', 'denied', 'ok', 'offline'].map(viewForSession), ['signin', 'denied', 'app', 'app']);
});

test('the list answer chooses the view; a failed load keeps the app', () => {
  assert.deepEqual([401, 403, 200, 500, undefined].map(viewForList), ['signin', 'denied', 'app', 'app', 'app']);
});

test('showView shows one view, and none for the app', () => {
  const nodes = { gate: {}, signin: {}, noAccess: {} };
  const doc = { body: { dataset: { view: 'wait' } }, getElementById: (id) => nodes[id] };
  const state = () => [doc.body.dataset.view, nodes.gate.hidden, nodes.signin.hidden, nodes.noAccess.hidden];
  showView('signin', doc);
  assert.deepEqual(state(), ['signin', false, false, true]);
  showView('denied', doc);
  assert.deepEqual(state(), ['denied', false, true, false]);
  showView('slow', doc);
  assert.deepEqual(state(), ['slow', true, true, true]);
  showView('app', doc);
  assert.deepEqual(state(), [undefined, true, true, true]);
});
