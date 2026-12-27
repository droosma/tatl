import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneDriveCard } from './settings-onedrive.js';
import { recentWhen } from './status.js';

// Just enough DOM for the card: properties, children, focus and lookup by id.
class Element {
  constructor(tagName) { Object.assign(this, { tagName, children: [], attributes: {}, hidden: false, textContent: '', isConnected: true }); }
  append(...kids) { this.children.push(...kids); }
  replaceChildren(...kids) { this.children = kids; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  focus() { document.activeElement = this; }
  contains(el) { return all(this).includes(el); }
}
const all = (e) => [e, ...e.children.filter((k) => k instanceof Element).flatMap(all)];
const listeners = {};
globalThis.document = { createElement: (tag) => new Element(tag), addEventListener: (type, fn) => { listeners[type] = fn; }, hidden: false, activeElement: null };

const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const CONNECTED = { available: true, connected: true, account: 'Mara Lind', date: '2026-12-02T10:00:00Z', trouble: null, folder: '', place: 'Apps/Tatl' };
const NONE = { available: true, connected: false, account: null, date: null, trouble: null };
const view = (more = {}) => ({ state: 'waiting', code: 'ABCD1234', address: 'https://www.microsoft.com/link', expiresAt: new Date(900_000).toISOString(), pause: 5, trouble: null, ...more });

// A card with a fake server. `server.status`, `.start` and `.poll` are answers [status, body]; null is no network, 'never' no answer.
async function setup(t, server = {}) {
  const s = { status: [200, NONE], start: [200, view()], poll: [200, { state: 'too-late' }], cancel: [204], remove: [204], folder: [200, { folder: 'Meetings', place: 'Apps/Tatl/Meetings' }], ...server, asked: [], sent: [] };
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  document.hidden = false;
  document.activeElement = null;
  t.mock.method(globalThis, 'fetch', (path, { method, signal, body: sent }) => {
    s.asked.push(`${method} ${path.replace('/api/settings/onedrive', '') || '/'}`);
    const signIn = path.endsWith('/connect');
    if (sent) s.sent.push(JSON.parse(sent));
    const answer = method === 'PUT' ? s.folder : method === 'GET' ? (signIn ? s.poll : s.status) : method === 'POST' ? s.start : signIn ? s.cancel : s.remove;
    if (answer === 'never') return new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))));
    if (!answer) return Promise.reject(new TypeError('offline'));
    const [status, body] = answer;
    return Promise.resolve({ status, ok: status < 300, json: async () => (body === undefined ? Promise.reject(new SyntaxError()) : body) });
  });
  const root = oneDriveCard();
  await flush();
  const loaded = s.asked.splice(0); // what the load asked
  const find = (id) => all(root).find((e) => e.id === id);
  // Two buttons can have one name (Cancel): the one that the person sees wins.
  const seen = (e) => (e.hidden ? [] : [e, ...e.children.filter((k) => k instanceof Element).flatMap(seen)]);
  const named = (name) => (e) => e.tagName === 'button' && e.textContent === name;
  const button = (name) => seen(root).find(named(name)) ?? all(root).find(named(name));
  return {
    s, root, find, button, loaded,
    say: () => find('onedrive-state').textContent,
    press: async (name) => { button(name).onclick(); await flush(); },
    tick: async (ms) => { for (let left = ms; left > 0; left -= 1000) { t.mock.timers.tick(Math.min(left, 1000)); await flush(); } },
    polls: () => s.asked.filter((a) => a === 'GET /connect').length,
    shown: () => ['Connect OneDrive', 'Disconnect', 'Try again'].filter((n) => !button(n).hidden),
    signing: () => !all(root).find((e) => e.className === 'od-sign').hidden,
  };
}

test('without a client id the card is not there', async (t) => {
  const c = await setup(t, { status: [200, { available: false, connected: false }] });
  assert.equal(c.root.hidden, true);
  assert.deepEqual(c.loaded, ['GET /']);
});

test('not connected: what it does, what it may see, and one button', async (t) => {
  const c = await setup(t);
  assert.equal(c.root.hidden, false);
  assert.equal(c.say(), 'Not connected');
  assert.equal(c.root.attributes['data-state'], 'off');
  assert.match(c.find('onedrive-sees').textContent, /I get my own folder, Apps\/Tatl\. I cannot see your other files\./);
  assert.deepEqual(c.shown(), ['Connect OneDrive']);
  assert.equal(c.signing(), false);
});

