import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportCard, importCard, sizeText } from './settings-data.js';

// Just enough DOM for the card: properties, children and listeners.
class Element {
  constructor(tagName) { Object.assign(this, { tagName, children: [], listeners: {}, textContent: '' }); }
  append(...kids) { this.children.push(...kids); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  replaceChildren(...kids) { this.children = kids; }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  dispatchEvent(event) { this.sent = event; }
  click() { this.clicked = true; }
  focus() { this.focused = true; }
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
  ['403', { status: 403 }, 'This user is not allowed to export. Ask an admin of this Tatl for access, or sign out and sign in as another user.'],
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

const job = (over = {}) => ({ phase: 'done', done: 0, total: 0, added: 0, alreadyThere: 0, problems: [], reason: null, speechEndpoint: null, speechKeyMissing: false, claudeTokenMissing: false, ...over });
const failure = (status, body = '') => ({ originalResponse: status ? { getStatus: () => status, getBody: () => body } : null });

// `server.answer` answers GET /api/import: a job, a status number, or null for no network. `server.remove` answers DELETE.
async function imports(t, answer = 404, { remove = 204, yes = true, previous = [] } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const server = { answer, remove, yes };
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (path, init = {}) => {
    asked.push(`${init.method ?? 'GET'} ${path}`);
    const got = init.method === 'DELETE' ? server.remove : server.answer;
    if (got === null) throw new TypeError('offline');
    const status = typeof got === 'number' ? got : 200;
    return { status, ok: status < 300, json: async () => (typeof got === 'number' ? null : got) };
  });
  const listeners = {};
  const on = (type, fn) => { listeners[type] = fn; };
  Object.assign(globalThis.document, { hidden: false, addEventListener: on });
  globalThis.addEventListener = on;
  globalThis.confirm = (question) => { asked.push(question); return server.yes; };
  const uploads = [];
  globalThis.tus = { Upload: class {
    constructor(file, options) { Object.assign(this, { file, options, starts: 0, aborts: 0, resumed: null }); uploads.push(this); }
    findPreviousUploads() { return Promise.resolve(previous); }
    resumeFromPreviousUpload(one) { this.resumed = one; }
    start() { this.starts++; }
    abort() { this.aborts++; return Promise.resolve(); }
  } };
  const root = importCard();
  await flush();
  const nodes = () => all(root);
  const find = (id) => nodes().find((e) => e.id === id);
  const button = (label) => nodes().find((e) => e.tagName === 'button' && e.textContent === label);
  const shown = (e) => !!e && !e.hidden;
  const input = nodes().find((e) => e.tagName === 'input');
  const readable = { slice: () => ({ arrayBuffer: async () => new ArrayBuffer(1) }) };
  const choose = async (file = { name: 'x.zip', size: 100, ...readable }) => { input.files = [file]; input.listeners.change(); await flush(); };
  const tick = async (ms) => { t.mock.timers.tick(ms); await flush(); };
  const seen = () => {
    const walk = (e) => (e.hidden || e.className === 'vh' ? '' : e.textContent + e.children.map((k) => (k instanceof Element ? walk(k) : k)).join(' '));
    return walk(root).replace(/\s+/g, ' ').trim();
  };
  return { root, server, asked, listeners, uploads, find, button, shown, choose, tick, seen, input, gets: () => asked.filter((a) => a === 'GET /api/import').length };
}

test('import: with no import the card has its sentence and one button, and does not ask again', async (t) => {
  const c = await imports(t);
  assert.equal(c.seen(), 'Import Adds what is in the file. Nothing that you have changes. Choose a file');
  c.button('Choose a file').onclick();
  assert.equal(c.input.clicked, true);
  await c.tick(10000);
  assert.equal(c.gets(), 1);
});

for (const [total, done, line] of [[0, 0, 'Reading the file…'], [1, 0, '0 of 1 recording'], [40, 12, '12 of 40 recordings']]) {
  test(`import: reading says ${line}, may close, and reads again each 2 s`, async (t) => {
    const c = await imports(t, job({ phase: 'reading', total, done }));
    assert.equal(c.find('import-line').textContent, line);
    assert.equal(c.find('import-progress').value, total ? Math.floor((done / total) * 100) : undefined);
    assert.equal(c.find('import-note').textContent, 'You can close this page. The import goes on.');
    assert.equal(c.shown(c.button('Choose a file')), false);
    assert.equal(c.shown(c.button('Stop')), true);
    assert.equal(c.find('import-heard').textContent, 'Import started.');
    await c.tick(1999);
    assert.equal(c.gets(), 1);
    await c.tick(1);
    assert.equal(c.gets(), 2);
  });
}

test('import: a hidden page does not read, and reads at once when it shows again', async (t) => {
  const c = await imports(t, job({ phase: 'reading', total: 3 }));
  document.hidden = true;
  c.listeners.visibilitychange();
  await c.tick(10000);
  assert.equal(c.gets(), 1);
  document.hidden = false;
  c.listeners.visibilitychange();
  await flush();
  assert.equal(c.gets(), 2);
});

test('import: the steps are not said, the end is said once', async (t) => {
  const c = await imports(t, job({ phase: 'reading', total: 3 }));
  c.server.answer = job({ phase: 'reading', total: 3, done: 2 });
  await c.tick(2000);
  assert.equal(c.find('import-heard').textContent, 'Import started.');
  c.server.answer = job({ total: 3, done: 3, added: 3 });
  await c.tick(2000);
  assert.equal(c.find('import-heard').textContent, 'Import finished. 3 recordings added.');
  await c.tick(10000);
  assert.equal(c.gets(), 3);
});

for (const [name, over, line] of [
  ['one added', { total: 1, added: 1 }, '1 recording added.'],
  ['many added, one there', { total: 3, added: 2, alreadyThere: 1 }, '2 recordings added. 1 was already there.'],
  ['all there', { total: 2, alreadyThere: 2 }, 'No recordings added. 2 were already there.'],
  ['an empty file', {}, 'The file has no recordings. Its types and settings are added.'],
]) {
  test(`import: the end says ${name} and leads to the recordings`, async (t) => {
    const c = await imports(t, job(over));
    assert.match(c.seen(), new RegExp(`${line.replaceAll('.', '\\.')} See your recordings Choose a file$`));
    const link = all(c.root).find((e) => e.tagName === 'a');
    assert.equal(link.href, '/');
    assert.equal(c.find('import-heard').textContent, '', 'an old end is not news');
  });
}

test('import: the end lists what could not be read, with the reason', async (t) => {
  const reasons = ['damaged', 'missing-file', 'hash-mismatch', 'bad-value', 'not-added', 'new-reason'];
  const c = await imports(t, job({ total: 6, problems: reasons.map((reason) => ({ folder: `<b>${reason}</b>`, reason })) }));
  assert.match(c.seen(), /6 recordings could not be read:/);
  assert.match(c.seen(), /To get what is missing, make a new export and import it again\. Recordings that are already there are skipped\./);
  assert.deepEqual(all(c.root).filter((e) => e.tagName === 'li').map((e) => e.textContent.split('</b>: ')[1]),
    ['its details are damaged', 'one of its files is missing', 'one of its files is damaged', 'it has a value that Tatl does not take', 'its parts or steps repeat, or its id is in use', 'it could not be read']);
});

for (const [reason, words] of [
  ...['not-a-zip', 'no-manifest', 'unknown-file', 'bad-path', 'duplicate-file', 'link'].map((r) => [r, /^This is not an export of Tatl\./]),
  ['newer-format', /^A newer Tatl made this file\. Update this Tatl first/],
  ['damaged', /^The file is damaged\./],
  ['content-mismatch', /^The file is damaged\./],
  ['json-too-large', /larger than Tatl takes\. Make a new export/],
  ['value-over-limit', /larger than Tatl takes\. Make a new export/],
  ['disk-full', /too large for the disk of the server\. Make room/],
  ['upload-expired', /waited too long.*Choose the file again/],
  ['failed', /^The import failed\. Choose the file again/],
  ['new-reason', /^The import failed\./],
]) {
  test(`import: a file refused as ${reason} says what to do`, async (t) => {
    const c = await imports(t, job({ phase: 'refused', reason }));
    assert.match(c.find('import-error').textContent, words);
    assert.equal(c.shown(c.find('import-result')), false);
    assert.equal(c.shown(c.button('Choose a file')), true);
  });
}

test('import: a refusal after some recordings says what was added', async (t) => {
  const c = await imports(t, job({ phase: 'refused', reason: 'disk-full', total: 5, done: 2, added: 2 }));
  assert.match(c.seen(), /2 recordings added\./);
});

for (const [name, over, words] of [
  ['the key', { speechKeyMissing: true }, 'Your Speech key is missing. Add it,'],
  ['the token', { claudeTokenMissing: true }, 'Your Claude token is missing. Add it,'],
  ['both', { speechKeyMissing: true, claudeTokenMissing: true }, 'Your Speech key and Claude token are missing. Add them,'],
]) {
  test(`import: a missing connection (${name}) has a way to Connections and the address to copy`, async (t) => {
    const c = await imports(t, job({ ...over, speechEndpoint: 'https://a.example/' }));
    assert.match(c.seen(), new RegExp(words));
    assert.match(c.seen(), /Speech address in the file: https:\/\/a\.example\//);
    let copied;
    t.mock.method(navigator.clipboard ??= { writeText: async () => {} }, 'writeText', async (text) => { copied = text; });
    await c.button('Copy the address').onclick();
    assert.equal(copied, 'https://a.example/');
    assert.match(c.seen(), /Copied\./);
    c.button('Go to Connections').onclick();
    assert.deepEqual(c.find('import-keys').sent.detail, { route: 'connections' });
  });
}

test('import: a copy that is refused says to select the address, and a file without an address has none', async (t) => {
  const c = await imports(t, job({ speechKeyMissing: true, speechEndpoint: 'https://a.example/' }));
  t.mock.method(navigator.clipboard ??= { writeText: async () => {} }, 'writeText', async () => { throw new Error('denied'); });
  await c.button('Copy the address').onclick();
  assert.match(c.seen(), /I could not copy\. Select the address and copy it\./);
  c.server.answer = job({ speechKeyMissing: true });
  c.listeners['tatl:settings']();
  await flush();
  assert.equal(c.button('Copy the address'), undefined);
  c.server.answer = job();
  c.listeners['tatl:settings']();
  await flush();
  assert.equal(c.shown(c.find('import-keys')), false, 'a saved key takes the block away');
});

for (const [name, answer, words, again] of [
  ['no network', null, 'I could not reach Tatl. I try again by itself.', true],
  ['500', 500, 'I could not reach Tatl. I try again by itself.', true],
  ['an unknown answer', { phase: 'sleeping' }, 'I could not reach Tatl. I try again by itself.', true],
  ['401', 401, 'You are signed out. Sign in on the home page, then come back.', false],
  ['403', 403, 'This user is not allowed to import. Ask an admin of this Tatl for access, or sign out and sign in as another user.', false],
]) {
  test(`import: a read with ${name} says so`, async (t) => {
    const c = await imports(t, answer);
    assert.equal(c.find('import-error').textContent, words);
    await c.tick(2000);
    assert.equal(c.gets(), again ? 2 : 1);
  });
}

test('import: a choice uploads with tus, shows the part that is done, then the reading', async (t) => {
  const c = await imports(t);
  await c.choose();
  const [upload] = c.uploads;
  assert.equal(upload.options.endpoint, '/api/import/upload');
  assert.equal(upload.options.removeFingerprintOnSuccess, true);
  assert.equal(upload.options.chunkSize, 5 * 1024 * 1024);
  assert.equal(upload.starts, 1);
  upload.options.onProgress(40, 100);
  assert.equal(c.find('import-line').textContent, 'Uploading 40%');
  assert.equal(c.find('import-progress').value, 40);
  assert.equal(c.find('import-note').textContent, 'Keep this page open until the upload is done.');
  assert.equal(c.find('import-heard').textContent, 'Import started.');
  assert.equal(c.shown(c.button('Choose a file')), false);
  c.server.answer = job({ phase: 'reading', total: 4, done: 1 });
  upload.options.onSuccess();
  await flush();
  assert.equal(c.find('import-line').textContent, '1 of 4 recordings');
});

test('import: an upload that waits on the server asks for the same file, and resumes it', async (t) => {
  const c = await imports(t, job({ phase: 'uploading' }), { previous: ['before'] });
  assert.match(c.find('import-note').textContent, /Choose the same file again to go on/);
  assert.equal(c.shown(c.button('Stop')), true);
  await c.tick(2000);
  assert.equal(c.gets(), 2);
  await c.choose();
  assert.equal(c.uploads[0].resumed, 'before');
});

for (const [name, status, words] of [
  ['no connection', 0, 'No connection. The upload goes on by itself.'],
  ['a server error', 500, 'Tatl could not take the file just now. The upload goes on by itself.'],
]) {
  test(`import: ${name} during the upload goes on by itself`, async (t) => {
    const c = await imports(t);
    await c.choose();
    const [upload] = c.uploads;
    upload.options.onError(failure(status));
    assert.equal(c.find('import-note').textContent, words);
    assert.equal(c.find('import-heard').textContent, words);
    await c.tick(5000);
    assert.equal(upload.starts, 2);
    upload.options.onError(failure(status));
    c.listeners.online();
    assert.equal(upload.starts, 3);
    await c.tick(5000);
    assert.equal(upload.starts, 3, 'one retry for one failure');
  });
}

for (const status of [423, 409]) {
  test(`import: a ${status} of a locked or moved upload goes on, and is not a refusal`, async (t) => {
    const c = await imports(t);
    await c.choose();
    assert.equal(c.uploads[0].options.retryDelays, null);
    c.uploads[0].options.onError(failure(status));
    assert.equal(c.find('import-error').textContent, '');
    await c.tick(5000);
    assert.equal(c.uploads[0].starts, 2);
  });
}

for (const [name, error, words] of [
  ['413', failure(413, 'disk-full'), /too large for the disk/],
  ['409 of another upload', failure(409, 'import-running'), /^Another upload is waiting\. Choose that same file/],
  ['401', failure(401), /signed out/],
  ['403', failure(403), /not allowed to import\. Ask an admin of this Tatl for access, or sign out and sign in as another user\./],
  ['404', failure(404), /stopped or is too old\. Choose the file again/],
  ['400', failure(400), /did not take the file/],
]) {
  test(`import: an upload refused with ${name} says what to do`, async (t) => {
    const c = await imports(t);
    await c.choose();
    if (name === '409 of another upload') c.server.answer = job({ phase: 'uploading' });
    c.uploads[0].options.onError(error);
    await flush();
    assert.match(c.find('import-error').textContent, words);
    assert.equal(c.shown(c.button('Choose a file')), true);
    await c.tick(60000);
    assert.equal(c.uploads[0].starts, 1);
  });
}

test('import: Stop asks first, and a no changes nothing', async (t) => {
  const c = await imports(t, job({ phase: 'reading', total: 3 }), { yes: false });
  await c.button('Stop').onclick();
  assert.equal(c.asked.at(-1), 'Stop the import? The recordings that are already added stay.');
});

test('import: Stop ends the upload and the import, and says that the added recordings stay', async (t) => {
  const c = await imports(t);
  await c.choose();
  await c.button('Stop').onclick();
  assert.equal(c.uploads[0].aborts, 1);
  assert.ok(c.asked.includes('DELETE /api/import'));
  assert.equal(c.find('import-note').textContent, 'Import stopped. The recordings that are already added stay.');
  assert.equal(c.find('import-heard').textContent, 'Import stopped. The recordings that are already added stay.');
  assert.equal(c.button('Choose a file').focused, true);
  c.uploads[0].options.onError(failure(404));
  assert.equal(c.find('import-error').textContent, '');
});

for (const [name, remove] of [['500', 500], ['no network', null]]) {
  test(`import: a Stop that fails (${name}) says so, and the upload goes on`, async (t) => {
    const c = await imports(t, 404, { remove });
    await c.choose();
    await c.button('Stop').onclick();
    assert.equal(c.find('import-error').textContent, 'I could not stop the import. It goes on. Press Stop again.');
    assert.equal(c.uploads[0].starts, 2);
    assert.equal(c.shown(c.button('Stop')), true);
  });
}

test('import: a Stop of the reading that fails keeps the reading on the screen', async (t) => {
  const c = await imports(t, job({ phase: 'reading', total: 3 }), { remove: 500 });
  await c.button('Stop').onclick();
  assert.match(c.find('import-error').textContent, /^I could not stop/);
  assert.equal(c.find('import-line').textContent, '0 of 3 recordings');
});

for (const [name, error] of [['413', failure(413)], ['400', failure(400)], ['403', failure(403)], ['409', failure(409, 'import-running')]]) {
  test(`import: an upload refused with ${name} after a finished import is not said as finished`, async (t) => {
    const c = await imports(t, job({ total: 3, added: 3 }));
    await c.choose();
    c.uploads[0].options.onError(error);
    await flush();
    assert.equal(c.find('import-heard').textContent, 'Import started.');
    if (name !== '409') assert.notEqual(c.find('import-error').textContent, '');
  });
}

for (const [name, next] of [
  ['reading', job({ phase: 'reading', total: 3 })],
  ['done', job({ total: 3, added: 3 })],
  ['gone', 404],
]) {
  test(`import: the wait for another upload is not said when that import is ${name}`, async (t) => {
    const c = await imports(t);
    await c.choose();
    c.server.answer = job({ phase: 'uploading' });
    c.uploads[0].options.onError(failure(409, 'import-running'));
    await flush();
    assert.match(c.find('import-error').textContent, /^Another upload is waiting/);
    c.server.answer = null;
    await c.tick(2000);
    assert.match(c.find('import-error').textContent, /^Another upload is waiting/);
    c.server.answer = next;
    await c.tick(2000);
    assert.equal(c.find('import-error').textContent, '');
  });
}

test('import: the reason of another import that is refused takes the place of the wait for it', async (t) => {
  const c = await imports(t);
  await c.choose();
  c.server.answer = job({ phase: 'uploading' });
  c.uploads[0].options.onError(failure(409, 'import-running'));
  await flush();
  c.server.answer = job({ phase: 'refused', reason: 'newer-format' });
  await c.tick(2000);
  assert.match(c.find('import-error').textContent, /^A newer Tatl made this file/);
});

const notStopped = /^I could not stop the import\. It goes on\. Press Stop again\.$/;

test('import: a failed Stop stays said while the upload goes on, until a Stop works', async (t) => {
  const c = await imports(t, 404, { remove: 500 });
  await c.choose();
  await c.button('Stop').onclick();
  c.uploads[0].options.onProgress(60, 100);
  assert.match(c.find('import-error').textContent, notStopped);
  c.uploads[0].options.onError(failure(0));
  await c.tick(5000);
  assert.match(c.find('import-error').textContent, notStopped);
  c.server.remove = 204;
  await c.button('Stop').onclick();
  assert.equal(c.find('import-error').textContent, '');
});

test('import: a failed Stop of the upload is not said after the upload is refused', async (t) => {
  const c = await imports(t, 404, { remove: 500 });
  await c.choose();
  await c.button('Stop').onclick();
  c.uploads[0].options.onError(failure(413));
  await flush();
  assert.match(c.find('import-error').textContent, /too large for the disk/);
});

for (const [name, next] of [['done', job({ total: 3, added: 3 })], ['gone', 404]]) {
  test(`import: a failed Stop of the reading stays said over each read, until the import is ${name}`, async (t) => {
    const c = await imports(t, job({ phase: 'reading', total: 3 }), { remove: null });
    await c.button('Stop').onclick();
    await c.tick(2000);
    assert.match(c.find('import-error').textContent, notStopped);
    c.server.answer = null;
    await c.tick(2000);
    assert.match(c.find('import-error').textContent, notStopped);
    c.server.answer = next;
    await c.tick(2000);
    assert.equal(c.find('import-error').textContent, '');
  });
}

test('import: a new choice takes the failed Stop away', async (t) => {
  const c = await imports(t, job({ phase: 'uploading' }), { remove: 500 });
  await c.button('Stop').onclick();
  assert.match(c.find('import-error').textContent, notStopped);
  await c.choose();
  assert.equal(c.find('import-error').textContent, '');
});

for (const [status, words] of [[401, /^You are signed out\. Sign in on the home page/], [403, /^This user is not allowed to import\. Ask an admin/]]) {
  for (const [name, before] of [['a good read', job({ phase: 'reading', total: 3 })], ['a refused read', status]]) {
    test(`import: a Stop of the reading that is refused with ${status} after ${name} says what to do`, async (t) => {
      const c = await imports(t, job({ phase: 'reading', total: 3 }), { remove: status });
      c.server.answer = before;
      await c.tick(2000);
      c.server.answer = status;
      await c.button('Stop').onclick();
      assert.match(c.find('import-error').textContent, words);
      c.server.answer = job({ phase: 'reading', total: 3 });
      c.listeners.visibilitychange();
      await flush();
      assert.equal(c.find('import-error').textContent, '', 'back and signed in');
    });
  }

  test(`import: a Stop of the upload that is refused with ${status} says what to do`, async (t) => {
    const c = await imports(t, 404, { remove: status });
    await c.choose();
    await c.button('Stop').onclick();
    assert.match(c.find('import-error').textContent, words);
  });

  test(`import: an upload refused with ${status} is not said after the person is back with access`, async (t) => {
    const c = await imports(t);
    await c.choose();
    c.server.answer = status;
    c.uploads[0].options.onError(failure(status));
    await flush();
    c.listeners.visibilitychange();
    await flush();
    assert.match(c.find('import-error').textContent, words);
    c.server.answer = 404;
    c.listeners.visibilitychange();
    await flush();
    assert.equal(c.find('import-error').textContent, '');
  });
}

test('import: a Stop that works takes away that the last read gave no answer', async (t) => {
  const c = await imports(t, job({ phase: 'reading', total: 3 }));
  c.server.answer = null;
  await c.tick(2000);
  assert.match(c.find('import-error').textContent, /^I could not reach Tatl/);
  await c.button('Stop').onclick();
  assert.equal(c.find('import-error').textContent, '');
});

test('import: a refusal after a read during the upload does not say an earlier import as finished', async (t) => {
  const c = await imports(t, job({ total: 3, added: 3 }));
  await c.choose();
  c.listeners.visibilitychange();
  await flush();
  c.uploads[0].options.onError(failure(413));
  await flush();
  assert.equal(c.find('import-heard').textContent, 'Import started.');
});

test('import: a file that can no longer be read asks to choose it again, and is not sent again', async (t) => {
  const c = await imports(t);
  await c.choose({ name: 'x.zip', size: 100, slice: () => ({ arrayBuffer: async () => { throw new Error('NotReadableError'); } }) });
  c.uploads[0].options.onError(failure(0));
  await flush();
  assert.equal(c.find('import-error').textContent, 'I can no longer read the file. Choose it again.');
  assert.equal(c.shown(c.button('Choose a file')), true);
  c.listeners.online();
  await c.tick(60000);
  assert.equal(c.uploads[0].starts, 1);
});
