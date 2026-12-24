import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// The page imports with root paths ("/lib/..."); map them to the web folder for the test.
register('data:text/javascript,' + encodeURIComponent(`export const resolve = (spec, context, next) => next(spec.startsWith('/lib/') ? new URL('.' + spec, ${JSON.stringify(new URL('../../', import.meta.url).href)}).href : spec, context);`));
const { textView, postRun, sourceOffsets, REPLACE, CHANGED } = await import('./edit-output.js');

const at = (phase, edited = false) => textView({ done: true, output: true, edited, phase });

test('the states of the text: reading, editing, saving, refused and edited', () => {
  assert.deepEqual(at('closed'), { editButton: true, field: false, mark: false, busy: false, message: '' });
  assert.deepEqual(at('editing'), { editButton: false, field: true, mark: false, busy: false, message: '' });
  assert.deepEqual(at('saving'), { editButton: false, field: true, mark: false, busy: true, message: '' });
  assert.deepEqual(at('refused'), { editButton: false, field: true, mark: false, busy: false, message: CHANGED });
  assert.deepEqual(at('closed', true), { editButton: true, field: false, mark: true, busy: false, message: '' });
});

test('no Edit button without a finished output, and an open field stays when the recording leaves Done', () => {
  assert.equal(textView({ done: false, output: true, edited: true, phase: 'closed' }).editButton, false);
  assert.equal(textView({ done: false, output: true, edited: true, phase: 'closed' }).mark, false);
  assert.equal(textView({ done: true, output: false, edited: false, phase: 'closed' }).editButton, false);
  assert.equal(textView({ done: false, output: true, edited: false, phase: 'editing' }).field, true);
});

const server = (...replies) => {
  const sent = [];
  return { sent, post: async (query) => { sent.push(query); return replies[sent.length - 1]; } };
};
const ok = new Response(null, { status: 202 });
const refused = (reason) => new Response(JSON.stringify({ reason }), { status: 409 });
const answer = (yes) => {
  const asked = [];
  return { asked, ask: (q) => { asked.push(q); return yes; } };
};

test('a run with an own version asks first and sends nothing after a no', async () => {
  const s = server(ok), no = answer(false);
  assert.equal(await postRun(s.post, true, no.ask), null);
  assert.deepEqual([s.sent, no.asked], [[], [REPLACE]]);
  const yes = answer(true);
  assert.equal(await postRun(s.post, true, yes.ask), ok);
  assert.deepEqual(s.sent, ['?replaceEdits=true']);
});

test('a run without an own version does not ask', async () => {
  const s = server(ok), q = answer(false);
  assert.equal(await postRun(s.post, false, q.ask), ok);
  assert.deepEqual([s.sent, q.asked], [[''], []]);
});

test('a refusal for a version the page did not know asks, then sends again', async () => {
  const s = server(refused('output-edited'), ok);
  assert.equal(await postRun(s.post, false, answer(true).ask), ok);
  assert.deepEqual(s.sent, ['', '?replaceEdits=true']);
  const t = server(refused('output-edited'));
  assert.equal(await postRun(t.post, false, answer(false).ask), null);
  assert.deepEqual(t.sent, ['']);
});

test('another refusal comes back as it is', async () => {
  const other = refused('busy'), q = answer(true);
  assert.equal(await postRun(server(other).post, false, q.ask), other);
  assert.deepEqual(q.asked, []);
});

test('each drawn block is found at its line of the Markdown, also after marks, links and repeats', () => {
  const md = '## Plan\n\n- **Bram** owns [the export](https://example.org/a).\n1. Same line\n\nSame line';
  const at = (line) => md.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0);
  assert.deepEqual(sourceOffsets(md, ['Plan', 'Bram owns the export.', 'Same line', 'Same line']), [at(0), at(2), at(3), at(5)]);
  assert.deepEqual(sourceOffsets(md, ['Plan', 'not in the text', '']), [0, null, null]);
});

test('a heading that stands twice and words that come back later keep their own places', () => {
  const md = '## Notes\n\n- Bram\n\n- Anna\n\n## Notes\n\nBram';
  const at = (line) => md.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0);
  assert.deepEqual(sourceOffsets(md, ['Notes', 'Bram', 'Anna', 'Notes', 'Bram']), [at(0), at(2), at(4), at(6), at(8)]);
});
