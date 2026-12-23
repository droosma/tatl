import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usersModel, clearQuestion } from './users-page.js';

const person = (id, name, role = 'User', status = 'active', extra = {}) => ({ provider: 'github', id, login: name?.toLowerCase() ?? null, name, role, status, isMe: false, ...extra });

test('people with access come by name, removed people below them', () => {
  const rows = usersModel([person('1', 'Zoe', 'Admin'), person('2', 'Abe', 'User', 'blocked'), person('3', 'mara'), person('4', 'Bram')]);
  assert.deepEqual(rows.map((r) => [r.name, r.removed]), [['Bram', false], ['mara', false], ['Zoe', false], ['Abe', true]]);
});

test('labels and actions follow role, status and the own account', () => {
  const rows = usersModel([person('1', 'Ada', 'Admin', 'active', { isMe: true }), person('2', 'Bo', 'Admin'), person('3', 'Cy'), person('4', 'Di', 'Admin', 'blocked')]);
  assert.deepEqual(rows.map((r) => [r.name, r.role, r.isMe, r.lastAdmin, r.actions]), [
    ['Ada', 'Admin', true, false, ['make-user', 'remove']],
    ['Bo', 'Admin', false, false, ['make-user', 'remove']],
    ['Cy', 'User', false, false, ['make-admin', 'remove']],
    ['Di', 'Admin', false, false, ['let-in', 'clear']],
  ]);
});

test('the last active admin has no actions; a removed admin does not count', () => {
  const rows = usersModel([person('1', 'Ada', 'Admin'), person('2', 'Bo', 'Admin', 'blocked'), person('3', 'Cy')]);
  assert.deepEqual([rows[0].lastAdmin, rows[0].actions], [true, []]);
  assert.equal(rows.filter((r) => r.lastAdmin).length, 1);
});

test('a person without a name shows the login, and without both the id', () => {
  const rows = usersModel([person('7', null), person('8', null, 'User', 'active', { login: 'octo' })]);
  assert.deepEqual(rows.map((r) => [r.name, r.login]), [['github:7', ''], ['octo', 'octo']]);
});

test('the question names the person', () => {
  assert.equal(clearQuestion('Mara'), 'This deletes all recordings, settings and saved keys of Mara. You cannot undo it.');
});
