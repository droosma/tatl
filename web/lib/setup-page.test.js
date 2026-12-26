import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, call, doneSteps, keyOf, nginxExample, probe, problemOf, stepOf } from './setup-page.js';

const STATE = { next: 'signin', publicAddress: 'https://tatl.example.com', proxyAddress: '192.168.1.5', clientId: 'Iv1.abc' };

test('each step of the API is its own view, no state asks for the key, an unknown step is trouble', () => {
  for (const step of STEPS) assert.equal(stepOf({ next: step }), step);
  assert.equal(stepOf(null), 'key');
  assert.equal(stepOf({ next: 'new-step' }), 'trouble');
  assert.equal(stepOf({}), 'trouble');
});

test('the key is the part after #', () => {
  assert.equal(keyOf('#AB12-cd34'), 'AB12-cd34');
  assert.equal(keyOf('#a%20b%20'), 'a b');
  assert.equal(keyOf('#100%'), '100%');
  assert.equal(keyOf('#'), '');
  assert.equal(keyOf(''), '');
});

test('the probe calls the public name without asking to read the answer', async () => {
  const calls = [];
  assert.equal(await probe('tatl.example.com', 'c0de', async (url, init) => { calls.push([url, init.mode, init.credentials]); return { type: 'opaque' }; }), true);
  assert.deepEqual(calls, [['https://tatl.example.com/setup/probe/c0de', 'no-cors', 'omit']]);
});

test('a probe that is refused or too slow is false', async () => {
  assert.equal(await probe('a.example', 'x', async () => { throw new TypeError('Failed to fetch'); }), false);
  const never = (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const keep = setTimeout(() => {}, 1000); // AbortSignal.timeout does not keep node alive
  assert.equal(await probe('a.example', 'x', never, 10), false);
  clearTimeout(keep);
});

const answer = (status, body) => async () => ({ status, ok: status < 300, json: async () => { if (body === undefined) throw new Error('no json'); return body; } });

test('a call says in words what went wrong', async () => {
  assert.deepEqual(await call('/setup/state', {}, answer(200, { next: 'address' })), { status: 200, body: { next: 'address' } });
  assert.deepEqual(await call('/setup/unlock', {}, answer(204)), { status: 204, body: null });
  assert.deepEqual(await call('/x', {}, answer(400, { title: 'This setup key is wrong.' })), { status: 400, error: 'This setup key is wrong.' });
  assert.match((await call('/x', {}, answer(502))).error, /error \(502\)/);
  for (const status of [403, 404]) assert.match((await call('/x', {}, answer(status, { title: 'no' }))).error, /setup page is closed/);
  const down = await call('/x', {}, async () => { throw new TypeError('down'); });
  assert.equal(down.status, 0);
  assert.match(down.error, /does not answer/);
});

test('a call that is never answered ends', async () => {
  const keep = setTimeout(() => {}, 1000);
  const never = (url, { signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  assert.match((await call('/setup/state', {}, never, 10)).error, /does not answer/);
  clearTimeout(keep);
});

test('each reason of the API names its fix', () => {
  const where = { here: '192.168.1.20:8080', publicAddress: 'https://tatl.example.com' };
  const other = problemOf({ result: 'other-address', from: '192.168.1.9', reason: 'R1' }, where);
  assert.deepEqual([other.what, other.from], ['R1', '192.168.1.9']);
  assert.match(other.fix, /192\.168\.1\.9 is your proxy, save it/);
  assert.match(problemOf({ result: 'other-address', reason: 'R' }, where).fix, /step 1/);
  assert.match(problemOf({ result: 'no-https', reason: 'R2' }, where).fix, /X-Forwarded-Proto \$scheme/);
  assert.match(problemOf({ result: 'other-name', reason: 'R3' }, where).fix, /proxy_set_header Host \$host/);
  for (const probed of [{ result: 'no-answer' }, { result: 'waiting' }, null]) {
    const nothing = problemOf(probed, where);
    assert.equal(nothing.what, 'Nothing arrived.');
    assert.match(nothing.fix, /192\.168\.1\.20:8080.*certificate/s);
  }
});

test('the nginx example has the name and the address of this Tatl', () => {
  const example = nginxExample('https://tatl.example.com', '192.168.1.20:8080');
  assert.match(example, /server_name tatl\.example\.com;/);
  assert.match(example, /proxy_pass http:\/\/192\.168\.1\.20:8080;/);
  assert.match(example, /X-Forwarded-Proto \$scheme;/);
});

test('the done steps are the ones above the shown step, with their value', () => {
  assert.deepEqual(doneSteps(STATE, 'address'), []);
  assert.deepEqual(doneSteps(STATE, 'key'), []);
  assert.deepEqual(doneSteps(null, 'signin'), []);
  assert.deepEqual(doneSteps(STATE, 'signin').map((s) => s.value), ['https://tatl.example.com, proxy 192.168.1.5', 'Client ID Iv1.abc', 'Yes, it arrives']);
  assert.deepEqual(doneSteps({ ...STATE, next: 'github' }, 'probe').map((s) => s.step), ['address']);
});
