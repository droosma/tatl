import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayName } from './profile-menu.js';

test('displayName uses the display name', () => assert.equal(displayName({ displayName: 'Duncan' }), 'Duncan'));
test('displayName falls back to github:<userId>', () => assert.equal(displayName({ userId: '218575' }), 'github:218575'));
