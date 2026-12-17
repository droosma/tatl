import test from 'node:test';
import assert from 'node:assert/strict';
import { peaks } from './wave.js';

const wav = (samples) => {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const tag = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  tag(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, s, true));
  return buf;
};

test('peaks: the loudest sample of each slice, from 0 to 1', () => {
  assert.deepEqual(peaks(wav([0, 16384, -32768, 100]), 2), [0.5, 1]);
});
test('peaks: an empty or header-only file gives a flat row', () => {
  assert.deepEqual(peaks(wav([]), 3), [0, 0, 0]);
});
test('peaks: skips extra chunks before data', () => {
  const plain = new Uint8Array(wav([32767]));
  const out = new Uint8Array(plain.length + 12);
  out.set(plain.subarray(0, 36)); out.set([76, 73, 83, 84, 4, 0, 0, 0, 1, 2, 3, 4], 36); out.set(plain.subarray(36), 48);
  assert.deepEqual(peaks(out.buffer, 1), [32767 / 32768]);
});