test('connected: the account, since when and the folder', async (t) => {
  const c = await setup(t, { status: [200, CONNECTED] });
  assert.equal(c.say(), 'Connected');
  assert.deepEqual(c.find('onedrive-current').children.map((e) => e.textContent), ['Mara Lind', `Connected since ${recentWhen(CONNECTED.date, { time: false })}`]);
  assert.equal(c.find('onedrive-path').textContent, 'Apps/Tatl');
  assert.deepEqual(c.shown(), ['Disconnect']);
  assert.deepEqual(c.loaded, ['GET /']);
});

test('an account without a name is your Microsoft account', async (t) => {
  const c = await setup(t, { status: [200, { ...CONNECTED, account: '' }] });
  assert.equal(c.find('onedrive-current').children[0].textContent, 'Your Microsoft account');
});

test('a broken connection asks to sign in again, with the same button', async (t) => {
  const c = await setup(t, { status: [200, { ...CONNECTED, trouble: 'signed-out' }] });
  assert.equal(c.say(), 'Microsoft wants you to sign in again');
  assert.equal(c.root.attributes['data-state'], 'rejected');
  assert.deepEqual(c.shown(), ['Connect OneDrive', 'Disconnect']);
});

test('connecting: the code, the link, a spoken code and the focus on Copy', async (t) => {
  const c = await setup(t);
  c.button('Connect OneDrive').focus();
  await c.press('Connect OneDrive');
  assert.equal(c.say(), 'Waiting for Microsoft');
  assert.equal(c.find('onedrive-code').textContent, 'ABCD1234');
  assert.equal(c.find('onedrive-open').href, 'https://www.microsoft.com/link');
  assert.equal(c.find('onedrive-open').target, '_blank');
  assert.equal(c.find('onedrive-spoken').textContent, 'Your code is A B C D 1 2 3 4.');
  assert.equal(document.activeElement, c.button('Copy'));
  assert.deepEqual(c.shown(), []);
});

test('the clock counts down', async (t) => {
  const c = await setup(t, { poll: [200, view()] });
  await c.press('Connect OneDrive');
  assert.equal(c.find('onedrive-left').textContent, 'Time left: 15:00');
  await c.tick(61_000);
  assert.equal(c.find('onedrive-left').textContent, 'Time left: 13:59');
});

test('the card asks at the pause of the API, and goes on by itself when Microsoft says yes', async (t) => {
  const c = await setup(t, { poll: [200, view({ pause: 10 })] });
  await c.press('Connect OneDrive');
  await c.tick(4000);
  assert.equal(c.polls(), 0);
  await c.tick(1000);
  assert.equal(c.polls(), 1);
  await c.tick(9000);
  assert.equal(c.polls(), 1, 'the answer made the pause longer');
  c.s.poll = [200, { state: 'done' }];
  c.s.status = [200, CONNECTED];
  await c.tick(1000);
  assert.equal(c.say(), 'Connected');
  assert.equal(c.signing(), false);
  await c.tick(60_000);
  assert.equal(c.polls(), 2);
});

test('nothing is asked while the page is hidden; the return asks at once', async (t) => {
  const c = await setup(t, { poll: [200, view()] });
  await c.press('Connect OneDrive');
  document.hidden = true;
  await c.tick(30_000);
  assert.equal(c.polls(), 0);
  document.hidden = false;
  listeners.visibilitychange();
  await flush();
  assert.equal(c.polls(), 1);
  await c.tick(5000);
  assert.equal(c.polls(), 2);
});

test('a card that left the page asks no more', async (t) => {
  const c = await setup(t, { poll: [200, view()] });
  await c.press('Connect OneDrive');
  c.root.isConnected = false;
  await c.tick(30_000);
  assert.equal(c.polls(), 0);
});

test('a reload during the code shows the code again', async (t) => {
  const c = await setup(t, { poll: [200, view()] });
  assert.equal(c.say(), 'Waiting for Microsoft');
  assert.equal(c.find('onedrive-code').textContent, 'ABCD1234');
});

