import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { speechCard, claudeCard } from './settings-connections.js';
import { formatWhen, reasonSentence } from './status.js';

// Just enough DOM for a card: properties, children, listeners and lookup by id, class or tag.
class Element {
  constructor(tagName) { Object.assign(this, { tagName, children: [], listeners: {}, hidden: false, disabled: false, value: '', textContent: '', isConnected: true }); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = kids; }
  setAttribute() {}
  focus() {}
  addEventListener(type, fn) { this.listeners[type] = fn; }
  querySelector(selector) {
    const match = (e) => (selector[0] === '#' ? e.id === selector.slice(1) : selector[0] === '.' ? e.className?.split(' ').includes(selector.slice(1)) : e.tagName === selector);
    for (const kid of this.children.filter((k) => k instanceof Element)) {
      const found = match(kid) ? kid : kid.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}
globalThis.document = { createElement: (tag) => new Element(tag) };
globalThis.confirm = () => true;

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const FINISHED = '2026-12-02T10:00:00Z';
const passed = { status: 'passed', reason: null, finishedAt: FINISHED };
const failed = (reason) => ({ status: 'failed', reason, finishedAt: FINISHED });
const pending = { status: 'pending', reason: null, finishedAt: null };
const RUNNING = { status: 'running', reason: null, finishedAt: null };
const CLOCK = new Date(0); // the mocked Date starts here, so each date of the card shows its year
const WORKS = `Works. Tested ${formatWhen(FINISHED, { now: CLOCK })}.`;
const text = (e) => e.textContent + e.children.map((k) => (k instanceof Element ? text(k) : k)).join('');

// A card with a fake server. `server` holds what GET, PUT and POST /test answer; `posts` counts the tests asked for.
async function setup(t, make = speechCard, server = {}) {
  const s = { saved: true, test: null, post: 202, put: 204, posts: 0, gets: 0, offline: false, getFails: false, ...server };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(globalThis, 'fetch', async (path, init = {}) => {
    if (s.offline) throw new TypeError('offline');
    const reply = (status, body) => ({ status, ok: status < 300, json: async () => body });
    if (path.endsWith('/test')) { s.posts++; if (s.post === 202) s.test = pending; return reply(s.post); }
    if (init.method === 'PUT') { if (s.put < 300) { s.saved = true; s.test = null; } return reply(s.put, { requeued: 0 }); }
    if (init.method === 'DELETE') { s.saved = false; return reply(204); }
    if (s.getFails) throw new TypeError('offline');
    s.gets++;
    return s.saved ? reply(200, { endpoint: 'https://ears.example/', keyLast4: '1234', tokenLast4: '9876', expiresAbout: '2027-12-01T00:00:00Z', test: s.test }) : reply(404);
  });
  const root = make();
  await flush();
  const id = root.id;
  const button = root.querySelector(`#${id}-test`);
  const line = root.querySelector(`#${id}-test-result`);
  const card = {
    s, root, button, line,
    why: root.querySelector(`#${id}-why`),
    row: root.querySelector('.set-test'),
    press: async () => { button.onclick(); await flush(); },
    tick: async (ms = 5000) => { t.mock.timers.tick(ms); await flush(); },
    save: async () => { root.querySelector('form').listeners.submit({ preventDefault() {} }); await flush(); },
  };
  return card;
}

test('the button shows only for a saved connection, and opening the page sends no test', async (t) => {
  const c = await setup(t, speechCard, { saved: false });
  assert.equal(c.row.hidden, true);
  assert.equal(c.s.posts, 0);
});

test('a press shows testing until the test passed', async (t) => {
  const c = await setup(t);
  assert.equal(c.row.hidden, false);
  assert.equal(c.line.textContent, 'Not tested');
  await c.press();
  assert.equal(c.line.textContent, 'Testing…');
  assert.equal(c.button.disabled, true);
  c.s.test = RUNNING;
  await c.tick();
  assert.equal(c.line.textContent, 'Testing…');
  assert.equal(c.button.disabled, true);
  c.s.test = passed;
  await c.tick();
  assert.equal(c.line.textContent, WORKS);
  assert.equal(c.button.disabled, false);
  const gets = c.s.gets;
  await c.tick(60_000);
  assert.equal(c.s.gets, gets, 'no poll after the result');
});

for (const reason of ['speech-auth', 'speech-unavailable', 'speech-not-configured', 'claude-auth', 'claude-quota', 'claude-missing', 'claude-unavailable', 'claude-failed', 'internal']) {
  test(`a failed test shows the reason ${reason}`, async (t) => {
    const c = await setup(t, reason.startsWith('claude') ? claudeCard : speechCard);
    await c.press();
    c.s.test = failed(reason);
    await c.tick();
    const secret = reason.startsWith('claude') ? 'Token' : 'Key';
    assert.equal(c.line.textContent, reason.endsWith('-auth') ? `${secret} rejected` : 'Test failed');
    assert.equal(c.why.textContent, reasonSentence(reason));
    assert.equal(c.button.disabled, false);
  });
}

test('the last result is there on load; a running test is followed', async (t) => {
  const c = await setup(t, claudeCard, { test: RUNNING });
  assert.equal(c.line.textContent, 'Testing…');
  c.s.test = passed;
  await c.tick();
  assert.equal(c.line.textContent, WORKS);
  assert.equal(c.s.posts, 0);
});

test('409 reads the card again and hides the button', async (t) => {
  const c = await setup(t, speechCard, { post: 409 });
  c.s.saved = false;
  await c.press();
  assert.equal(c.row.hidden, true);
});

test('409 and then a failed GET shows a failure and enables the button', async (t) => {
  const c = await setup(t, speechCard, { post: 409 });
  c.s.getFails = true;
  await c.press();
  assert.equal(c.line.textContent, 'Could not load the connection. Try again later.');
  assert.equal(c.button.disabled, false);
});

for (const [name, make, current] of [['Speech', speechCard, '#current'], ['Claude', claudeCard, '#claude-current']]) {
  test(`${name}: a poll after a delete elsewhere shows nothing saved and no button`, async (t) => {
    const c = await setup(t, make);
    await c.press();
    c.s.saved = false;
    await c.tick();
    assert.match(c.line.textContent, /^Not set\./);
    assert.equal(c.root.querySelector(current).hidden, true);
    assert.equal(c.row.hidden, true);
    const gets = c.s.gets;
    await c.tick(60_000);
    assert.equal(c.s.gets, gets, 'no poll after that');
  });
}

test('a network error on the press says so; one during a poll is tried again', async (t) => {
  const c = await setup(t);
  c.s.offline = true;
  await c.press();
  assert.equal(c.line.textContent, 'The test did not start. Try again later.');
  assert.equal(c.button.disabled, false);
  c.s.offline = false;
  await c.press();
  c.s.offline = true;
  await c.tick();
  assert.equal(c.line.textContent, 'Testing…');
  c.s.offline = false;
  c.s.test = passed;
  await c.tick();
  assert.equal(c.line.textContent, WORKS);
});

test('the poll stops after 3 minutes', async (t) => {
  const c = await setup(t);
  await c.press();
  for (let i = 0; i < 36; i++) await c.tick();
  assert.equal(c.line.textContent, 'No answer yet. Try again later.');
  assert.equal(c.button.disabled, false);
  const gets = c.s.gets;
  await c.tick(60_000);
  assert.equal(c.s.gets, gets);
});

test('the poll stops when the card leaves the page', async (t) => {
  const c = await setup(t);
  await c.press();
  c.root.isConnected = false;
  const gets = c.s.gets;
  await c.tick();
  await c.tick();
  assert.equal(c.s.gets, gets);
});

test('a poll does not overwrite what the owner types', async (t) => {
  const c = await setup(t);
  await c.press();
  const endpoint = c.root.querySelector('#endpoint');
  endpoint.value = 'https://typ';
  await c.tick();
  assert.equal(endpoint.value, 'https://typ');
});

test('Save presses Test once; a refused Save does not', async (t) => {
  const c = await setup(t, speechCard, { put: 400 });
  await c.save();
  assert.equal(c.s.posts, 0);
  c.s.put = 204;
  await c.save();
  assert.equal(c.s.posts, 1);
  assert.equal(c.line.textContent, 'Testing…');
});

test('Claude: a Save without a new token starts no test, a new token does', async (t) => {
  const c = await setup(t, claudeCard, { put: 200 });
  await c.save();
  assert.equal(c.s.posts, 0);
  c.root.querySelector('#claude-token').value = 'x'.repeat(24);
  await c.save();
  assert.equal(c.s.posts, 1);
});

test('Delete hides the button and the result', async (t) => {
  const c = await setup(t, speechCard, { test: passed });
  assert.equal(c.line.textContent, WORKS);
  c.root.querySelector('#delete').onclick();
  await flush();
  assert.equal(c.row.hidden, true);
  assert.match(c.line.textContent, /^Not set\./);
});

test('a saved connection shows the host and the last four characters only; the token date has its year', async (t) => {
  const c = await setup(t);
  assert.equal(text(c.root.querySelector('#current')), 'ears.example•••• 1234');
  t.mock.timers.reset();
  const claude = await setup(t, claudeCard);
  assert.equal(text(claude.root.querySelector('#claude-current')), `•••• 9876Expires about ${formatWhen('2027-12-01T00:00:00Z', { time: false, now: CLOCK })}`);
  assert.match(text(claude.root.querySelector('#claude-current')), /2027/);
});
