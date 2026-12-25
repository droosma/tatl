import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The module imports with the paths of the web server.
registerHooks({ resolve: (spec, context, next) => next(spec.startsWith('/lib/') ? new URL('..' + spec.slice(4), import.meta.url).href : spec, context) });
globalThis.PerformanceObserver = class { observe() {} };
const { outline } = await import('./writing.js');

test('outline: the headings of the type, from its output format when it has one', () => {
  const instructions = '## Instructions\n\n**1. Attendees**\n\n## Expected Output Format\n\n# Meeting Summary\n\n## Summary\n\n### [Topic]\n\n## **Decisions** ##\n## Action items\n';
  assert.deepEqual(outline({ name: 'Meeting', instructions }), ['Summary', 'Decisions', 'Action items']);
  assert.deepEqual(outline({ name: 'Notes', instructions: '## Instructions\nBe short.\n## Quotes' }), ['Quotes']);
});

test('outline: one heading when unknown', () => {
  assert.deepEqual(outline({ name: 'Interview', instructions: 'Write the questions and the answers.' }), ['Interview']);
  assert.deepEqual(outline(undefined), ['Your text']);
});
