// Run: node web/e2e/setup.e2e.mjs. The setup page of a new Tatl, with a fake setup API and a fake public address.
// E2E_SHOTS=<dir> saves a screen of each step and of one problem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import { base, browser, database, setupKey, sleep, startHost, until } from './harness.mjs';

const HTML = readFileSync(new URL('../setup.html', import.meta.url), 'utf8');
const NAME = 'tatl.example.com';
const SIGN_IN = `https://${NAME}/setup/signin`;
// As src/Tatl.Host/Setup/SetupGate.cs sends it, so that the page runs under the same rules.
const headers = (address) => ({
  'Content-Security-Policy': `default-src 'self'; connect-src 'self' https:; form-action ${address ? `${address} https://github.com` : "'none'"}; frame-ancestors 'none'`,
  'Referrer-Policy': 'strict-origin-when-cross-origin',
});
const KEY = 'GOOD-KEY';
const PHONE = { width: 390, height: 844 }, DESK = { width: 1440, height: 900 };

/** The sign-in left as one form POST from this page, and no address had the ticket. */
async function signedInByPost(page, s) {
  await page.waitForURL(SIGN_IN);
  assert.deepEqual(s.posts, [{ method: 'POST', body: 'ticket=t1', origin: base }]);
  assert.deepEqual(s.addresses.filter((a) => a.includes('t1') || a.includes('ticket=')), []);
  s.posts.length = 0;
}

/** The setup API as SetupSteps.cs and SetupFinish.cs answer it. `s` is what a test may change at any time. */
function server(o = {}) {
  const s = {
    unlocked: false, address: null, proxy: null, clientId: null, saved: false, arrived: false, active: false,
    probed: null, signIn: null, warning: null, calls: [], restartPolls: 2, finished: false,
    probe: { result: 'arrived' }, answers: {}, posts: [], addresses: [], ...o,
  };
  s.view = () => {
    const next = !s.address ? 'address' : !s.saved ? 'github' : !s.arrived ? 'probe' : 'signin';
    return {
      next, publicAddress: s.address, proxyAddress: s.proxy,
      homeAddress: s.address && `${s.address}/`, callbackAddress: s.address && `${s.address}/signin-github`,
      clientId: s.clientId, clientSecret: s.clientId ? 'set' : null, probe: s.probed, warning: s.warning, active: s.active, signIn: s.signIn,
    };
  };
  return s;
}

const problem = (status, title) => ({ status, contentType: 'application/problem+json', body: JSON.stringify({ status, title }) });

