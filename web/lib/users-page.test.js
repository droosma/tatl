import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usersModel, askModel, clearQuestion } from './users-page.js';

const person = (id, name, role = 'User', status = 'active', extra = {}) => ({ provider: 'github', id, login: name?.toLowerCase() ?? null, name, role, status, isMe: false, ...extra });

test('people with access come by name, removed people below them', () => {
  const rows = usersModel([person('1', 'Zoe', 'Admin'), person('2', 'Abe', 'User', 'blocked'), person('3', 'mara'), person('4', 'Bram')]);
  assert.deepEqual(rows.map((r) => [r.name, r.removed]), [['Bram', false], ['mara', false], ['Zoe', false], ['Abe', true]]);
});

test('lines and actions follow role, status and the own account', () => {
  const rows = usersModel([person('1', 'Ada', 'Admin', 'active', { isMe: true, login: 'ada-l' }), person('2', 'Bo', 'Admin'), person('3', 'Cy'), person('4', 'Di', 'Admin', 'blocked')]);
  assert.deepEqual(rows.map((r) => [r.name, r.meta, r.lastAdmin, r.actions]), [
    ['Ada', 'ada-l, Admin, you', false, ['make-user', 'remove']],
    ['Bo', 'Admin', false, ['make-user', 'remove']],
    ['Cy', 'User', false, ['make-admin', 'remove']],
    ['Di', 'Their recordings are kept', false, ['let-in', 'clear']],
  ]);
});

test('a request is keyed by provider and id and says when it came', () => {
  const [row, bare] = askModel([{ provider: 'github', id: '9', login: 'nia-new', name: 'Nia New', date: '2026-12-01T10:00:00Z' }, { provider: 'github', id: '8', login: null, name: null }]);
  assert.equal(row.key, 'github:9');
  assert.match(row.meta, /^nia-new, Asked /);
  assert.deepEqual([bare.name, bare.meta], ['github:8', '']);
});

test('the last active admin has no actions; a removed admin does not count', () => {
  const rows = usersModel([person('1', 'Ada', 'Admin'), person('2', 'Bo', 'Admin', 'blocked'), person('3', 'Cy')]);
  assert.deepEqual([rows[0].lastAdmin, rows[0].actions], [true, []]);
  assert.equal(rows.filter((r) => r.lastAdmin).length, 1);
});

test('a person without a name shows the login, and without both the id', () => {
  const rows = usersModel([person('7', null), person('8', null, 'User', 'active', { login: 'octo' })]);
  assert.deepEqual(rows.map((r) => [r.name, r.meta]), [['github:7', 'User'], ['octo', 'User']]);
});

test('the question names the person', () => {
  assert.equal(clearQuestion('Mara'), 'Delete all recordings, settings and keys of Mara? You cannot undo it.');
});