test('a code that the server still calls done does not load again and again', async (t) => {
  const c = await setup(t, { status: [200, { ...CONNECTED, trouble: 'signed-out' }], poll: [200, { state: 'done' }] });
  assert.equal(c.say(), 'Microsoft wants you to sign in again');
  assert.equal(c.loaded.filter((a) => a === 'GET /connect').length, 2);
});

for (const [state, line] of [['refused', 'Microsoft said no. Press Connect OneDrive to try again.'], ['too-late', 'The code was too old. Press Connect OneDrive for a new one.']]) {
  test(`the end of a sign-in: ${state}`, async (t) => {
    const c = await setup(t);
    await c.press('Connect OneDrive');
    c.s.poll = [200, { state }];
    c.button('Copy').focus();
    await c.tick(5000);
    assert.equal(c.say(), line);
    assert.equal(c.signing(), false);
    assert.equal(document.activeElement, c.button('Connect OneDrive'));
  });
}

for (const [name, start, line] of [
  ['busy', [503, { reason: 'busy' }], 'Microsoft is busy. Try again in a moment.'],
  ['out of reach', [502, { reason: 'out-of-reach' }], 'I could not reach Microsoft. Try again in a moment.'],
  ['refused', [502, { reason: 'refused' }], 'Microsoft gave no code. Try again later.'],
  ['401', [401], 'Sign in on the home page first.'],
  ['403', [403], 'This user is not allowed.'],
  ['500 with an empty body', [500], 'Connecting did not start. Try again later.'],
  ['a 200 that says nothing', [200, {}], 'Connecting did not start. Try again later.'],
  ['no network', null, 'I could not reach Tatl. Check your connection, then try again.'],
]) {
  test(`a start that does not give a code says why: ${name}`, async (t) => {
    const c = await setup(t, { start });
    await c.press('Connect OneDrive');
    assert.equal(c.say(), line);
    assert.equal(c.signing(), false);
    assert.deepEqual(c.shown(), ['Connect OneDrive']);
  });
}

test('a start that never answers ends after 30 seconds', async (t) => {
  const c = await setup(t, { start: 'never' });
  await c.press('Connect OneDrive');
  assert.equal(c.say(), 'Asking Microsoft for a code…');
  await c.tick(30_000);
  assert.equal(c.say(), 'I could not reach Tatl. Check your connection, then try again.');
});

for (const [name, poll, line] of [
  ['Microsoft out of reach', [200, view({ trouble: 'out-of-reach' })], 'I cannot reach Microsoft now. I keep trying.'],
  ['Microsoft busy', [200, view({ trouble: 'busy' })], 'Microsoft is busy. I keep trying.'],
  ['no network', null, 'I cannot reach Tatl now. I keep trying.'],
  ['500', [500], 'I cannot reach Tatl now. I keep trying.'],
  ['an unknown state', [200, { state: 'other' }], 'I cannot reach Tatl now. I keep trying.'],
]) {
  test(`trouble during the code keeps the card waiting: ${name}`, async (t) => {
    const c = await setup(t);
    await c.press('Connect OneDrive');
    c.s.poll = poll;
    await c.tick(5000);
    assert.equal(c.say(), 'Waiting for Microsoft');
    assert.equal(c.find('onedrive-trouble').textContent, line);
    await c.tick(5000);
    assert.equal(c.polls(), 2);
  });
}

test('a poll that never answers is tried again', async (t) => {
  const c = await setup(t);
  await c.press('Connect OneDrive');
  c.s.poll = 'never';
  await c.tick(35_000);
  assert.equal(c.find('onedrive-trouble').textContent, 'I cannot reach Tatl now. I keep trying.');
});

test('without answers the clock ends the code', async (t) => {
  const c = await setup(t, { start: [200, view({ expiresAt: new Date(8000).toISOString() })] });
  await c.press('Connect OneDrive');
  c.s.poll = null;
  await c.tick(10_000);
  assert.equal(c.say(), 'The code was too old. Press Connect OneDrive for a new one.');
  assert.equal(c.signing(), false);
});

for (const [status, line] of [[401, 'Sign in on the home page first.'], [403, 'This user is not allowed.']]) {
  test(`a session that ends during the code stops the questions: ${status}`, async (t) => {
    const c = await setup(t);
    await c.press('Connect OneDrive');
    c.s.poll = [status];
    await c.tick(20_000);
    assert.equal(c.say(), line);
    assert.equal(c.polls(), 1);
  });
}

