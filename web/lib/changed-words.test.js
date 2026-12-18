import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedRange } from './changed-words.js';

const marked = (before, after) => { const r = changedRange(before, after); return r && { text: after.slice(r.start, r.end), heard: r.heard, whole: r.whole }; };

test('a replaced word', () => {
  assert.deepEqual(marked('The team uses Vertimarkt every day for the work', 'The team uses Vertimart every day for the work'), { text: 'Vertimart', heard: 'Vertimarkt', whole: false });
});
test('an added word is marked and heard is empty', () => {
  assert.deepEqual(marked('We ship on the Friday of the week', 'We ship on the second Friday of the week'), { text: 'second', heard: '', whole: false });
});
test('a removed word marks its neighbour and keeps what was heard', () => {
  assert.deepEqual(marked('We ship on the the Friday of the week', 'We ship on the Friday of the week'), { text: 'Friday', heard: 'the', whole: false });
  assert.deepEqual(marked('uh we ship on Friday of the week', 'we ship on Friday of the week'), { text: 'we', heard: 'uh', whole: false });
});
test('a completely different text marks the whole line', () => {
  assert.deepEqual(marked('one two three', 'four five six seven'), { text: 'four five six seven', heard: 'one two three', whole: true });
});
test('punctuation belongs to the word and accents are kept', () => {
  assert.deepEqual(marked('We spreken over de café en het budget', 'We spreken over de café, en het budget'), { text: 'café,', heard: 'café', whole: false });
  assert.deepEqual(marked('Ik vind dat financiele cijfers kloppen niet altijd', 'Ik vind dat financiële cijfers kloppen niet altijd'), { text: 'financiële', heard: 'financiele', whole: false });
});
test('no change gives null', () => {
  assert.equal(changedRange('same text', 'same text'), null);
});
