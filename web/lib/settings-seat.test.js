import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seatFor, seatKeeper } from './settings-seat.js';

const rows = (speech, claude) => [{ id: 'speech', state: speech }, { id: 'claude', state: claude }];
const at = (seat) => seat && `${seat.row.id} ${seat.mood}`;

test('she sits at the tested one, then at a missing one, then at a rejected one, else at home', () => {
  assert.equal(at(seatFor(rows('ok', 'untested'))), null);
  assert.equal(at(seatFor(rows('failed', 'ok'))), null);
  assert.equal(at(seatFor(rows('rejected', 'ok'))), 'speech trouble');
  assert.equal(at(seatFor(rows('rejected', 'missing'))), 'claude ask');
  assert.equal(at(seatFor(rows('testing', 'missing'))), 'speech listen');
  assert.equal(at(seatFor(rows('missing', 'testing'))), 'claude think');
  assert.equal(at(seatFor(rows('ok', 'missing'), 'speech')), 'speech done');
  assert.equal(at(seatFor(rows('rejected', 'ok'), 'speech')), 'speech trouble');
});

test('a test that passes gives done, and after a moment she goes on', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = rows('testing', 'missing');
  const seats = [];
  const update = seatKeeper(() => now, (row, mood) => seats.push(`${row?.id ?? 'home'} ${mood}`));
  update();
  now = rows('ok', 'missing');
  update();
  t.mock.timers.tick(4600);
  assert.deepEqual(seats, ['speech listen', 'speech done', 'claude ask']);
});
