import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startReporter, appVersion } from './reporter.js';

const setup = (extra = {}) => {
  const target = new EventTarget();
  const posts = [];
  startReporter({ version: 'abc', post: async (b) => { posts.push(JSON.parse(b)); }, target, ...extra });
  const fire = (message) => { const e = new Event('error'); Object.assign(e, { message, filename: '/lib/x.js', lineno: 7 }); target.dispatchEvent(e); };
  return { target, posts, fire };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test('an error posts once with a truncated message, file, line and version', async () => {
  const { posts, fire } = setup();
  fire('x'.repeat(500));
  await tick();
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0], { kind: 'error', message: 'x'.repeat(300), source: '/lib/x.js', line: 7, version: 'abc' });
});

test('11 errors give 10 posts', async () => {
  const { posts, fire } = setup();
  for (let i = 0; i < 11; i++) fire('boom');
  await tick();
  assert.equal(posts.length, 10);
});

test('a rejection posts kind rejection', async () => {
  const { target, posts } = setup();
  const e = new Event('unhandledrejection'); e.reason = new Error('nope');
  target.dispatchEvent(e);
  await tick();
  assert.equal(posts[0].kind, 'rejection');
  assert.equal(posts[0].message, 'nope');
});

test('a failing post is dropped without an unhandled rejection', async () => {
  const target = new EventTarget();
  startReporter({ version: 'abc', post: async () => { throw new TypeError('offline'); }, target });
  target.dispatchEvent(Object.assign(new Event('error'), { message: 'm' }));
  await tick();
});

test('an upload waiting over 10 minutes posts outbox_stuck once', async () => {
  const outbox = { pending: async () => [{ localId: 'a', file: {}, createdAt: 0 }, { localId: 'b', file: {}, createdAt: 9e5 }] };
  const posts = [];
  startReporter({ version: 'abc', post: async (b) => { posts.push(JSON.parse(b)); }, target: new EventTarget(), outbox, now: () => 1e6, checkEveryMs: 5 });
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(posts.map((p) => p.kind), ['outbox_stuck']);
});

test('appVersion reads the cache name', async () => {
  assert.equal(await appVersion({ keys: async () => ['other', 'tatl-0123456789ab'] }), '0123456789ab');
  assert.equal(await appVersion({ keys: async () => [] }), 'unknown');
});