async function fake(page, s) {
  await page.route(`${base}/setup`, (route) => route.fulfill({ contentType: 'text/html', body: HTML, headers: headers(s.address) }));
  await page.route(new RegExp(`^${base}/setup/`), async (route) => {
    const request = route.request(), method = request.method();
    const what = `${method} ${new URL(request.url()).pathname}`;
    const body = request.postData() ? request.postDataJSON() : null;
    s.calls.push(what);
    const own = await s.answers[what]?.(s, body);
    if (own === 'none') return route.abort();
    if (own) return route.fulfill(own);
    if (what === 'POST /setup/unlock') {
      if (body.key !== KEY) return route.fulfill(problem(400, 'This setup key is wrong. Check it and try again.'));
      s.unlocked = true;
      return route.fulfill({ status: 204 });
    }
    if (!s.unlocked) return route.fulfill(problem(401, 'The setup is locked. Enter the setup key.'));
    if (what === 'GET /setup/state') {
      if (s.finished && !s.active && s.restartPolls-- <= 0) s.active = true;
      return route.fulfill({ json: s.view() });
    }
    if (what === 'PUT /setup/address') {
      if (!body.publicAddress.startsWith('https://')) return route.fulfill(problem(400, 'The public address must start with https://. Enter it like https://tatl.example.com.'));
      if (s.address !== body.publicAddress || s.proxy !== body.proxyAddress) Object.assign(s, { saved: false, arrived: false, probed: null });
      Object.assign(s, { address: body.publicAddress, proxy: body.proxyAddress });
      return route.fulfill({ json: s.view() });
    }
    if (what === 'PUT /setup/github') {
      if (body.clientSecret === 'wrong') return route.fulfill(problem(400, 'GitHub does not accept this client id and secret. Copy both again.'));
      Object.assign(s, { clientId: body.clientId, saved: true, arrived: false, probed: null });
      return route.fulfill({ json: s.view() });
    }
    if (what === 'POST /setup/probe') {
      Object.assign(s, { arrived: false, probed: { result: 'waiting' } });
      return route.fulfill({ json: { code: 'c0de', address: `https://${NAME}/setup/probe/c0de` } });
    }
    if (what === 'POST /setup/finish') {
      s.finished = true;
      return route.fulfill({ json: { restart: 'automatic' } });
    }
    if (what === 'POST /setup/ticket') return route.fulfill({ json: { address: SIGN_IN, ticket: 't1' } });
    return route.fulfill({ status: 500 });
  });
  page.on('request', (request) => s.addresses.push(request.url()));
  await page.route(`https://${NAME}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/setup/signin') s.posts.push({ method: request.method(), body: request.postData(), origin: (await request.allHeaders()).origin });
    if (!url.pathname.startsWith('/setup/probe/')) return route.fulfill({ contentType: 'text/html', body: '<title>GitHub</title>Sign in at GitHub' });
    s.calls.push('arrival');
    if (s.probe === 'none') return route.abort();
    s.probed = s.probe;
    s.arrived = s.probe.result === 'arrived';
    return route.fulfill({ status: 204 });
  });
}

async function open(o = {}) {
  const context = await browser.newContext({ viewport: o.size ?? DESK, colorScheme: o.scheme ?? 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/.test(m.text())) errors.push(m.text()); });
  const s = o.server ?? server(o.state);
  await fake(page, s);
  if (o.clock) await page.clock.install();
  if (o.before) await o.before(page, context);
  await page.goto(`${base}/setup${o.hash ?? `#${KEY}`}`);
  return { context, page, s, errors };
}

const heading = (page) => page.locator('[data-view]:not([hidden]) h1');
const view = (page) => page.locator('[data-view]:not([hidden])').getAttribute('data-view');
const at = (page, name) => page.locator(`[data-view="${name}"]`).waitFor();
/** The step that a screen reader hears: the focus is on its heading. */
const heard = (page) => page.evaluate(() => (document.activeElement.tagName === 'H1' ? document.activeElement.textContent.replace(/\s+/g, ' ').trim() : null));
const done = (page) => page.locator('#done li').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ').trim()));

async function tabTo(page, locator) {
  for (let i = 0; i < 40; i++) {
    if (await locator.evaluate((e) => e === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail(`the keyboard does not reach ${locator}`);
}
const press = async (page, locator) => { await tabTo(page, locator); await page.keyboard.press('Enter'); };
const write = async (page, label, text) => { await tabTo(page, page.getByLabel(label)); await page.keyboard.press('Control+A'); await page.keyboard.type(text); };

/** No axe fault and no sideways scroll, in light and dark. With E2E_SHOTS a screen of each. */
async function check(page, name) {
  const size = page.viewportSize();
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), [], `${name} ${size.width} ${colorScheme}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name} ${size.width} scrolls sideways`);
    if (!process.env.E2E_SHOTS) continue;
    await sleep(400); // the ground and her seat follow
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${size.width}-${colorScheme}.png` });
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/** The line that cmd_setup of the install prints, for this address and key. */
function printedLink(address, key) {
  const script = readFileSync(new URL('../../deploy/proxmox/install/tatl.sh', import.meta.url), 'utf8');
  const [, line] = /^ *echo " *(http:\/\/[^"]*\/setup#[^"]*)"\r?$/m.exec(script);
  const { hostname, port } = new URL(address);
  return line.replace('$address', hostname).replace('${TATL_PORT:-8080}', port).replace('$key', key);
}

