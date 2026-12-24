import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barModel } from './upload-bar.js';

const file = (size, sent, state = 'uploading') => ({ name: `f${size}`, size, sent, state });

test('no files: hidden', () => assert.equal(barModel(new Map()).hidden, true));

test('two files of 100 and 300 bytes with 100 sent each: 50% and two rows', () => {
  const m = barModel(new Map([['a', file(100, 100)], ['b', file(300, 100)]]));
  assert.equal(m.hidden, false);
  assert.equal(m.percent, 50); // 200 of 400 bytes
  assert.equal(m.text, '2 files, 50%');
  assert.equal(m.spoken, 'Uploading 2 files');
  assert.equal(m.rows.length, 2);
});

test('percent is weighted by bytes', () => {
  assert.equal(barModel(new Map([['a', file(100, 50)], ['b', file(100, 50)]])).percent, 50);
});

test('a file that lands does not lower the percentage', () => {
  const before = barModel(new Map([['a', file(100, 100)], ['b', file(100, 0, 'waiting')]]));
  const after = barModel(new Map([['a', file(100, 100, 'uploaded')], ['b', file(100, 0, 'waiting')]]));
  assert.equal(after.text, '1 file, 50%');
  assert.ok(after.percent >= before.percent);
  assert.deepEqual(after.rows.map((r) => r.text), ['Uploaded', 'Waiting']);
});

test('all uploaded: hidden', () => assert.equal(barModel(new Map([['a', file(10, 10, 'uploaded')]])).hidden, true));

test('offline, auth and stopped states', () => {
  const files = new Map([['a', file(10, 0, 'waiting')], ['b', file(10, 0, 'waiting')], ['c', file(10, 0, 'failed')]]);
  assert.deepEqual([barModel(files, { online: false }).text, barModel(files, { online: false }).action], ['3 files wait for a connection.', null]);
  assert.deepEqual([barModel(files, { auth: true }).text, barModel(files, { auth: true }).action], ['Sign in to continue the upload.', 'login']);
  assert.deepEqual([barModel(files, { running: false }).text, barModel(files, { running: false }).action], ['3 files are not uploaded yet.', 'retry']);
  assert.equal(barModel(files).rows[2].text, 'Upload failed');
});