test('a client id that goes away during the code takes the card away', async (t) => {
  const c = await setup(t);
  await c.press('Connect OneDrive');
  c.s.poll = [404];
  c.s.status = [200, { available: false }];
  await c.tick(5000);
  assert.equal(c.root.hidden, true);
});

test('Cancel forgets the code and keeps a broken connection', async (t) => {
  const c = await setup(t, { status: [200, { ...CONNECTED, trouble: 'signed-out' }] });
  await c.press('Connect OneDrive');
  c.s.asked.length = 0;
  await c.press('Cancel');
  assert.equal(c.s.asked[0], 'DELETE /connect');
  assert.ok(!c.s.asked.includes('DELETE /'), 'the connection stays');
  assert.equal(c.say(), 'Cancelled. Microsoft still wants you to sign in again.');
  assert.equal(c.root.attributes['data-state'], 'rejected');
  assert.deepEqual(c.shown(), ['Connect OneDrive', 'Disconnect']);
  assert.equal(c.signing(), false);
  const polls = c.polls();
  await c.tick(30_000);
  assert.equal(c.polls(), polls);
});

test('Cancel without a connection says that OneDrive is not connected', async (t) => {
  const c = await setup(t);
  await c.press('Connect OneDrive');
  await c.press('Cancel');
  assert.equal(c.say(), 'Cancelled. OneDrive is not connected.');
  assert.equal(c.root.attributes['data-state'], 'off');
});

test('a new code from another page replaces the shown code, the spoken code, the link and the clock', async (t) => {
  const c = await setup(t);
  await c.press('Connect OneDrive');
  c.s.poll = [200, view({ code: 'WXYZ5678', address: 'https://www.microsoft.com/devicelogin', expiresAt: new Date(600_000).toISOString() })];
  await c.tick(5000);
  assert.equal(c.find('onedrive-code').textContent, 'WXYZ5678');
  assert.equal(c.find('onedrive-spoken').textContent, 'Your code is W X Y Z 5 6 7 8.');
  assert.equal(c.find('onedrive-open').href, 'https://www.microsoft.com/devicelogin');
  assert.equal(c.find('onedrive-left').textContent, 'Time left: 9:55');
  await c.tick(5000);
  assert.equal(c.polls(), 2);
});

test('a Cancel that fails keeps the code and says so', async (t) => {
  const c = await setup(t, { cancel: [500], poll: [200, view()] });
  await c.press('Connect OneDrive');
  await c.press('Cancel');
  assert.equal(c.signing(), true);
  assert.equal(c.find('onedrive-trouble').textContent, 'I could not cancel. Try again.');
  await c.tick(5000);
  assert.ok(c.polls() > 0, 'it goes on asking');
});

test('Disconnect asks first and says that the notes stay', async (t) => {
  const c = await setup(t, { status: [200, CONNECTED] });
  let asked = '';
  globalThis.confirm = (text) => { asked = text; return false; };
  await c.press('Disconnect');
  assert.match(asked, /notes that I saved stay in your OneDrive/);
  assert.ok(!c.s.asked.includes('DELETE /'));
  globalThis.confirm = () => true;
  c.s.status = [200, NONE];
  await c.press('Disconnect');
  assert.equal(c.say(), 'Disconnected. Your notes stay in your OneDrive.');
  assert.deepEqual(c.shown(), ['Connect OneDrive']);
});

for (const [name, remove, line] of [['500', [500], 'Disconnect failed. Try again.'], ['no network', null, 'Disconnect failed. Try again.'], ['401', [401], 'Sign in on the home page first.']]) {
  test(`a Disconnect that fails keeps the connection: ${name}`, async (t) => {
    const c = await setup(t, { status: [200, CONNECTED], remove });
    globalThis.confirm = () => true;
    await c.press('Disconnect');
    assert.equal(c.find('onedrive-note').textContent, line);
    assert.equal(c.say(), 'Connected');
  });
}

for (const [name, status, line] of [
  ['no network', null, 'I could not load OneDrive.'],
  ['500', [500], 'I could not load OneDrive.'],
  ['an empty answer', [200], 'I could not load OneDrive.'],
  ['401', [401], 'Sign in on the home page first.'],
  ['403', [403], 'This user is not allowed.'],
]) {
  test(`a card that does not load says so and can try again: ${name}`, async (t) => {
    const c = await setup(t, { status });
    assert.equal(c.say(), line);
    assert.deepEqual(c.shown(), ['Try again']);
    c.s.status = [200, NONE];
    await c.press('Try again');
    assert.equal(c.say(), 'Not connected');
  });
}

