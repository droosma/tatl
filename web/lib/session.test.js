import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSession } from './session.js';

const loc = { pathname: '/recording.html', search: '?id=a b' };
const reply = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('401 gives the login URL with the current path and query', async () => {
  const s = await checkSession(reply(401), loc);
  assert.deepEqual(s, { state: 'login', url: '/.auth/login/github?post_login_redirect_uri=%2Frecording.html%3Fid%3Da%20b' });
});
test('200 resolves the principal', async () => {
  assert.deepEqual(await checkSession(reply(200, { userId: 'github:1' }), loc), { state: 'ok', principal: { userId: 'github:1' } });
});
test('403 gives the no-access state', async () => {
  assert.deepEqual(await checkSession(reply(403), loc), { state: 'denied' });
});
test('a network error keeps the offline PWA working', async () => {
  assert.deepEqual(await checkSession(async () => { throw new TypeError('x'); }, loc), { state: 'offline' });
});
