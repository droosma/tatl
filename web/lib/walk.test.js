import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTarget, nextNeeding, nextFinished, thanks } from './walk.js';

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
test('nextFinished goes on, then wraps, and skips processed ones', () => {
  const list = [r('a', 'Done'), r('bb', 'Done', { processedAt: 'x' }), r('ccc', 'Done'), r('dddd', 'Writing')];
  assert.equal(nextFinished(list, 'a').id, 'ccc');
  assert.equal(nextFinished(list, 'ccc').id, 'a');
  assert.equal(nextFinished([r('a', 'Done')], 'a'), null);
});
test('thanks names the next recording', () => {
  assert.equal(thanks({ title: 'Weekly sync' }), 'Thank you. I write it up now. Next: Weekly sync.');
});
