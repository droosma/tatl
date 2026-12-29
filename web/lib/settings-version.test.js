import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateText } from './settings-version.js';

const NOTES = 'https://github.com/droosma/tatl/releases/tag/v0.6.0';
const view = (o = {}) => ({ current: '0.5.0', latest: '0.5.0', available: false, notesUrl: null, supported: true, state: 'idle', step: null, from: null, to: null, message: null, ...o });
const NEWER = { latest: '0.6.0', available: true, notesUrl: NOTES };
const text = (o) => ({ title: 'Tatl 0.5.0', line: '', detail: '', notes: null, canUpdate: false, busy: false, ...o });

test('no newer release, and no answer of GitHub', () => {
  assert.deepEqual(updateText(view()), text({ line: 'This is the newest release.' }));
  assert.deepEqual(updateText(view({ latest: null })), text({ line: 'I could not ask GitHub for a newer release. Try again later.' }));
});

test('a newer release has its notes and can be started', () => {
  assert.deepEqual(updateText(view(NEWER)), text({ line: 'Tatl 0.6.0 is ready.', notes: NOTES, canUpdate: true }));
});

test('a Tatl that cannot update itself has no button, with or without a version', () => {
  const line = 'This Tatl cannot update itself from here.';
  assert.deepEqual(updateText(view({ supported: false, latest: null })), text({ line }));
  assert.deepEqual(updateText(view({ supported: false, latest: null, current: null })), text({ title: '', line }));
});

test('a running update says its step and has no button', () => {
  const running = (step) => updateText(view({ ...NEWER, state: 'running', step, from: '0.5.0', to: '0.6.0' }));
  for (const [step, line] of [
    ['checking', 'I get Tatl 0.6.0 and check it.'],
    ['waiting', 'I finish the work that still runs. This can take 8 minutes.'],
    ['saving', 'I make a backup.'],
    ['installing', 'I install it. Tatl is away for a moment.'],
    [null, 'I start the update.'],
    ['a-new-step', 'I start the update.'],
  ]) assert.deepEqual(running(step), text({ line, busy: true }), String(step));
  assert.equal(updateText(view({ ...NEWER, state: 'running', step: 'checking' })).line, 'I get Tatl 0.6.0 and check it.');
  assert.equal(updateText(view({ latest: null, state: 'running', step: 'checking' })).line, 'I get the new release and check it.');
});

test('done says what runs now; a later release is offered again', () => {
  const done = { current: '0.6.0', latest: '0.6.0', state: 'done', from: '0.5.0', to: '0.6.0' };
  assert.deepEqual(updateText(view(done)), text({ title: '', line: 'Tatl 0.6.0 runs now.' }));
  assert.equal(updateText(view({ ...done, latest: '0.7.0', available: true })).line, 'Tatl 0.7.0 is ready.');
});

test('failed has the line of the server, and the button only when a newer release is known', () => {
  const failed = { state: 'failed', message: 'The checksum is wrong.' };
  const want = { title: '', line: 'The update did not work. Tatl 0.5.0 still runs.', detail: 'The checksum is wrong.' };
  assert.deepEqual(updateText(view({ ...NEWER, ...failed })), text({ ...want, canUpdate: true }));
  assert.deepEqual(updateText(view({ latest: null, ...failed })), text(want));
  assert.equal(updateText(view({ state: 'failed' })).detail, '');
});