test('the link that the install prints opens step 1 of a new Tatl', async (t) => {
  // A database of its own: the setup of this Tatl is open, and the host of the other tests has none.
  const dataRoot = mkdtempSync(join(tmpdir(), 'tatl-setup-'));
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }));
  const env = { 'Setup:Enabled': 'true', 'Storage:DataRoot': dataRoot, 'ConnectionStrings:Tatl': `${database};Database=tatl_setup_${Date.now()}` };
  const { host, address } = await startHost(env);
  t.after(() => host.kill());
  const key = setupKey(env);
  const context = await browser.newContext({ viewport: PHONE, reducedMotion: 'reduce', serviceWorkers: 'block' });
  t.after(() => context.close());
  const page = await context.newPage();
  const alert = page.locator('[data-view="key"] [role="alert"]');
  const unlock = async (text) => {
    await page.getByLabel('Setup key').fill(text);
    await page.getByRole('button', { name: 'Unlock' }).click();
  };

  await page.goto(printedLink(address, 'FALSE-KEY-0000'));
  await at(page, 'key');
  await until(async () => assert.equal(await alert.innerText(), 'This setup key is wrong. Check it and try again.'));
  assert.equal(page.url(), `${address}/setup`);

  await unlock(printedLink(address, ''));
  await until(async () => assert.equal(await alert.innerText(), 'Enter the setup key.'));

  // The whole link in the field of the key.
  await unlock(`  ${printedLink(address, key)}  `);
  await at(page, 'address');

  await context.clearCookies();
  await page.goto('about:blank');
  await page.goto(printedLink(address, key));
  await at(page, 'address');
  await until(async () => assert.equal(await heard(page), 'Step 1 of 4 Where will you find me?'));
  assert.equal(page.url(), `${address}/setup`);
  if (process.env.E2E_SHOTS) {
    await sleep(400);
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/printed-link-390.png` });
  }
});

for (const size of [PHONE, DESK]) {
  test(`${size.width} px: the whole setup, with the keyboard only`, async () => {
    const { context, page, s, errors } = await open({ size, hash: '' });

    await at(page, 'key');
    assert.equal(await heard(page), 'Unlock the setup');
    assert.match(await page.locator('[data-view="key"]').innerText(), /The install printed it\. Lost it\? Run tatl-setup in the container\./);
    await check(page, 'key');
    await write(page, 'Setup key', KEY);
    await page.keyboard.press('Enter');

    await at(page, 'address');
    await until(async () => assert.equal(await heard(page), 'Step 1 of 4 Where will you find me?'));
    await check(page, 'address');
    await write(page, /Public address/, `https://${NAME}`);
    await write(page, 'IPv4 address of the proxy', '192.168.1.5');
    await page.keyboard.press('Enter');

    await at(page, 'github');
    assert.equal(await heard(page), 'Step 2 of 4 Tell GitHub about me');
    assert.deepEqual(await done(page), [`Address https://${NAME}, proxy 192.168.1.5 Change`]);
    assert.match(await page.locator('[data-view="github"]').innerText(), /not encrypted.*home network/);
    const link = page.getByRole('link', { name: 'Open GitHub to make the app' });
    assert.equal(await link.getAttribute('href'), 'https://github.com/settings/applications/new');
    assert.equal(await link.getAttribute('target'), '_blank');
    assert.equal(await page.getByLabel(/Homepage URL/).inputValue(), `https://${NAME}/`);
    assert.equal(await page.getByLabel(/Authorization callback URL/).inputValue(), `https://${NAME}/signin-github`);
    await check(page, 'github');
    await write(page, 'Client ID', 'Iv1.abc');
    await write(page, 'Client secret', 's3cret');
    await page.keyboard.press('Enter');

    await at(page, 'probe'); // it starts by itself
    await until(async () => assert.equal(await page.locator('#probeSaid').innerText(), 'Yes, it arrives.'));
    assert.equal(await heard(page), 'Step 3 of 4 Does it arrive?');
    assert.ok(s.calls.includes('arrival'));
    await check(page, 'arrives');
    await press(page, page.getByRole('button', { name: 'Go on to sign in' }));

    await at(page, 'signin');
    assert.equal(await heard(page), 'Step 4 of 4 Sign in');
    assert.deepEqual(await done(page), [`Address https://${NAME}, proxy 192.168.1.5 Change`, 'GitHub Client ID Iv1.abc Change', 'Does it arrive? Yes, it arrives Check again']);
    assert.equal(await page.locator('[data-view="signin"] button:visible').count(), 1);
    await check(page, 'signin');
    await press(page, page.getByRole('button', { name: 'Sign in with GitHub' }));
    await until(async () => assert.match(await page.locator('#signinSaid').innerText(), /I start again/));
    assert.equal(await page.locator('#signinGo').isDisabled(), true);
    await check(page, 'restart');
    await signedInByPost(page, s); // it goes on by itself
    assert.equal(s.calls.filter((c) => c === 'POST /setup/finish').length, 1);
    assert.deepEqual(errors, []);
    await context.close();
  });

  test(`${size.width} px: a problem names its fix and has an nginx example to copy`, async () => {
    const { context, page } = await open({
      size,
      state: { address: `https://${NAME}`, proxy: '192.168.1.5', clientId: 'Iv1.abc', saved: true, probe: { result: 'no-https', reason: 'The proxy did not say that the visit used https.' } },
    });
    await page.locator('#problem').waitFor();
    assert.match(await page.locator('#problem .what').innerText(), /did not say that the visit used https/);
    assert.match(await page.locator('#problem .fix').innerText(), /X-Forwarded-Proto \$scheme/);
    await check(page, 'problem');
    await press(page, page.locator('#problem summary'));
    const example = await page.getByLabel('Example for nginx').inputValue();
    assert.match(example, new RegExp(`server_name ${NAME};`));
    assert.ok(example.includes(`proxy_pass ${base};`), example);
    await check(page, 'example');
    await context.close();
  });
}