test('Copy puts the code on the clipboard, and says when it cannot', async (t) => {
  const c = await setup(t, { poll: [200, view()] });
  let copied = '';
  const writeText = t.mock.fn(async (text) => { copied = text; });
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText } } });
  t.after(() => Object.defineProperty(globalThis, 'navigator', before));
  await c.press('Copy');
  assert.equal(copied, 'ABCD1234');
  assert.equal(c.find('onedrive-copied').textContent, 'Copied.');
  writeText.mock.mockImplementation(async () => { throw new Error('not allowed'); });
  await c.press('Copy');
  assert.equal(c.find('onedrive-copied').textContent, 'I could not copy. Select the code and copy it.');
});

const INBOX = { ...CONNECTED, folder: 'Inbox', place: 'Vault/Tatl/Inbox' };
const folderForm = (c) => c.find('onedrive-folder-form');
const submit = async (c, name) => {
  c.find('onedrive-folder').value = name;
  folderForm(c).onsubmit({ preventDefault() {} });
  await flush();
};
async function editing(t, server) {
  const c = await setup(t, { status: [200, INBOX], ...server });
  await c.press('Change');
  return c;
}

test('connected: where the notes go, Change and the info button with the steps to the vault', async (t) => {
  const c = await setup(t, { status: [200, INBOX] });
  assert.equal(c.find('onedrive-path').textContent, 'Vault/Tatl/Inbox');
  assert.equal(c.find('onedrive-unseen').hidden, true);
  const about = all(c.root).find((e) => e.className === 'info');
  assert.equal(about.attributes['aria-label'], 'About the folder of Tatl');
  assert.equal(about.attributes.popovertarget, 'tip-onedrive');
  assert.equal(c.find('tip-onedrive').attributes.popover, '');
  const help = all(c.find('tip-onedrive'));
  assert.deepEqual(help.filter((e) => e.tagName === 'p').map((e) => e.textContent), [
    'Microsoft gives me one folder of my own, and I cannot see anything outside it. The folder can move, and I stay with it.',
    'To have the notes in your vault:',
  ]);
  assert.deepEqual(help.filter((e) => e.tagName === 'li').map((e) => (e.textContent || e.children.map((k) => k.textContent ?? k).join(''))), [
    'Leave the folder field empty.',
    'On onedrive.com, move the folder Tatl to where you want it. Is a folder named Tatl there already? Remove or rename that one first.',
    'Open this page again. I show the new place.',
  ]);
  assert.equal(c.find('onedrive-web').href, 'https://onedrive.live.com');
  assert.match(c.find('onedrive-folder-help').textContent, /inside the folder Tatl.*I make it when it is not there\. I cannot see or use a folder elsewhere in your OneDrive\./);
  assert.equal(folderForm(c).hidden, true);
});

for (const [folder, line] of [['', 'the folder Tatl'], ['Meetings/Inbox', 'Meetings/Inbox in the folder Tatl']]) {
  test(`a place that Microsoft does not tell says so: ${line}`, async (t) => {
    const c = await setup(t, { status: [200, { ...CONNECTED, folder, place: null }] });
    assert.equal(c.find('onedrive-path').textContent, line);
    assert.equal(c.find('onedrive-unseen').hidden, false);
  });
}

test('a long place is shown in full', async (t) => {
  const long = `Vault/${'a very long folder name '.repeat(8)}/Tatl`;
  const c = await setup(t, { status: [200, { ...CONNECTED, place: long }] });
  assert.equal(c.find('onedrive-path').textContent, long);
});

for (const [name, status] of [['not connected', NONE], ['broken', { ...INBOX, trouble: 'signed-out' }]]) {
  test(`no folder on a card that is ${name}`, async (t) => {
    const c = await setup(t, { status: [200, status] });
    assert.equal(all(c.root).find((e) => e.className === 'od-folder').hidden, true);
  });
}

