import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportCard, sizeText } from './settings-data.js';

// Just enough DOM for the card: properties, children and listeners.
class Element {
  constructor(tagName) { Object.assign(this, { tagName, children: [], listeners: {}, textContent: '' }); }
  append(...kids) { this.children.push(...kids); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
}
globalThis.document = { createElement: (tag) => new Element(tag) };

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const all = (e) => [e, ...e.children.filter((k) => k instanceof Element).flatMap(all)];
const text = (e) => e.textContent + e.children.map((k) => (k instanceof Element ? text(k) : k)).join(' ');

// `size` answers GET /api/export/size; `probe` answers the question after a frame loaded. null: no answer from the network.
async function setup(t, { size = { recordings: 0, bytes: 0 }, probe = null, never = false } = {}) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (path, init = {}) => {
    asked.push({ path, signal: init.signal });
    if (never) return new Promise(() => {});
    const answer = path.endsWith('/size') ? (size && { status: size.status ?? 200, body: size }) : probe;
    if (!answer) throw new TypeError('offline');
    return { status: answer.status, ok: answer.status < 300, json: async () => answer.body };
  });
  const root = exportCard();
  await flush();
  const find = (id) => all(root).find((e) => e.id === id);
  const button = all(root).find((e) => e.tagName === 'button');
  const frames = () => all(root).filter((e) => e.tagName === 'iframe');
  const load = async () => { frames().at(-1).listeners.load(); await flush(); };
  return { root, asked, button, frames, load, amount: find('export-amount'), status: find('export-status'), error: find('export-error') };
}

test('sizeText says GB, MB and KB', () => {
  assert.equal(sizeText(1.2 * 1024 ** 3), '1.2 GB');
  assert.equal(sizeText(1024 ** 3), '1.0 GB');
  assert.equal(sizeText(5 * 1024 ** 2), '5.0 MB');
  assert.equal(sizeText(2048), '2 KB');
});

for (const [name, size, line] of [
  ['no recordings', { recordings: 0, bytes: 0 }, 'You have no recordings yet. The file has your types and settings.'],
  ['one recording', { recordings: 1, bytes: 3 * 1024 ** 2 }, '1 recording, 3.0 MB'],
  ['many recordings', { recordings: 42, bytes: 1.5 * 1024 ** 3 }, '42 recordings, 1.5 GB'],
  ['a size that is refused', { status: 500 }, 'I could not count your recordings. You can still export.'],
  ['no answer about the size', null, 'I could not count your recordings. You can still export.'],
]) {
  test(`the card says the amount: ${name}`, async (t) => {
    const c = await setup(t, { size });
    assert.equal(c.amount.textContent, line);
    assert.match(text(c.root), /Your Speech key and Claude token are not in it\./);
    assert.equal(c.button.textContent, 'Export everything');
  });
}

test('a size that never comes leaves the button usable', async (t) => {
  const c = await setup(t, { never: true });
  assert.equal(c.amount.textContent, 'Counting your recordings…');
  c.button.onclick();
  assert.equal(c.frames().length, 1);
});

test('a press downloads in a new frame and says that the browser does it; a download that never answers stays so', async (t) => {
  const c = await setup(t);
  c.button.onclick();
  c.button.onclick();
  assert.deepEqual(c.frames().map((f) => [f.src, f.hidden]), [['/api/export', true], ['/api/export', true]]);
  assert.match(c.status.textContent, /^The download runs in your browser\./);
  assert.equal(c.error.textContent, '');
  assert.deepEqual(c.asked.map((a) => a.path), ['/api/export/size'], 'the page does not read the file');
});

for (const [name, probe, line] of [
  ['409 of a running export', { status: 409, body: { reason: 'export-running' } }, 'An export of yours is still running. Wait until that download ends, then press again.'],
  ['409 of another action', { status: 409, body: { reason: 'clearing' } }, 'Another change to your data is running. Try again in a moment.'],
  ['401', { status: 401 }, 'You are signed out. Sign in on the home page, then export again.'],
  ['403', { status: 403 }, 'This user is not allowed to export.'],
  ['500', { status: 500 }, 'The export did not start. Try again in a moment.'],
  ['an error that is gone at the question', { status: 200 }, 'The export did not start. Try again in a moment.'],
  ['no network', null, 'I could not reach Tatl. Check your connection, then press again.'],
]) {
  test(`the card says why the export did not start: ${name}`, async (t) => {
    const c = await setup(t, { probe });
    c.button.onclick();
    await c.load();
    assert.equal(c.error.textContent, line);
    assert.equal(c.status.textContent, '');
    assert.equal(c.asked.at(-1).signal.aborted, true, 'the question is cut, so no file comes into the page');
    c.button.onclick();
    assert.equal(c.error.textContent, '');
  });
}
