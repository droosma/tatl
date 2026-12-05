import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { connectLive, pollDelay } from './live.js';

class FakeSocket {
  static all = [];
  constructor(url) { this.url = url; this.closed = false; FakeSocket.all.push(this); }
  close() { this.closed = true; }
}
const fakeDoc = () => {
  const listeners = [];
  return {
    hidden: false, location: { protocol: 'https:', host: 'tatl.test' },
    addEventListener: (_, f) => listeners.push(f), removeEventListener: () => {},
    toggle(hidden) { this.hidden = hidden; listeners.forEach((f) => f()); },
  };
};
const setup = (t) => {
  FakeSocket.all = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = fakeDoc();
  const seen = [];
  const live = connectLive((m) => seen.push(m), { WebSocketImpl: FakeSocket, doc });
  return { doc, seen, live };
};

test('builds the wss url and reports open', (t) => {
  const { live } = setup(t);
  assert.equal(FakeSocket.all[0].url, 'wss://tatl.test/api/live');
  assert.equal(live.isOpen(), false);
  FakeSocket.all[0].onopen();
  assert.equal(live.isOpen(), true);
});

test('reconnects after 1, 2, 5, 15 and 15 s', (t) => {
  setup(t);
  for (const ms of [1000, 2000, 5000, 15000, 15000]) {
    const n = FakeSocket.all.length;
    FakeSocket.all[n - 1].onclose();
    t.mock.timers.tick(ms - 1);
    assert.equal(FakeSocket.all.length, n, `not before ${ms}`);
    t.mock.timers.tick(1);
    assert.equal(FakeSocket.all.length, n + 1, `at ${ms}`);
  }
});

test('onOpen runs on every open, so the page can reload what it missed', (t) => {
  FakeSocket.all = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let opens = 0;
  connectLive(() => {}, { WebSocketImpl: FakeSocket, doc: fakeDoc(), onOpen: () => opens++ });
  FakeSocket.all[0].onopen();
  assert.equal(opens, 1);
});

test('hidden closes the socket, visible reopens it', (t) => {
  const { doc, live } = setup(t);
  FakeSocket.all[0].onopen();
  doc.toggle(true);
  assert.equal(FakeSocket.all[0].closed, true);
  assert.equal(live.isOpen(), false);
  t.mock.timers.tick(60000);
  assert.equal(FakeSocket.all.length, 1);
  doc.toggle(false);
  assert.equal(FakeSocket.all.length, 2);
});

test('a JSON message reaches onMessage and bad JSON is ignored', (t) => {
  const { seen } = setup(t);
  FakeSocket.all[0].onmessage({ data: '{"type":"state","id":"a"}' });
  FakeSocket.all[0].onmessage({ data: 'nope' });
  assert.deepEqual(seen, [{ type: 'state', id: 'a' }]);
});

test('poll slows while the socket is open', () => {
  assert.equal(pollDelay(true), 30000);
  assert.equal(pollDelay(false), 5000);
});