test('the key leaves the address bar, and a new link in the same tab is used too', async () => {
  const { context, page, s } = await open({ hash: '#WRONG' });
  await at(page, 'key');
  assert.equal(page.url(), `${base}/setup`);
  assert.match(await page.locator('[data-view="key"] [role="alert"]').innerText(), /key is wrong/);
  await page.evaluate((key) => { location.hash = key; }, KEY);
  await at(page, 'address');
  assert.equal(page.url(), `${base}/setup`);
  assert.equal(s.unlocked, true);
  await context.close();
});

test('a key that is refused or not answered says why, and stays on the key', async () => {
  const { context, page, s } = await open({ hash: '' });
  await at(page, 'key');
  const said = page.locator('[data-view="key"] [role="alert"]');
  const unlock = async (key, expected) => {
    await page.getByLabel('Setup key').fill(key);
    await page.getByRole('button', { name: 'Unlock' }).click();
    await until(async () => assert.match(await said.innerText(), expected));
    assert.equal(await view(page), 'key');
  };
  await unlock('', /Enter the setup key/);
  await unlock('nope', /This setup key is wrong/);
  s.answers['POST /setup/unlock'] = () => problem(410, 'This setup key is no longer valid. Run tatl-setup in the container for a new one.');
  await unlock(KEY, /no longer valid/);
  s.answers['POST /setup/unlock'] = () => problem(429, 'Too many wrong setup keys. Try again in 60 seconds.');
  await unlock(KEY, /Too many wrong setup keys/);
  s.answers['POST /setup/unlock'] = () => 'none';
  await unlock(KEY, /does not answer/);
  s.answers['POST /setup/unlock'] = () => ({ status: 204 }); // a browser that drops the cookie
  await unlock(KEY, /Allow cookies/);
  await context.close();
});

test('a proxy address that cannot reach Tatl is refused at the field, on a phone', async () => {
  const { context, page, s } = await open({ size: PHONE });
  const said = 'Tatl takes visits over IPv4 only. Enter the IPv4 address of the proxy, for example 192.168.1.5.';
  s.answers['PUT /setup/address'] = () => problem(400, said);
  await at(page, 'address');
  await page.getByLabel(/Public address/).fill(`https://${NAME}`);
  await page.getByLabel('IPv4 address of the proxy').fill('fd00::5');
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await until(async () => assert.equal(await page.locator('[data-view="address"] [role="alert"]').innerText(), said));
  assert.equal(await page.getByLabel('IPv4 address of the proxy').inputValue(), 'fd00::5');
  await check(page, 'refused-proxy');
  await context.close();
});