const LONG = `Documents/${'a very long folder name '.repeat(8)}/Tatl`;
for (const [name, folder, place, line] of [
  ['the folder of Tatl itself', '', 'Apps/Tatl', 'Apps/Tatl /'],
  ['a moved folder of Tatl', '', 'SecondBrain/Inbox/Tatl', 'SecondBrain/Inbox/Tatl /'],
  ['a set folder', 'Meetings/Inbox', 'Apps/Tatl/Meetings/Inbox', 'Apps/Tatl /'],
  ['a set folder that Microsoft names with other capitals', 'inbox', 'Apps/Tatl/Inbox', 'Apps/Tatl /'],
  ['no place', '', null, 'Tatl /'],
  ['no place with a set folder', 'Inbox', null, 'Tatl /'],
  ['a set folder that was moved away', 'Inbox', 'Documents/Elsewhere', 'Tatl /'],
  ['a set folder that was moved away with its name', 'Inbox', 'Documents/Inbox', 'Tatl /'],
  ['a set folder moved into a folder that ends with the word tatl', 'Inbox', 'Documents/Not Tatl/Inbox', 'Tatl /'],
  ['a long place', '', LONG, `${LONG} /`],
]) {
  test(`in front of the field stands the place of the folder Tatl: ${name}`, async (t) => {
    const c = await editing(t, { status: [200, { ...CONNECTED, folder, place }] });
    assert.equal(c.find('onedrive-folder-front').textContent, line);
    assert.match(c.find('onedrive-folder').attributes['aria-describedby'], /onedrive-folder-front/);
  });
}

test('a path with backslashes is sent with slashes', async (t) => {
  const c = await editing(t);
  await submit(c, 'a\\b\\c');
  assert.deepEqual(c.s.sent, [{ folder: 'a/b/c' }]);
});

test('a refused path with backslashes stays in the field as typed', async (t) => {
  const c = await editing(t, { folder: [400, { reason: 'empty-name' }] });
  await submit(c, 'a\\\\b');
  assert.deepEqual(c.s.sent, [{ folder: 'a//b' }]);
  assert.equal(c.find('onedrive-folder').value, 'a\\\\b');
  assert.equal(c.find('onedrive-folder-wrong').textContent, 'A folder name between two / is empty.');
});

test('with the code the card says what Microsoft asks, once', async (t) => {
  const c = await setup(t);
  await c.press('Connect OneDrive');
  assert.equal(c.find('onedrive-asks').textContent, 'Then Microsoft asks if Tatl may use its own folder in your OneDrive. I use it only to save the notes that you send there, and I cannot see your other files.');
  assert.equal(c.signing(), true);
  assert.equal(c.find('onedrive-sees').hidden, true);
  await c.press('Cancel');
  assert.equal(c.find('onedrive-sees').hidden, false);
});

test('Change opens the field with the folder; Cancel drops the text and gives the focus back', async (t) => {
  const c = await editing(t);
  const input = c.find('onedrive-folder');
  assert.equal(folderForm(c).hidden, false);
  assert.equal(c.find('onedrive-shown').hidden, true);
  assert.equal(input.value, 'Inbox');
  assert.equal(document.activeElement, input);
  input.value = 'Other';
  await c.press('Cancel');
  assert.equal(folderForm(c).hidden, true);
  assert.equal(input.value, 'Inbox');
  assert.equal(document.activeElement, c.button('Change'));
  assert.deepEqual(c.s.asked, []);
});

test('Save sends the name, shows the new place and gives the focus back', async (t) => {
  const c = await editing(t);
  await submit(c, ' /Meetings/ ');
  assert.deepEqual(c.s.asked, ['PUT /folder']);
  assert.deepEqual(c.s.sent, [{ folder: ' /Meetings/ ' }]);
  assert.equal(c.find('onedrive-path').textContent, 'Apps/Tatl/Meetings');
  assert.equal(folderForm(c).hidden, true);
  assert.equal(c.find('onedrive-note').textContent, 'Saved. New notes go there.');
  assert.equal(document.activeElement, c.button('Change'));
});

