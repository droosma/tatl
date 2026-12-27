import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRounds, stroke, voice, BURST_MS, DONE_MS, QUIET_MS, VISIT_EVERY_MS, VISIT_MS } from './light-rounds.js';

const row = (id, mood = 'listen', extra = {}) => ({ id, mood, done: false, seen: true, ...extra });
const rows = () => [row('a'), row('quiet', null), row('b', 'think'), row('c', 'think')];
// random 0: she stays 6 s at each row
const make = () => createRounds({ random: () => 0 });
const at = (rounds, now, input = {}) => rounds.next({ rows: rows(), heardAt: now, ...input }, now);

test('she goes through the working rows from top to bottom and again, with the mood of each', () => {
  const rounds = make();
  const seen = [0, 6000, 12000, 18000].map((now) => at(rounds, now)).map((s) => [s.id, s.mood]);
  assert.deepEqual(seen, [['a', 'listen'], ['b', 'think'], ['c', 'think'], ['a', 'listen']]);
  assert.equal(at(rounds, 18001).id, 'a', 'she stays until her time there is over');
});

test('her stay at a row is 6 to 12 s', () => {
  assert.equal(createRounds({ random: () => 0 }).next({ rows: rows(), heardAt: 0 }, 0).wake, 6000);
  assert.equal(createRounds({ random: () => 0.999 }).next({ rows: rows(), heardAt: 0 }, 0).wake, 11994);
});

test('with one working row she stays there', () => {
  const rounds = make();
  for (const now of [0, 6000, 30000]) assert.equal(rounds.next({ rows: [row('a')], heardAt: now }, now).id, 'a');
});

test('she goes only to rows in sight; with none she is at home', () => {
  const rounds = make();
  assert.equal(at(rounds, 0, { rows: [row('a', 'listen', { seen: false }), row('b')] }).id, 'b');
  assert.deepEqual(at(rounds, 100, { rows: [row('a', 'listen', { seen: false }), row('b', 'listen', { seen: false })] }), { id: null, mood: null, wake: null });
});

test('a row that finishes while she is there gets a short done, then she goes on', () => {
  const rounds = make();
  at(rounds, 0);
  const finished = [row('a', null, { done: true }), row('b', 'think')];
  assert.deepEqual(at(rounds, 1000, { rows: finished }), { id: 'a', mood: 'done', wake: 1000 + DONE_MS });
  assert.ok(DONE_MS < 1000, 'she leaves within a second');
  assert.equal(at(rounds, 1000 + DONE_MS, { rows: finished }).id, 'b');
});

test('a row that fails or waits is left at once', () => {
  const rounds = make();
  at(rounds, 0);
  assert.equal(at(rounds, 1000, { rows: [row('a', null), row('b')] }).id, 'b');
  assert.equal(at(rounds, 1100, { rows: [row('b', null)] }).id, null);
});

test('20 s without news she stops; with news she works on', () => {
  const rounds = make();
  at(rounds, 0);
  assert.equal(rounds.next({ rows: rows(), heardAt: 0 }, QUIET_MS - 1).wake, QUIET_MS);
  assert.equal(rounds.next({ rows: rows(), heardAt: 0 }, QUIET_MS).id, null);
  assert.ok(at(rounds, QUIET_MS + 1).id);
});

test('before the first answer of the server she does not work', () => {
  assert.equal(make().next({ rows: rows(), heardAt: null }, 0).id, null);
});

test('while Start wants her she makes a round of 5 s about each 25 s, to one row after the other', () => {
  const rounds = make();
  const start = (now) => at(rounds, now, { start: true }).id;
  assert.equal(start(0), null);
  assert.equal(start(VISIT_EVERY_MS - 1), null);
  assert.equal(start(VISIT_EVERY_MS), 'a');
  assert.equal(start(VISIT_EVERY_MS + VISIT_MS - 1), 'a');
  assert.equal(start(VISIT_EVERY_MS + VISIT_MS), null, 'back at Start');
  assert.equal(start(2 * VISIT_EVERY_MS), 'b');
});

test('a row that stops working during a round sends her back to Start', () => {
  const rounds = make();
  at(rounds, 0, { start: true });
  at(rounds, VISIT_EVERY_MS, { start: true });
  assert.equal(at(rounds, VISIT_EVERY_MS + 100, { start: true, rows: [row('a', null), row('b')] }).id, null);
});

test('when Start begins to want her at a working row, she goes to Start at once', () => {
  const rounds = make();
  assert.equal(at(rounds, 0).id, 'a');
  assert.deepEqual(at(rounds, 1000, { start: true }), { id: null, mood: null, wake: 1000 + Math.min(VISIT_EVERY_MS, QUIET_MS) });
  assert.equal(at(rounds, 2000, { start: true }).id, null);
});

test('while rows are selected she does not work', () => {
  const rounds = make();
  at(rounds, 0);
  assert.equal(at(rounds, 100, { selecting: true }).id, null);
});

test('reduced motion: she stands at the first working row in sight, or at Start', () => {
  const rounds = make();
  for (const now of [0, 6000, 60000]) assert.equal(at(rounds, now, { still: true }).id, 'a');
  assert.equal(at(rounds, 61000, { still: true, start: true }).id, null);
});

test('a stroke goes to and fro over 20 to 30 px and ends where it began; she hears only during a burst', () => {
  const times = Array.from({ length: BURST_MS + 1 }, (_, t) => t);
  const xs = times.map((t) => stroke(t).x);
  const width = Math.max(...xs) - Math.min(...xs);
  assert.ok(width >= 20 && width <= 30, String(width));
  assert.deepEqual([stroke(0).x, stroke(BURST_MS).x, voice(0), voice(BURST_MS)].map(Math.abs), [0, 0, 0, 0]);
  assert.ok(times.every((t) => voice(t) >= 0 && voice(t) <= 1));
});
