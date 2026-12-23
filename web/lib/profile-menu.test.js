import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayName, isAdmin, badgeText, buttonName, pictureUrl, answerLine } from './profile-menu.js';

test('displayName uses the display name', () => assert.equal(displayName({ displayName: 'Duncan' }), 'Duncan'));
test('displayName falls back to github:<userId>', () => assert.equal(displayName({ userId: '218575' }), 'github:218575'));

test('only the role Admin is an admin', () => {
  assert.equal(isAdmin({ role: 'Admin' }), true);
  for (const me of [{ role: 'User' }, {}, null]) assert.equal(isAdmin(me), false);
});

test('the badge shows the number, 9+ above 9 and nothing for none', () => {
  assert.deepEqual([0, 1, 9, 10, 12].map(badgeText), ['', '1', '9', '9+', '9+']);
});

test('the name of the button tells the number', () => {
  assert.equal(buttonName(0), 'Profile');
  assert.equal(buttonName(1), 'Profile, 1 person asks for access');
  assert.equal(buttonName(12), 'Profile, 12 people ask for access');
});

test('a person without a GitHub id has no picture', () => {
  assert.equal(pictureUrl('github', '42'), '/api/avatars/github/42');
  assert.equal(pictureUrl('dev', '42'), null);
  assert.equal(pictureUrl('github', undefined), null);
});

test('the line after an answer', () => {
  assert.equal(answerLine('Nia', true), 'Nia can use Tatl now.');
  assert.equal(answerLine('Nia', false), 'Nia was not added.');
});
