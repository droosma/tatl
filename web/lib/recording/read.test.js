import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The modules import each other by the path of the web root.
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (s, c, next) => next(s.startsWith('/lib/') ? new URL('.' + s, '${new URL('../../', import.meta.url)}').href : s, c);`));
const { readNotices, stackable } = await import('./read.js');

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
  ['a failed web page', { outputHtml: 'failed', outputHtmlReason: 'no-such-code' }, ['trouble', 'The work stopped. Try again.', 'web', 'Try again']],
]) {
  test(`${name} gives its notice`, () => {
    assert.deepEqual(said(over), [notice]);
  });
}

test('before Done there is no notice', () => {
  assert.deepEqual(said({ state: 'Writing', outputOutdated: true, outputEdited: true }), []);
});

// A table as stackable reads it. A cell is its text, or { th, text, span }.
const table = (head, ...body) => {
  const cell = (tagName) => (c) => {
    const { th, text = '', span } = typeof c === 'string' ? { text: c } : c;
    return { tagName: th ? 'TH' : tagName, textContent: text, hasAttribute: (name) => name === span };
  };
  const row = (parent, tagName) => (cells) => ({ parentElement: { tagName: parent }, cells: cells.map(cell(tagName)) });
  return { rows: [...(head ? [row('THEAD', 'TH')(head)] : []), ...body.map(row('TBODY', 'TD'))] };
};
/** The plan as text: kind, text and label of each cell. */
const plan = (t) => stackable(t)?.rows.map((r) => r.cells.map((c) => [c.kind, c.cell.textContent, c.label].filter(Boolean).join(' '))) ?? null;
const HEAD = ['#', 'Action', 'Owner', 'Deadline'];

test('an action list reads as blocks: the number goes, the longest cell leads, the others say their column', () => {
  assert.deepEqual(plan(table(HEAD, ['1', 'Send the notes to the team', 'Bram', 'Today'], ['2', 'Ask for the test data', 'Noor', 'Friday'])), [
    ['number 1', 'lead Send the notes to the team', 'key Bram Owner', 'rest Today Deadline'],
    ['number 2', 'lead Ask for the test data', 'key Noor Owner', 'rest Friday Deadline'],
  ]);
});

test('weeks 1, 2, 3 are not a counter: the column stays and is shown', () => {
  const rows = ['1', '2', '3'].map((week) => [week, 'Write the migration plan', 'Noor']);
  assert.deepEqual(plan(table(['Week', 'What', 'Who'], ...rows)).map((r) => r[0]), ['key 1 Week', 'key 2 Week', 'key 3 Week']);
});

test('one row and an empty cell', () => {
  assert.deepEqual(plan(table(HEAD, ['1.', 'Send the notes', 'Bram', ''])), [['number 1.', 'lead Send the notes', 'key Bram Owner', 'empty']]);
});

test('a counter head with a value that is not a number stays a column', () => {
  assert.deepEqual(plan(table(['Nr.', 'Action', 'Owner'], ['A', 'Send the notes', 'Bram'])), [['key A Nr.', 'lead Send the notes', 'rest Bram Owner']]);
});

test('a first row of TH only is the head, and a figure that leads says its column', () => {
  const th = (text) => ({ th: true, text });
  assert.deepEqual(plan(table(null, [th('Metric'), th('Q3'), th('Q4')], ['Tax', '1200000', '5'])), [['key Tax Metric', 'lead 1200000 Q3', 'rest 5 Q4']]);
});

for (const [name, t] of [
  ['a group title with colspan', table(HEAD, [{ th: true, text: 'Team A', span: 'colspan' }], ['1', 'Send the notes', 'Bram', 'Today'])],
  ['a merged cell', table(HEAD, ['1', { text: 'Send the notes', span: 'rowspan' }, 'Bram', 'Today'])],
  ['a row with another number of cells', table(HEAD, ['1', 'Send the notes', 'Bram'])],
  ['a row with a TH', table(['Metric', 'Q3', 'Q4'], [{ th: true, text: 'Tax' }, '12', '15'])],
  ['two columns besides the counter', table(['#', 'Action', 'Owner'], ['1', 'Send the notes', 'Bram'])],
  ['no head', table(null, ['Budget', 'Friday', 'Bram'], ['Export', 'Monday', 'Noor'])],
  ['two head rows', { rows: [...table(HEAD).rows, ...table(HEAD, ['1', 'Send the notes', 'Bram', 'Today']).rows] }],
  ['a head row only', table(HEAD)],
]) {
  test(`${name} stays a table`, () => {
    assert.equal(stackable(t), null);
  });
}
