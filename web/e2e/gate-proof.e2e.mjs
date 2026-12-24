// On purpose: proves that one failing part makes the job build red. The next commit removes this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('fails on purpose', () => assert.fail('gate proof for #675'));
