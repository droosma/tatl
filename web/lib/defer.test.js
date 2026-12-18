import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defer, flushPending } from './defer.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const make = (log, name, ms = 40) => defer({ ms, apply: () => log.push(`apply ${name}`), send: () => log.push(`send ${name}`), revert: () => log.push(`revert ${name}`) });

test('sends after the time, once', async () => {
  const log = [];
  make(log, 'a');
  assert.deepEqual(log, ['apply a']);
  await sleep(80);
  assert.deepEqual(log, ['apply a', 'send a']);
});

test('Undo reverts and never sends', async () => {
  const log = [];
  make(log, 'a').undo();
  await sleep(80);
  assert.deepEqual(log, ['apply a', 'revert a']);
});

test('a second action sends the first at once', async () => {
  const log = [];
  make(log, 'a', 500);
  make(log, 'b');
  assert.deepEqual(log, ['apply a', 'send a', 'apply b']);
  flushPending({ keepalive: true });
  assert.deepEqual(log, ['apply a', 'send a', 'apply b', 'send b']);
});

test('the clock stops and goes on', async () => {
  const log = [];
  const h = make(log, 'a', 60);
  await sleep(30);
  h.pause();
  await sleep(100);
  assert.deepEqual(log, ['apply a']);
  h.resume();
  await sleep(15);
  assert.deepEqual(log, ['apply a']);
  await sleep(60);
  assert.deepEqual(log, ['apply a', 'send a']);
});
