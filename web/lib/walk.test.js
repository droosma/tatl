import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstToOpen, startTarget, nextNeeding, nextFinished, thanks } from './walk.js';

const r = (id, state, extra = {}) => ({ id, state, title: id, uploadedAt: `2026-12-0${id.length}T10:00:00Z`, ...extra });

test('nextNeeding skips the saved recording even when its state is old', () => {
  const list = [r('a', 'AwaitingSpeakers'), r('bb', 'AwaitingAnswers'), r('ccc', 'Done')];
  assert.equal(nextNeeding(list, 'bb').id, 'a');
  assert.equal(nextNeeding([r('a', 'AwaitingType')], 'a'), null);
});
test('startTarget takes the newest recording that needs the owner and is not open', () => {
  const list = [r('a', 'AwaitingSpeakers'), r('bb', 'AwaitingDetails'), r('ccc', 'Done')];
  assert.equal(startTarget(list, null), 'bb', 'nothing open');
  assert.equal(startTarget(list, 'bb'), 'a', 'the first one open');
  assert.equal(startTarget(list, 'a'), 'bb', 'a later one open');
  assert.equal(startTarget(list, 'ccc'), 'bb', 'one that needs nothing open');
  assert.equal(startTarget([r('a', 'AwaitingType')], 'a'), 'a', 'only one and it is open');
  assert.equal(startTarget([r('a', 'Done')], 'a'), null, 'none');
});
test('firstToOpen takes the newest that needs the owner, else the newest finished one that is not processed', () => {
  const needs = [r('a', 'Done'), r('bb', 'AwaitingSpeakers'), r('ccc', 'AwaitingDetails'), r('dddd', 'Done')];
  assert.equal(firstToOpen(needs, {}), 'ccc', 'needs');
  const finished = [r('a', 'Done'), r('bb', 'Done'), r('ccc', 'Done', { processedAt: 'x' }), r('dddd', 'Writing')];
  assert.equal(firstToOpen(finished, {}), 'bb', 'finished only');
  assert.equal(firstToOpen([r('a', 'Writing'), r('bb', 'Failed'), r('ccc', 'Done', { processedAt: 'x' })], {}), null, 'nothing');
  assert.equal(firstToOpen([], {}), null, 'no recordings');
});
test('firstToOpen: the asked one wins while it exists; closed stays empty', () => {
  const list = [r('a', 'Done', { processedAt: 'x' }), r('bb', 'AwaitingSpeakers')];
  assert.equal(firstToOpen(list, { asked: 'a' }), 'a');
  assert.equal(firstToOpen(list, { asked: 'gone' }), 'bb', 'a recording that is gone');
  assert.equal(firstToOpen(list, { closed: true }), null);
});
test('nextFinished goes on, then wraps, and skips processed ones', () => {
  const list = [r('a', 'Done'), r('bb', 'Done', { processedAt: 'x' }), r('ccc', 'Done'), r('dddd', 'Writing')];
  assert.equal(nextFinished(list, 'a').id, 'ccc');
  assert.equal(nextFinished(list, 'ccc').id, 'a');
  assert.equal(nextFinished([r('a', 'Done')], 'a'), null);
});
test('thanks names the next recording', () => {
  assert.equal(thanks({ title: 'Weekly sync' }), 'Thank you. I write it up now. Next: Weekly sync.');
});