test('a refused save keeps what was typed and says why; a warning goes to the next step', async () => {
  const { context, page, s } = await open();
  await at(page, 'address');
  await page.getByLabel(/Public address/).fill(`http://${NAME}`);
  await page.getByLabel('IPv4 address of the proxy').fill('192.168.1.5');
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await until(async () => assert.match(await page.locator('[data-view="address"] [role="alert"]').innerText(), /must start with https/));
  assert.equal(await page.getByLabel(/Public address/).inputValue(), `http://${NAME}`);

  s.answers['PUT /setup/address'] = () => problem(503, 'Tatl cannot reach its database. Try again in a moment.');
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await until(async () => assert.match(await page.locator('[data-view="address"] [role="alert"]').innerText(), /database/));

  delete s.answers['PUT /setup/address'];
  await page.getByLabel(/Public address/).fill(`https://${NAME}`);
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await at(page, 'github');
  await page.getByLabel('Client ID').fill('Iv1.abc');
  await page.getByLabel('Client secret').fill('wrong');
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await until(async () => assert.match(await page.locator('[data-view="github"] [role="alert"]').innerText(), /does not accept/));
  assert.equal(await page.getByLabel('Client ID').inputValue(), 'Iv1.abc');

  s.warning = 'Saved, but GitHub did not answer, so the client id and secret are not checked. Save again to check them.';
  await page.getByLabel('Client secret').fill('s3cret');
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await at(page, 'probe');
  assert.match(await page.locator('[data-view="probe"] .warning').innerText(), /not checked/);
  await context.close();
});

test('a way back changes a step, or keeps it', async () => {
  const { context, page } = await open({ state: { address: `https://${NAME}`, proxy: '192.168.1.5', clientId: 'Iv1.abc', saved: true, arrived: true } });
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Change: GitHub' }).click();
  await at(page, 'github');
  assert.equal(await heard(page), 'Step 2 of 4 Tell GitHub about me');
  assert.equal(await page.getByLabel('Client ID').inputValue(), 'Iv1.abc');
  assert.match(await page.locator('.secret-saved').innerText(), /A client secret is saved/);
  assert.equal((await done(page)).length, 1);
  await page.getByRole('button', { name: 'Keep it and go back to step 4' }).click();
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Check again: Does it arrive?' }).click();
  await until(async () => assert.equal(await page.locator('#probeSaid').innerText(), 'Yes, it arrives.'));
  await context.close();
});

const READY = { address: `https://${NAME}`, proxy: '192.168.1.5', clientId: 'Iv1.abc', saved: true, arrived: true };

const PROBES = [
  ['another address', { result: 'other-address', from: '192.168.1.9', reason: 'The request came from 192.168.1.9, not from the proxy address that you saved.' }, /came from 192\.168\.1\.9/, /192\.168\.1\.9 is your proxy/],
  ['no https', { result: 'no-https', reason: 'The proxy did not say that the visit used https.' }, /used https/, /X-Forwarded-Proto/],
  ['another name', { result: 'other-name', name: 'x', reason: "The proxy passed on the host name 'x', not the name of your address." }, /host name 'x'/, /proxy_set_header Host \$host/],
  ['nothing arrives', 'none', /Nothing arrived/, /certificate/],
];
for (const [name, probed, what, fix] of PROBES) {
  test(`the probe: ${name}, then it works on the next try`, async () => {
    const { context, page, s } = await open({ state: { address: `https://${NAME}`, proxy: '192.168.1.5', clientId: 'Iv1.abc', saved: true, probe: probed } });
    await page.locator('#problem').waitFor();
    assert.match(await page.locator('#problem .what').innerText(), what);
    assert.match(await page.locator('#problem .fix').innerText(), fix);
    s.probe = { result: 'arrived' };
    await page.getByRole('button', { name: 'Try again' }).click();
    await until(async () => assert.equal(await page.locator('#probeSaid').innerText(), 'Yes, it arrives.'));
    assert.equal(await page.locator('#problem').isHidden(), true);
    await context.close();
  });
}

test('the other proxy address goes to step 1, filled in', async () => {
  const { context, page } = await open({ state: { address: `https://${NAME}`, proxy: '192.168.1.5', clientId: 'Iv1.abc', saved: true, probe: PROBES[0][1] } });
  await page.getByRole('button', { name: 'Use 192.168.1.9 as the proxy address' }).click();
  await at(page, 'address');
  assert.equal(await page.getByLabel('IPv4 address of the proxy').inputValue(), '192.168.1.9');
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await at(page, 'github');
  await context.close();
});

test('a probe that cannot start says why and can be tried again', async () => {
  const s = server({ address: `https://${NAME}`, proxy: '192.168.1.5', clientId: 'Iv1.abc', saved: true });
  s.answers['POST /setup/probe'] = () => problem(503, 'Tatl cannot reach its database. Try again in a moment.');
  const { context, page } = await open({ server: s });
  await page.locator('#problem').waitFor();
  assert.match(await page.locator('#problem .what').innerText(), /database/);
  delete s.answers['POST /setup/probe'];
  await page.getByRole('button', { name: 'Try again' }).click();
  await until(async () => assert.equal(await page.locator('#probeSaid').innerText(), 'Yes, it arrives.'));
  await context.close();
});

