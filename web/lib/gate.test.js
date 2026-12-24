import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewForSession, viewForList, showView, startAccessRequest } from './gate.js';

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

// The no access view with fake nodes. `answers` are the replies in order: a status, a [status, state] pair or an Error.
async function accessView(...answers) {
  const nodes = {};
  const doc = { getElementById: (id) => nodes[id] ??= { hidden: ['askAccess', 'tryAgain', 'noAccessAsked', 'askError'].includes(id), dataset: {}, addEventListener(_, fn) { this.press = fn; }, focus() { this.focused = true; } } };
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    const [status, state] = [next].flat();
    return { status, ok: status < 300, json: async () => ({ state }) };
  };
  await startAccessRequest(doc, fetchFn);
  const shown = () => ['askAccess', 'noAccessText', 'noAccessAsked', 'askError'].filter((id) => !doc.getElementById(id).hidden);
  return { calls, shown, press: () => doc.getElementById('askAccess').press(), retry: () => doc.getElementById('tryAgain').press(), title: doc.getElementById('noAccessTitle'), notYet: doc.getElementById('notYet') };
}

test('the button shows only after the answer, and one press asks once', async () => {
  const view = await accessView([200, 'none'], [200, 'asked']);
  assert.deepEqual(view.shown(), ['askAccess', 'noAccessText']);
  await Promise.all([view.press(), view.press()]);
  assert.deepEqual(view.calls, ['GET /api/access-request', 'POST /api/access-request']);
  assert.deepEqual(view.shown(), ['noAccessAsked']);
  assert.equal(view.title.textContent, 'I asked');
  assert.equal(view.title.focused, true);
});

test('a person who asked earlier or is blocked gets no button', async () => {
  const asked = await accessView([200, 'asked']);
  assert.deepEqual(asked.shown(), ['noAccessAsked']);
  assert.equal(asked.title.focused, undefined);
  assert.deepEqual((await accessView([200, 'blocked'])).shown(), ['noAccessText']);
});

test('a failed request shows a message and keeps the button', async () => {
  for (const failure of [500, 429, 503, new Error('offline')]) {
    const view = await accessView([200, 'none'], failure, 200);
    await view.press();
    assert.deepEqual(view.shown(), ['askAccess', 'noAccessText', 'askError'], String(failure));
    await view.press();
    assert.deepEqual(view.shown(), ['noAccessAsked']);
  }
});

test('a refused or a late request shows the matching view', async () => {
  for (const [status, shown] of [[403, ['noAccessText']], [409, ['noAccessAsked']]]) {
    const view = await accessView([200, 'none'], status);
    await view.press();
    assert.deepEqual(view.shown(), shown);
  }
  assert.deepEqual((await accessView(new Error('offline'))).shown(), ['askAccess', 'noAccessText']);
});

test('Try again says that nobody answered yet, or that it could not check', async () => {
  const view = await accessView([200, 'asked'], 403, new Error('offline'));
  assert.deepEqual(view.shown(), ['noAccessAsked']);
  await view.retry();
  assert.equal(view.notYet.textContent, 'Not yet. Nobody has answered.');
  await view.retry();
  assert.equal(view.notYet.textContent, 'I could not check. Try again.');
  assert.deepEqual(view.calls, ['GET /api/access-request', 'GET /api/recordings', 'GET /api/recordings']);
});
