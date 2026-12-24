import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changes } from './text-changes.js';

const TEXT = '# Sync\n\nThe team is on track.\n\n- one\n- two';

test('changes: the lines that went and that came', () => {
  const cases = [
    ['no change', TEXT, TEXT, { out: [], in: [], more: 0 }],
    ['only blank lines and spaces', TEXT, TEXT.replace('\n\n- one', '\n- one  '), { out: [], in: [], more: 0 }],
    ['one line', TEXT, TEXT.replace('- two', '- three'), { out: ['- two'], in: ['- three'], more: 0 }],
    ['many lines', 'a\nb\nc\nd\ne', 'f\ng\nh\ni', { out: ['a', 'b', 'c'], in: ['f', 'g', 'h'], more: 3 }],
    ['an added block', TEXT, TEXT + '\n\n## Next\n\n- call', { out: [], in: ['## Next', '- call'], more: 0 }],
    ['a removed block', TEXT, '# Sync\n\nThe team is on track.', { out: ['- one', '- two'], in: [], more: 0 }],
    ['one of two equal lines', 'x\nx', 'x', { out: ['x'], in: [], more: 0 }],
  ];
  for (const [name, before, after, expected] of cases) assert.deepEqual(changes(before, after), expected, name);
});

test('changes: the limit', () => assert.deepEqual(changes('a\nb', 'c\nd', 1), { out: ['a'], in: ['c'], more: 2 }));