for (const failing of ['POST /setup/probe', 'GET /setup/state']) {
  for (const [kind, answer, expected] of [
    ['refused', () => problem(503, 'Tatl cannot reach its database. Try again in a moment.'), /database/],
    ['not answered', () => 'none', /does not answer/],
  ]) {
    test(`after a probe that arrived, ${failing} ${kind}: "Try again" probes again`, async () => {
      const { context, page, s } = await open({ state: { ...READY, probed: { result: 'arrived' } } });
      await at(page, 'signin');
      s.answers[failing] = answer;
      await page.getByRole('button', { name: 'Check again: Does it arrive?' }).click();
      await page.locator('#problem').waitFor();
      assert.match(await page.locator('#problem .what').innerText(), expected);
      delete s.answers[failing];
      const probes = () => s.calls.filter((c) => c === 'POST /setup/probe').length;
      const before = probes();
      await page.getByRole('button', { name: 'Try again' }).click();
      await until(async () => assert.equal(await page.locator('#probeSaid').innerText(), 'Yes, it arrives.'));
      assert.equal(probes(), before + 1);
      assert.equal(await view(page), 'probe');
      await context.close();
    });
  }
}

test('a probe that arrives has one way on, to the sign-in', async () => {
  const { context, page } = await open({ state: { ...READY, probed: { result: 'arrived' } } });
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Check again: Does it arrive?' }).click();
  await until(async () => assert.equal(await page.locator('#probeSaid').innerText(), 'Yes, it arrives.'));
  assert.equal(await page.locator('[data-view="probe"] .back').isHidden(), true);
  await page.getByRole('button', { name: 'Go on to sign in' }).click();
  await at(page, 'signin');
  await context.close();
});

test('a probe or a finish that comes too early goes to the step that is missing', async () => {
  const early = problem(409, 'Finish the steps before this one first.');
  const s = server({ ...READY, probed: { result: 'arrived' } });
  const { context, page } = await open({ server: s });
  await at(page, 'signin');
  s.probe = 'none';
  s.answers['POST /setup/finish'] = () => { s.arrived = false; return early; };
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await at(page, 'probe');
  await page.locator('#problem').waitFor();
  s.answers['POST /setup/probe'] = () => { s.saved = false; return early; };
  await page.getByRole('button', { name: 'Try again' }).click();
  await at(page, 'github');
  await context.close();
});

test('a key link in a browser that drops the cookie says to allow cookies', async () => {
  const s = server();
  s.answers['POST /setup/unlock'] = () => ({ status: 204 });
  const { context, page } = await open({ server: s });
  await at(page, 'key');
  assert.match(await page.locator('[data-view="key"] [role="alert"]').innerText(), /Allow cookies/);
  await context.close();
});

test('a page that comes back from GitHub out of the memory of the browser works again', async () => {
  const { context, page } = await open({
    state: { ...READY, active: true },
  });
  // An answer without content keeps the page where it is, as a page from the memory of the browser is.
  await page.route(SIGN_IN, (route) => route.fulfill({ status: 204 }));
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await until(async () => assert.equal(await page.locator('#signinSaid').innerText(), 'Off to GitHub…'));
  assert.equal(await page.locator('#signinGo').isDisabled(), true);
  await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await until(async () => assert.equal(await page.locator('#signinGo').isEnabled(), true));
  assert.equal(await page.locator('#signinSaid').innerText(), '');
  await context.close();
});

test('a closed or reloaded page goes on at the right step', async () => {
  const { context, page, s } = await open();
  const reload = async (expected, change) => {
    Object.assign(s, change);
    await page.reload();
    await at(page, expected);
    assert.equal(page.url(), `${base}/setup`);
  };
  await at(page, 'address');
  await reload('address');
  await reload('github', { address: `https://${NAME}`, proxy: '192.168.1.5' });
  s.probe = 'none';
  await reload('probe', { clientId: 'Iv1.abc', saved: true });
  await reload('signin', { arrived: true });
  await reload('signin', { finished: true, active: true });
  await page.close();
  const again = await context.newPage();
  await fake(again, s);
  await again.goto(`${base}/setup`);
  await at(again, 'signin');
  await again.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await signedInByPost(again, s);
  assert.ok(!s.calls.includes('POST /setup/finish'), 'an active Tatl does not start again');
  await context.close();
});

