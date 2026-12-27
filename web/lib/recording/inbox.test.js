import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The modules import each other by the path of the web root.
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (s, c, next) => next(s.startsWith('/lib/') ? new URL('.' + s, '${new URL('../../', import.meta.url)}').href : s, c);`));
const { inboxView, saveNote } = await import('./inbox.js');

const { formatWhen } = await import('../status.js');

const NOW = new Date(2026, 11, 26, 12, 0);
const AT = new Date(2026, 11, 26, 10, 42).toISOString();
const SAID = `Saved to your inbox, ${formatWhen(AT, { now: NOW }).replace('Today, ', '')}`; // the clock of the test machine
const DONE = { state: 'Done', artifacts: { output: true }, inbox: null };
const ON = { available: true, connected: true, trouble: null };
const view = (record, status, extra) => inboxView({ ...DONE, ...record }, status === undefined ? ON : status, { now: NOW, ...extra });

for (const [name, record, status, extra, expected] of [
  ['never saved', {}, ON, {}, { kind: 'ready', label: 'Save to OneDrive', text: '' }],
  ['while it saves', {}, ON, { saving: true }, { kind: 'saving', label: 'Saving…', text: '' }],
  ['saved', { inbox: { date: AT, changed: false } }, ON, {}, { kind: 'saved', label: SAID, text: '' }],
  ['changed after the save', { inbox: { date: AT, changed: true } }, ON, {}, { kind: 'changed', label: 'Save again', text: SAID }],
  ['the earlier note was changed', { inbox: { date: AT, changed: false } }, ON, { earlier: 'changed' }, { kind: 'saved', label: SAID, text: 'You changed the earlier note, so I made a new one.' }],
  ['the earlier note was gone', { inbox: { date: AT, changed: false } }, ON, { earlier: 'gone' }, { kind: 'saved', label: SAID, text: 'The earlier note was gone, so I made a new one.' }],
  ['not connected and never saved', {}, { available: true, connected: false }, {}, { kind: 'hidden' }],
  ['a broken connection', {}, { ...ON, trouble: 'signed-out' }, {}, { kind: 'lost', text: 'Microsoft wants you to sign in to OneDrive again.' }],
  ['a connection that is gone', {}, { ...ON, trouble: 'not-connected' }, {}, { kind: 'lost', text: 'OneDrive is not connected any more.' }],
  ['saved, then not connected', { inbox: { date: AT, changed: false } }, { available: true, connected: false }, {}, { kind: 'unconnected', text: SAID }],
  ['saved, then a broken connection', { inbox: { date: AT, changed: false } }, { ...ON, trouble: 'signed-out' }, {}, { kind: 'lost', text: `Microsoft wants you to sign in to OneDrive again. ${SAID}` }],
  ['Save again that loses the sign-in', { inbox: { date: AT, changed: true } }, ON, { reason: 'signed-out' }, { kind: 'lost', text: `Microsoft wants you to sign in to OneDrive again. ${SAID}` }],
  ['Save again that fails', { inbox: { date: AT, changed: true } }, ON, { reason: 'full' }, { kind: 'failed', label: 'Try again', text: `Your OneDrive is full. ${SAID}` }],
]) {
  test(`${name}`, () => assert.deepEqual(view(record, status, extra), expected));
}

test('a save of an earlier day names the day', () => {
  const { label } = view({ inbox: { date: new Date(2026, 11, 25, 9, 5).toISOString(), changed: false } });
  assert.match(label, /^Saved to your inbox, yesterday, /);
});

for (const [name, record, status] of [
  ['before Done', { state: 'Writing' }, ON],
  ['without a text', { artifacts: { output: false } }, ON],
  ['without a client id', {}, { available: false }],
  ['without an answer about the connection', {}, null],
]) {
  test(`${name} nothing shows`, () => assert.equal(view(record, status).kind, 'hidden'));
}

test('a record without the inbox key shows nothing', () => {
  assert.equal(inboxView({ state: 'Done', artifacts: { output: true } }, ON).kind, 'hidden');
});

const answer = (status, body) => async () => new Response(body === undefined ? '' : JSON.stringify(body), { status });
const failing = (name) => async () => { throw new DOMException('x', name); };

test('a save posts to the recording and gives the date', async () => {
  const sent = [];
  const result = await saveNote('a b', async (url, init) => { sent.push([url, init.method]); return answer(200, { name: 'n.md', date: AT, earlier: 'gone' })(); });
  assert.deepEqual(sent, [['/api/recordings/a%20b/inbox', 'POST']]);
  assert.deepEqual(result, { saved: { date: AT, earlier: 'gone' } });
});

for (const [name, send, kind, text] of [
  ['not done', answer(409, { reason: 'not-done' }), 'failed', 'This recording is not finished yet.'],
  ['no text', answer(409, { reason: 'no-text' }), 'failed', 'This recording has no text to save.'],
  ['no public address', answer(409, { reason: 'no-address' }), 'failed', 'This Tatl has no public address for the note. The admin must set AllowedHosts.'],
  ['not connected', answer(409, { reason: 'not-connected' }), 'lost', 'OneDrive is not connected any more.'],
  ['signed out', answer(409, { reason: 'signed-out' }), 'lost', 'Microsoft wants you to sign in to OneDrive again.'],
  ['refused', answer(502, { reason: 'refused' }), 'failed', 'OneDrive refused the note.'],
  ['full', answer(507, { reason: 'full' }), 'failed', 'Your OneDrive is full.'],
  ['busy', answer(503, { reason: 'busy' }), 'failed', 'OneDrive is busy. Wait a moment.'],
  ['out of reach', answer(502, { reason: 'out-of-reach' }), 'failed', 'I could not reach OneDrive.'],
  ['no network', failing('TypeError'), 'failed', 'I could not reach Tatl. Check your connection.'],
  ['a time-out', failing('TimeoutError'), 'failed', 'No answer came. Try again. You will not get two notes.'],
  ['a lost session', answer(401), 'failed', 'You are signed out. Reload the page and sign in.'],
  ['not found', answer(404), 'failed', 'This recording or OneDrive is not there any more. Reload the page.'],
  ['an unknown reason', answer(409, { reason: 'toString' }), 'failed', 'The save failed.'],
  ['an empty error', answer(500), 'failed', 'The save failed.'],
  ['an empty good answer', answer(200), 'failed', 'I do not know if the note was saved. Try again.'],
]) {
  test(`${name} says why`, async () => {
    const { reason } = await saveNote('r1', send);
    const shown = view({}, ON, { reason });
    assert.deepEqual([shown.kind, shown.text], [kind, text]);
    if (kind === 'failed') assert.equal(shown.label, 'Try again');
  });
}
