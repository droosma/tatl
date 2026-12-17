import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipPlayer } from './clip-player.js';

const clip = { recordingId: 'r1', purpose: 'speakers', line: 2 };
const setup = (statuses, timeoutMs) => {
  const calls = [];
  const queue = [...statuses];
  const fetch = async (url, init) => { calls.push([init?.method ?? 'GET', url, init?.body]); return { status: queue.shift() }; };
  const audio = { src: '', paused: 0, played: 0, pause() { this.paused++; }, async play() { this.played++; } };
  const sleeps = [];
  return { calls, audio, sleeps, p: clipPlayer({ fetch, audio, sleep: async (ms) => sleeps.push(ms), timeoutMs }) };
};

test('200 on POST is ready without polling', async () => {
  const { p, calls, sleeps } = setup([200]);
  assert.equal(await p.request(clip), 'ready');
  assert.deepEqual(calls, [['POST', '/api/recordings/r1/clips', '{"purpose":"speakers","line":2}']]);
  assert.deepEqual(sleeps, []);
});

test('202 then GET 202, 200 is ready after two polls', async () => {
  const { p, calls, sleeps } = setup([202, 202, 200]);
  assert.equal(await p.request(clip), 'ready');
  assert.equal(calls.length, 3);
  assert.deepEqual(sleeps, [500, 500]);
});

test('polling past the timeout fails', async () => {
  const { p, sleeps } = setup(Array(10).fill(202), 2000);
  assert.equal(await p.request(clip), 'failed');
  assert.equal(sleeps.length, 4);
});

test('409 is unavailable; other statuses fail', async () => {
  assert.equal(await setup([409]).p.request(clip), 'unavailable');
  assert.equal(await setup([500]).p.request(clip), 'failed');
  assert.equal(await setup([202, 422]).p.request(clip), 'failed');
});

test('play sets the clip url and plays; a newer press stops the older one', async () => {
  const { p, audio } = setup([200, 200, 200]);
  assert.equal(await p.play(clip), 'playing');
  assert.equal(audio.src, '/api/recordings/r1/clips/speakers/2');
  assert.equal(audio.played, 1);
  const first = p.play(clip);
  assert.equal(await p.play({ ...clip, line: 3 }), 'playing');
  assert.equal(await first, 'stopped');
  assert.equal(audio.src, '/api/recordings/r1/clips/speakers/3');
});