test('a restart that takes longer than a minute says where to look, and the button works again', async () => {
  const s = server({ ...READY, restartPolls: Infinity });
  const { context, page } = await open({ server: s, clock: true });
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await until(async () => assert.match(await page.locator('#signinSaid').innerText(), /I start again/));
  s.answers['GET /setup/state'] = () => 'none'; // Tatl is down
  const said = page.locator('[data-view="signin"] [role="alert"]');
  for (let i = 0; i < 30; i++) await page.clock.runFor(1000);
  assert.equal(await said.innerText(), '');
  for (let i = 0; i < 40; i++) await page.clock.runFor(1000);
  await until(async () => assert.match(await said.innerText(), /within a minute.*rc-service tatl-web status.*\/var\/log\/tatl\/web\.log/));
  assert.equal(await page.locator('#signinGo').isEnabled(), true);
  await context.close();
});

const byHand = () => ({ json: { restart: 'manual' } });

test('a restart by hand says what to do, waits, and goes on to GitHub', async () => {
  const s = server(READY);
  s.answers['POST /setup/finish'] = byHand;
  const { context, page } = await open({ server: s, clock: true });
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  const said = page.locator('#signinSaid');
  await until(async () => assert.equal(await said.innerText(), 'Stop Tatl and start it again. I wait here.'));
  s.answers['GET /setup/state'] = () => 'none'; // the person stops it
  for (let i = 0; i < 45; i++) await page.clock.runFor(1000);
  assert.equal(await page.locator('[data-view="signin"] [role="alert"]').innerText(), '');
  delete s.answers['GET /setup/state'];
  s.active = true;
  await page.clock.runFor(1000);
  await signedInByPost(page, s);
  await context.close();
});

test('a restart by hand that takes longer than a minute says so, and the button goes on later', async () => {
  const s = server(READY);
  s.answers['POST /setup/finish'] = byHand;
  const { context, page } = await open({ server: s, clock: true });
  await at(page, 'signin');
  const sign = page.getByRole('button', { name: 'Sign in with GitHub' });
  await sign.click();
  await until(async () => assert.match(await page.locator('#signinSaid').innerText(), /Stop Tatl/));
  for (let i = 0; i < 70; i++) await page.clock.runFor(1000);
  const alert = page.locator('[data-view="signin"] [role="alert"]');
  await until(async () => assert.equal(await alert.innerText(), 'Tatl did not come back within a minute. When it runs again, press the button again.'));
  assert.equal(await sign.isEnabled(), true);
  s.active = true;
  await sign.click();
  await signedInByPost(page, s);
  await context.close();
});

test('a finish call without an answer waits for Tatl and goes on', async () => {
  const s = server(READY);
  s.answers['POST /setup/finish'] = () => { s.finished = true; return 'none'; };
  const { context, page } = await open({ server: s });
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await until(async () => assert.match(await page.locator('#signinSaid').innerText(), /I start again/));
  await signedInByPost(page, s);
  await context.close();
});

test('a failed sign-in shows its reason, and a refused finish or ticket too', async () => {
  const s = server({ ...READY, active: true, signIn: 'The sign-in at GitHub was cancelled. Start it again when you are ready.' });
  const { context, page } = await open({ server: s });
  await at(page, 'signin');
  const said = page.locator('[data-view="signin"] [role="alert"]');
  assert.match(await said.innerText(), /was cancelled/);
  const sign = page.getByRole('button', { name: 'Sign in with GitHub' });
  s.answers['POST /setup/ticket'] = () => problem(409, 'Tatl must start again before you can sign in.');
  await sign.click();
  await until(async () => assert.match(await said.innerText(), /must start again/));
  s.active = false;
  s.answers['POST /setup/finish'] = () => problem(503, 'Tatl cannot reach its database. Try again in a moment.');
  await sign.click();
  await until(async () => assert.match(await said.innerText(), /database/));
  assert.equal(await sign.isEnabled(), true);
  await context.close();
});

