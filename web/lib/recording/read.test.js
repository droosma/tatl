import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The modules import each other by the path of the web root.
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (s, c, next) => next(s.startsWith('/lib/') ? new URL('.' + s, '${new URL('../../', import.meta.url)}').href : s, c);`));
const { readNotices } = await import('./read.js');

const DONE = { state: 'Done', artifacts: { raw: true, corrected: true, output: true }, outputHtml: 'none' };
const said = (over) => readNotices({ ...DONE, ...over }).map((n) => [n.mood, n.text, n.action.name, n.action.label]);

test('a normal recording has no notice', () => {
  assert.deepEqual(said({}), []);
});

for (const [name, over, notice] of [
  ['an older text', { outputOutdated: true }, ['ask', 'The text is older than your last change.', 'write', 'Write it again']],
  ['a changed language, which covers the older text', { transcriptOutdated: true, outputOutdated: true }, ['ask', 'The language changed.', 'transcribe', 'Transcribe again']],
  ['no output', { artifacts: { raw: true, output: false } }, ['ask', 'This recording has no output.', 'write', 'Write output']],
  ['no output, which covers the older text', { outputOutdated: true, artifacts: { raw: true, output: false } }, ['ask', 'This recording has no output.', 'write', 'Write output']],
  ['a removed type', { typeDeleted: true }, ['rest', 'The type of this text is deleted. The text stays as it is.', 'details', 'Choose a type']],
  ['an own version', { outputEdited: true }, ['rest', 'Edited by you.', 'revert', 'Back to Tatl’s version']],
  ['a failed web page', { outputHtml: 'failed', outputHtmlReason: 'no-such-code' }, ['trouble', 'The job failed for an unknown reason. Try again.', 'web', 'Try again']],
]) {
  test(`${name} gives its notice`, () => {
    assert.deepEqual(said(over), [notice]);
  });
}

test('before Done there is no notice', () => {
  assert.deepEqual(said({ state: 'Writing', outputOutdated: true, outputEdited: true }), []);
});
