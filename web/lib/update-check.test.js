import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateChecker } from './update-check.js';

function setup(update) {
  let t = 1_000_000;
  const calls = [];
  const check = updateChecker({ update: () => { calls.push(t); return update?.(); }, now: () => t });
  return { check, calls, at: (s) => { t = 1_000_000 + s * 1000; } };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('two calls 10 s apart call update once', async () => {
  const { check, calls, at } = setup();
  check(); at(10); check(); await tick();
  assert.equal(calls.length, 1);
});

test('calls 61 s apart call update twice', async () => {
  const { check, calls, at } = setup();
  check(); at(61); check(); await tick();
  assert.equal(calls.length, 2);
});

test('a rejected update does not throw, and the next call after the gap runs', async () => {
  const { check, calls, at } = setup(() => Promise.reject(new Error('offline')));
  check(); await tick();
  at(61); check(); await tick();
  assert.equal(calls.length, 2);
});

test('a synchronous throw in update is ignored', async () => {
  const { check, calls } = setup(() => { throw new Error('x'); });
  check(); await tick();
  assert.equal(calls.length, 1);
});