test('a ticket answer without a ticket says so, and posts nothing', async () => {
  const s = server({ ...READY, active: true });
  s.answers['POST /setup/ticket'] = () => ({ json: { address: SIGN_IN } });
  const { context, page } = await open({ server: s });
  await at(page, 'signin');
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await until(async () => assert.match(await page.locator('[data-view="signin"] [role="alert"]').innerText(), /do not understand/));
  assert.equal(await page.locator('#signinGo').isEnabled(), true);
  assert.deepEqual(s.posts, []);
  await context.close();
});

test('the page policy lets the sign-in form follow the redirect to GitHub', async (t) => {
  // GitHub has no address in this browser, so that nothing leaves this machine.
  const offline = await chromium.launch({ args: ['--host-resolver-rules=MAP github.com ~NOTFOUND'] });
  t.after(() => offline.close());
  const page = await offline.newPage({ serviceWorkers: 'block' });
  const said = [], s = server({ ...READY, active: true, unlocked: true });
  page.on('console', (m) => said.push(m.text()));
  await fake(page, s);
  await page.route(SIGN_IN, (route) => route.fulfill({ status: 303, headers: { Location: 'https://github.com/login/oauth/authorize' } }));
  await page.goto(`${base}/setup`);
  const toGitHub = page.waitForEvent('requestfailed', (r) => r.url().startsWith('https://github.com/'));
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  assert.match((await toGitHub).failure().errorText, /NAME_NOT_RESOLVED/);
  assert.deepEqual(said.filter((m) => /Content Security Policy/.test(m)), []);
});

test('a public address that another tab changed loads the page again, and the next press signs in', async () => {
  const s = server({ ...READY, address: 'https://old.example.com', active: true });
  const { context, page } = await open({ server: s });
  await at(page, 'signin');
  s.address = `https://${NAME}`;
  const loaded = page.waitForEvent('load');
  const sign = page.getByRole('button', { name: 'Sign in with GitHub' });
  await sign.click();
  await loaded;
  await at(page, 'signin');
  assert.deepEqual(s.posts, []);
  s.addresses.length = 0;
  await sign.click();
  await signedInByPost(page, s);
  await context.close();
});

test('a setup that locks again asks for the key; a closed one and a silent Tatl say so', async () => {
  const s = server();
  const { context, page } = await open({ server: s });
  await at(page, 'address');
  s.unlocked = false;
  await page.getByLabel(/Public address/).fill(`https://${NAME}`);
  await page.getByRole('button', { name: 'Save and go on' }).click();
  await at(page, 'key');
  assert.match(await page.locator('[data-view="key"] [role="alert"]').innerText(), /locked/);

  for (const [answer, expected] of [
    [() => ({ status: 404 }), /setup page is closed/],
    [() => ({ status: 403 }), /setup page is closed/],
    [() => 'none', /does not answer/],
    [() => ({ json: { next: 'a-new-step' } }), /do not understand/],
  ]) {
    s.answers['GET /setup/state'] = answer;
    await page.reload();
    await at(page, 'trouble');
    assert.match(await page.locator('[data-view="trouble"] [role="alert"]').innerText(), expected);
  }
  await check(page, 'trouble');
  delete s.answers['GET /setup/state'];
  s.unlocked = true;
  await page.getByRole('button', { name: 'Try again' }).click();
  await at(page, 'address');
  await context.close();
});

test('Copy works on a home address without a clipboard, and says when it cannot copy', async () => {
  const state = { address: `https://${NAME}`, proxy: '192.168.1.5' };
  const { context, page } = await open({
    state,
    // An http address on the home network has no navigator.clipboard.
    before: (p) => p.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.addEventListener('copy', () => { window.__copied = document.activeElement.value; });
    }),
  });
  await at(page, 'github');
  const said = page.locator('[data-view="github"] .copy-said');
  await page.getByRole('button', { name: 'Copy the callback address' }).click();
  await until(async () => assert.equal(await said.innerText(), 'Copied.'));
  assert.equal(await page.evaluate(() => window.__copied), `https://${NAME}/signin-github`);
  await page.evaluate(() => { document.execCommand = () => false; });
  await page.getByRole('button', { name: 'Copy the home address' }).click();
  await until(async () => assert.match(await said.innerText(), /The text is selected/));
  assert.equal(await page.evaluate(() => getSelection().toString()), `https://${NAME}/`);
  await context.close();
});