for (const [name, folder, line] of [
  ...[
    ['empty-name', 'A folder name between two / is empty.'],
    ['dots', 'A folder cannot be named with dots only.'],
    ['character', 'A folder name cannot have " * : < > ? | in it.'],
    ['trailing-dot', 'A folder name cannot end with a dot.'],
    ['reserved', 'Microsoft keeps that name for itself. Choose another one.'],
    ['too-deep', 'That is too deep. Use 4 folders at most.'],
    ['too-long', 'That is too long. Use 200 characters at most.'],
  ].map(([reason, line]) => [reason, [400, { reason }], line]),
  ['not-a-folder', [409, { reason: 'not-a-folder' }], 'A file has that name. Choose another one.'],
  ['full', [507, { reason: 'full' }], 'Your OneDrive is full. Make room, then try again.'],
  ['busy', [503, { reason: 'busy' }], 'Microsoft is busy. Try again in a moment.'],
  ['out-of-reach', [502, { reason: 'out-of-reach' }], 'I could not reach Microsoft. Try again in a moment.'],
  ['refused', [502, { reason: 'refused' }], 'Microsoft did not make the folder. Try another name.'],
  ['401', [401], 'Sign in on the home page first.'],
  ['403', [403], 'This user is not allowed.'],
  ['500', [500], 'I could not save the folder. Try again.'],
  ['a 200 that says nothing', [200, {}], 'I could not save the folder. Try again.'],
  ['no network', null, 'I could not reach Tatl. Check your connection, then try again.'],
]) {
  test(`a folder that is not saved says why at the field: ${name}`, async (t) => {
    const c = await editing(t, { folder });
    await submit(c, 'a:b');
    const input = c.find('onedrive-folder');
    assert.equal(c.find('onedrive-folder-wrong').textContent, line);
    assert.equal(input.attributes['aria-invalid'], 'true');
    assert.equal(input.value, 'a:b');
    assert.equal(folderForm(c).hidden, false);
    assert.equal(c.find('onedrive-path').textContent, 'Vault/Tatl/Inbox');
    assert.equal(document.activeElement, input);
    input.oninput();
    assert.equal(c.find('onedrive-folder-wrong').textContent, '');
    assert.equal(input.attributes['aria-invalid'], undefined);
  });
}

test('a Save that never answers ends after 30 seconds; Save and Cancel wait until then', async (t) => {
  const c = await editing(t, { folder: 'never' });
  await submit(c, 'Meetings');
  await submit(c, 'Meetings');
  await c.press('Cancel');
  c.root.reopen();
  assert.equal(folderForm(c).hidden, false);
  assert.equal(c.find('onedrive-saving').textContent, 'Saving…');
  assert.deepEqual(c.s.asked, ['PUT /folder']);
  await c.tick(30_000);
  assert.equal(c.find('onedrive-folder-wrong').textContent, 'I could not reach Tatl. Check your connection, then try again.');
  assert.equal(c.find('onedrive-saving').textContent, '');
});

for (const [name, folder, status, line] of [
  ['the sign-in ended', [409, { reason: 'signed-out' }], { ...INBOX, trouble: 'signed-out' }, 'Microsoft wants you to sign in again'],
  ['disconnected elsewhere', [409, { reason: 'not-connected' }], NONE, 'Not connected'],
  ['the client id went away', [404], NONE, 'Not connected'],
]) {
  test(`a Save that finds no connection reads the card again: ${name}`, async (t) => {
    const c = await editing(t, { folder });
    c.s.status = [200, status];
    await submit(c, 'Meetings');
    assert.equal(c.say(), line);
    assert.equal(all(c.root).find((e) => e.className === 'od-folder').hidden, true);
  });
}

test('the section opens again: the place is read again', async (t) => {
  const c = await setup(t, { status: [200, INBOX] });
  c.button('Change').focus();
  c.s.status = [200, { ...INBOX, place: 'Work/Tatl/Inbox' }];
  c.root.reopen();
  await flush();
  assert.equal(c.find('onedrive-path').textContent, 'Work/Tatl/Inbox');
  assert.equal(document.activeElement, c.button('Change'));
});

for (const [name, get] of [
  ['the info button', (c) => all(c.root).find((e) => e.className === 'info')],
  ['the onedrive.com link', (c) => c.find('onedrive-web')],
]) {
  test(`the section opens again: ${name} keeps the focus`, async (t) => {
    const c = await setup(t, { status: [200, INBOX] });
    get(c).focus();
    c.root.reopen();
    await flush();
    assert.equal(document.activeElement, get(c));
  });
}

test('a read that answers after Change does not close the field', async (t) => {
  const c = await setup(t, { status: [200, INBOX] });
  c.root.reopen();
  await c.press('Change');
  assert.equal(folderForm(c).hidden, false);
});
