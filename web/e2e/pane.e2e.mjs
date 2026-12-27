// Run: npm run e2e --prefix web. The work area next to the list on a wide screen shows the output of a finished recording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, faults } from './harness.mjs';

const at = '2026-12-01T10:05:00Z';
const RECORDS = [
  { id: 'd1', title: 'Weekly sync', state: 'Done', uploadedAt: at },
  { id: 'd2', title: 'Budget call', state: 'Done', uploadedAt: at },
  { id: 'q1', title: 'Waiting one', state: 'Queued', uploadedAt: at },
];
const HTML = {
  d1: '<h3>Decisions</h3><p>See <a href="https://example.org/plan">the plan</a> for the details of this long sentence.</p><table><tr><td>cell</td><td>b</td></tr></table>',
  d2: '<h3>Budget</h3>',
};

// open=none: the tests below start with an empty work area. The tests of the one that opens by itself pass their own address.
const open = async (viewport, options = {}, search = '?open=none', records = RECORDS) => {
  const context = await browser.newContext({ viewport, ...options });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => route.fulfill({ json: records }));
  // The work area mounts the recording view: it reads the one recording too.
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: { ...records.find((r) => route.request().url().endsWith('/' + r.id)), attendees: [], tags: [], locales: 'en-US', artifacts: { raw: true, corrected: true, output: true } } }));
  await page.route('**/api/recordings/*/output-view', async (route) => {
    const id = route.request().url().split('/').at(-2);
    if (id === 'd1' && globalThis.slowD1) await sleep(600);
    await route.fulfill({ body: HTML[id], contentType: 'text/html' });
  });
  await page.goto(`${base}/${search}`);
  await page.locator('#recordings li').first().waitFor();
  return { context, page };
};

test('a click shows the output, marks the row and keeps the choice in the URL across a reload', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  assert.match(await page.locator('.pane-empty').innerText(), /Pick a finished recording/);
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody h3').waitFor();
  assert.equal(await page.locator('#paneBody td').first().innerText(), 'cell');
  assert.equal(await page.locator('#paneTitle').innerText(), 'Weekly sync');
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(new URL(page.url()).searchParams.get('open'), 'd1');
  assert.equal(await page.locator('a.row[aria-current=true]').count(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'paneTitle');
  await page.reload();
  await page.locator('#paneBody h3').waitFor();
  await context.close();
});

test('Ctrl click opens the recording page in a new tab and a Queued row opens in the work area', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: /Weekly sync/ }).click({ modifiers: ['Control'] });
  assert.match((await popup).url(), /recording\.html\?id=d1/);
  assert.equal(await page.locator('#paneTitle').innerText(), '');
  await page.getByRole('link', { name: /Waiting one/ }).click(); // #451: every state opens in the work area
  await page.waitForFunction(() => document.getElementById('paneTitle').textContent === 'Waiting one');
  assert.equal(new URL(page.url()).pathname, '/');
  await context.close();
});

test('two fast clicks show the second output', async () => {
  globalThis.slowD1 = true;
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.getByRole('link', { name: /Budget call/ }).click();
  await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
  await sleep(900);
  assert.equal(await page.locator('#paneBody h3').innerText(), 'Budget');
  globalThis.slowD1 = false;
  await context.close();
});

test('Escape empties the pane and focuses the row', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody h3').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#paneBody').innerText(), '');
  assert.equal(new URL(page.url()).searchParams.get('open'), 'none');
  assert.match(await page.evaluate(() => document.activeElement.textContent), /Weekly sync/);
  await context.close();
});

test('at 1000 px a click opens the recording page and there is no pane', async () => {
  const { context, page } = await open({ width: 1000, height: 900 });
  assert.equal(await page.locator('#pane').isVisible(), false);
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.waitForURL(/recording\.html\?id=d1/);
  await context.close();
});

test('a table cell and a link in the pane read as plain text', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody td').first().waitFor();
  const look = await page.evaluate(() => {
    const style = (e) => getComputedStyle(e);
    const p = document.querySelector('#paneBody .output-text p');
    const [td, td2] = document.querySelectorAll('#paneBody .output-text td');
    const a = document.querySelector('#paneBody .output-text a');
    return { p: style(p).fontFamily, td: style(td).fontFamily, space: style(td).whiteSpace, color: style(p).color, td2color: style(td2).color, size: style(p).fontSize, tdsize: style(td).fontSize, link: style(a).display };
  });
  assert.equal(look.td, look.p);
  assert.equal(look.space, 'normal');
  assert.equal(look.td2color, look.color);
  assert.equal(look.tdsize, look.size);
  assert.equal(look.link, 'inline');
  await context.close();
});

test('at 1440x900 the page does not scroll; the list and the work area scroll on their own; the side is narrow', async () => {
  for (let i = 0; i < 30; i++) RECORDS.push({ id: `x${i}`, title: `Invented ${i}`, state: 'Done', uploadedAt: at });
  HTML.d1 = '<h3>Long</h3>' + '<p>A long invented sentence for the work area.</p>'.repeat(80);
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody h3').waitFor();
  const m = await page.evaluate(() => {
    const se = document.scrollingElement, list = document.querySelector('.home-list'), pane = document.getElementById('pane');
    const text = document.querySelector('#paneBody .output-text'), side = document.querySelector('#paneBody .read-side');
    list.scrollTop = 50; pane.scrollTop = 50;
    return { page: se.scrollHeight - se.clientHeight, list: [list.scrollHeight > list.clientHeight, list.scrollTop], pane: [pane.scrollHeight > pane.clientHeight, pane.scrollTop], text: text.getBoundingClientRect().width, side: side && getComputedStyle(side).display !== 'none' ? side.getBoundingClientRect().width : 0 };
  });
  assert.equal(m.page, 0);
  assert.deepEqual(m.list, [true, 50]);
  assert.deepEqual(m.pane, [true, 50]);
  assert.ok(m.side <= 240 && m.text > m.side, JSON.stringify(m));
  const shot = (name, full) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: full });
  await page.evaluate(() => { document.querySelector('.home-list').scrollTop = 0; document.getElementById('pane').scrollTop = 0; });
  await shot('work-1440');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await shot('work-1920');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/recording.html?id=d1`);
  await page.locator('.output-text h3').waitFor();
  const w = await page.evaluate(() => { const t = document.querySelector('.output-text').getBoundingClientRect(), d = document.querySelector('.read-side').getBoundingClientRect(); return { sideLeft: d.left, textRight: t.right, side: d.width, top: Math.abs(d.top - t.top) }; });
  assert.ok(w.sideLeft >= w.textRight && w.side <= 240 && w.top < 200, JSON.stringify(w));
  await shot('recording-1440');
  await context.close();
});

// #560: every API answer of the recording takes 300 ms. Each animation frame after the click is sampled.
async function watchSelection(page, name) {
  await page.evaluate(() => {
    window.__frames = [];
    const shown = (s) => !!document.querySelector('#paneBody ' + s)?.checkVisibility();
    const sample = () => {
      const view = document.querySelector('#paneBody .rec-view');
      window.__frames.push({
        form: shown('#form'), emptyStatus: shown('#pipeline') && !document.querySelector('#paneBody #state').textContent,
        status: shown('#pipeline'), waiting: !!view?.classList.contains('loading'),
        placeholder: view ? getComputedStyle(view, '::after').opacity === '1' : false,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await page.getByRole('link', { name }).click();
}
const slow = (page) => page.route(/\/api\/recordings\/d[12](\/output-view)?$/, async (route) => { await sleep(300); await route.fallback(); });

test('selecting another recording never shows the empty details form or status card', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await slow(page);
  await page.getByRole('link', { name: /Weekly sync/ }).click();
  await page.locator('#paneBody .output-text h3').first().waitFor();
  await watchSelection(page, /Budget call/);
  await sleep(250);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/selection-wait.png` });
  await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
  await sleep(100);
  const frames = await page.evaluate(() => window.__frames);
  assert.ok(frames.some((f) => f.waiting && f.placeholder), 'the placeholder showed during the wait');
  assert.deepEqual(frames.filter((f) => f.form || f.emptyStatus || (f.waiting && f.status)), []);
  console.log(`frames sampled: ${frames.length}, while loading: ${frames.filter((f) => f.waiting).length}, with form or empty status: 0`);
  await context.close();
});

test('a failed load in the work area shows its message and no empty parts', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  await page.route(/\/api\/recordings\/d2$/, async (route) => { await sleep(300); await route.fulfill({ status: 500, json: {} }); });
  await watchSelection(page, /Budget call/);
  await page.locator('#paneBody .load-fail', { hasText: 'The recording did not load.' }).waitFor();
  await sleep(100);
  assert.deepEqual(await page.evaluate(() => window.__frames.filter((f) => f.form || f.status)), []);
  await context.close();
});

// The first answer fails; the live push brings a later one.
for (const [how, fail, message] of [
  ['an HTTP 500', (route) => route.fulfill({ status: 500, json: {} }), 'The recording did not load.'],
  ['a rejected request', (route) => route.abort(), 'No connection.'],
]) {
  test(`a later answer after ${how} shows the form and the text and clears the message`, async () => {
    const { context, page } = await open({ width: 1440, height: 900 });
    let live, failing = true;
    await page.routeWebSocket('**/api/live', (ws) => { live = ws; });
    await page.route(/\/api\/recordings\/d2$/, (route) => (failing ? fail(route) : route.fallback()));
    await page.reload(); // the socket route applies to new connections
    await page.getByRole('link', { name: /Budget call/ }).click();
    const status = page.locator('#paneBody .load-fail');
    await status.filter({ hasText: message }).waitFor();
    assert.equal(await page.locator('#paneBody #form').isVisible(), false);
    failing = false;
    live.send(JSON.stringify({ type: 'state', id: 'd2' }));
    await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
    await page.locator('#paneBody').getByRole('tab', { name: 'Details' }).click();
    assert.equal(await page.locator('#paneBody #form').isVisible(), true);
    assert.equal(await page.locator('#paneBody #pipeline').isVisible(), false); // finished: no status card
    assert.equal(await page.locator('#paneBody #title').isEnabled(), true);
    assert.equal(await page.locator('#paneBody #save').isEnabled(), true);
    assert.equal(await status.count(), 0);
    await context.close();
  });
}

// #630: the work area opens by itself after the first load of the list.
const waiting = () => [
  { id: 'd1', title: 'Weekly sync', state: 'Done', uploadedAt: '2026-12-02T10:05:00Z' },
  { id: 'd2', title: 'Budget call', state: 'Done', uploadedAt: at },
  { id: 'q1', title: 'Waiting one', state: 'Queued', uploadedAt: '2026-12-03T10:05:00Z' },
];
const openId = (page) => new URL(page.url()).searchParams.get('open');
const paneTitle = (page) => page.locator('#paneTitle').innerText();
// Sends a live message for an id the list does not know: the page reads the whole list again.
const liveList = async (page) => {
  let live;
  await page.routeWebSocket('**/api/live', (ws) => { live = ws; });
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  return async (records, id) => {
    records.push({ id, title: `New ${id}`, state: 'AwaitingSpeakers', uploadedAt: '2026-12-20T10:05:00Z' });
    live.send(JSON.stringify({ type: 'state', id }));
    await page.locator('#recordings li', { hasText: `New ${id}` }).waitFor();
    await sleep(200);
  };
};

test('the newest finished recording opens by itself without focus, and a live update does not replace it', async () => {
  const records = waiting();
  const { context, page } = await open({ width: 1440, height: 900 }, {}, '', records);
  await page.locator('#paneBody h3').waitFor();
  assert.equal(await paneTitle(page), 'Weekly sync');
  assert.equal(openId(page), 'd1');
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
  const update = await liveList(page);
  await page.locator('#paneBody h3').waitFor();
  await update(records, 'n1');
  assert.equal(await paneTitle(page), 'Weekly sync');
  assert.equal(openId(page), 'd1');
  await context.close();
});

test('Escape keeps the work area empty over a new list and a page reload, until the owner chooses', async () => {
  const records = waiting();
  const { context, page } = await open({ width: 1440, height: 900 }, {}, '', records);
  const update = await liveList(page);
  await page.locator('#paneBody h3').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  await update(records, 'n1');
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  await page.reload();
  await page.locator('#recordings li').first().waitFor();
  await sleep(300);
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  await page.getByRole('link', { name: /Budget call/ }).click();
  await page.locator('#paneBody h3').waitFor();
  assert.equal(openId(page), 'd2');
  await context.close();
});

test('?open= wins, and a recording that is gone gives way to the next thing', async () => {
  for (const [search, title] of [['?open=d2', 'Budget call'], ['?open=gone', 'Weekly sync']]) {
    const { context, page } = await open({ width: 1440, height: 900 }, {}, search, waiting());
    await page.waitForFunction((t) => document.getElementById('paneTitle').textContent === t, title);
    await context.close();
  }
});

test('at 390 px nothing opens by itself', async () => {
  const { context, page } = await open({ width: 390, height: 844 }, {}, '', waiting());
  await sleep(500);
  assert.equal(await page.locator('#pane[data-open]').count(), 0);
  assert.equal(openId(page), null);
  assert.equal(new URL(page.url()).pathname, '/');
  await context.close();
});

test('proof pictures of the home page right after the load', { skip: !process.env.E2E_SHOTS }, async () => {
  HTML.d1 = '<h3>Summary</h3><p>The team agreed to move the release to January.</p><h3>Decisions</h3><p>Mara writes the plan.</p>';
  for (const [name, width, height] of [['home-1440', 1440, 900], ['home-390', 390, 844]]) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page } = await open({ width, height }, { colorScheme }, '', waiting());
      if (width === 1440) await page.locator('#paneBody h3').first().waitFor();
      await sleep(1500);
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${colorScheme}.png` });
      await context.close();
    }
  }
});

const zoomedIn = async (viewport = { width: 1440, height: 900 }, options = {}, id = 'd2') => {
  const opened = await open(viewport, options);
  await opened.page.goto(`${base}/recording.html?id=${id}`);
  await opened.page.locator('#recording h3').waitFor();
  return opened;
};
const way = (page) => page.getByRole('link', { name: 'Back to the list' });
const headerLink = (page) => page.locator('.top a.backlink');
const openInList = (page) => page.evaluate(() => new URLSearchParams(location.search).get('open'));

test('zoom in and out keeps the recording, the button has one place and Back does not loop', async () => {
  const { context, page } = await open({ width: 1440, height: 900 }, {}, '?open=none');
  await page.getByRole('link', { name: /Budget call/ }).click();
  await page.locator('#paneBody h3').waitFor();
  const zoomIn = await page.locator('#paneOpen').boundingBox();
  await page.locator('#paneOpen').click();
  await page.waitForURL(`${base}/recording.html?id=d2`);
  await page.locator('#recording h3').waitFor();
  assert.equal(await way(page).getAttribute('title'), 'Back to the list');
  assert.equal(await headerLink(page).isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'a mouse press moves no focus');
  const [zoomOut, row] = [await way(page).boundingBox(), await page.locator('body > .title-row').boundingBox()];
  assert.equal(zoomOut.x + zoomOut.width, row.x + row.width, 'at the right end of the title row');
  assert.equal(zoomOut.width, zoomIn.width);
  await way(page).click();
  await page.waitForURL(`${base}/?open=d2`);
  await page.locator('#paneBody h3').waitFor();
  assert.equal(await page.locator('#paneTitle').innerText(), 'Budget call');
  await page.goBack();
  await page.waitForURL(`${base}/recording.html?id=d2`);
  await page.goBack();
  await page.waitForURL(`${base}/?open=d2`);
  await context.close();
});

test('the keyboard zooms in, zooms out and leaves with Escape, and the focus stays at the button', async () => {
  const { context, page } = await open({ width: 1440, height: 900 }, {}, '');
  await page.locator('#paneBody h3').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'a plain load takes no focus');
  await page.getByRole('link', { name: /Budget call/ }).click();
  await page.locator('#paneBody h3', { hasText: 'Budget' }).waitFor();
  await page.locator('#paneOpen').press('Enter');
  await page.waitForURL(`${base}/recording.html?id=d2`);
  await page.waitForFunction(() => document.activeElement.id === 'zoomOut');
  await page.keyboard.press('Enter');
  await page.waitForURL(`${base}/?open=d2`);
  await page.waitForFunction(() => document.activeElement.id === 'paneOpen');
  await page.keyboard.press('Enter');
  await page.locator('#recording h3').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForURL(`${base}/?open=d2`);
  await page.waitForFunction(() => document.activeElement.id === 'paneOpen');
  await context.close();
});

test('Escape in a field, a question, a menu, a dialog or a playing clip stays on the recording', async () => {
  const { context, page } = await zoomedIn();
  const stays = async (what) => {
    await sleep(300);
    assert.equal(new URL(page.url()).pathname, '/recording.html', what);
  };
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input id="probe"><dialog id="box"><button>x</button></dialog><button class="play" data-on="1">p</button><div class="asking"><button id="keep">Keep</button></div>'));
  await page.locator('#probe').press('Escape');
  await stays('field');
  await page.locator('#keep').press('Escape');
  await stays('question');
  await page.locator('#keep').evaluate((e) => e.blur());
  await page.keyboard.press('Escape');
  await stays('clip');
  await page.locator('button.play').evaluate((e) => e.remove());
  await page.locator('details.profile > summary').click();
  await page.keyboard.press('Escape');
  await stays('menu');
  assert.equal(await page.locator('details.profile[open]').count(), 0);
  await page.evaluate(() => document.getElementById('box').showModal());
  await page.keyboard.press('Escape');
  await stays('dialog');
  await page.keyboard.press('Escape');
  await page.waitForURL(`${base}/?open=d2`);
  await context.close();
});

test('an upload that became a recording leads back to that recording, without an id in the address', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  const localId = await page.evaluate(async () => {
    const outbox = await import('/lib/outbox.js');
    const added = await outbox.addToOutbox(new File([new Uint8Array(4096)], 'One.m4a', { type: 'audio/mp4' }));
    await outbox.markUploaded(added, 'd2');
    return added;
  });
  await page.goto(`${base}/recording.html?local=${localId}`);
  await page.locator('#recording h3').waitFor();
  assert.equal(await way(page).getAttribute('href'), '/?open=d2');
  await way(page).click();
  await page.waitForURL(`${base}/?open=d2`);
  await context.close();
});

test('with a typed value that is not saved the way back and Escape ask first', async () => {
  const { context, page } = await zoomedIn();
  await page.getByRole('tab', { name: /Details/ }).click();
  await page.locator('#title').fill('Typed');
  const asked = [];
  let answer = false;
  page.on('dialog', (d) => { asked.push(d.type()); return answer ? d.accept() : d.dismiss(); });
  await way(page).click();
  await page.locator('#title').evaluate((e) => e.blur());
  await page.keyboard.press('Escape');
  await sleep(300);
  assert.deepEqual(asked, ['confirm', 'confirm']);
  assert.equal(await page.locator('#title').inputValue(), 'Typed');
  answer = true;
  await way(page).click();
  await page.waitForURL(`${base}/?open=d2`);
  assert.deepEqual(asked, ['confirm', 'confirm', 'confirm']);
  await context.close();
});

test('a recording that never answers or is gone still has its way back, and no access keeps the link of the header', async () => {
  const { context, page } = await open({ width: 1440, height: 900 });
  for (const answer of [() => {}, (route) => route.fulfill({ status: 404 })]) {
    await page.route('**/api/recordings/d2', answer);
    await page.goto(`${base}/recording.html?id=d2`);
    await way(page).waitFor();
    assert.equal(await way(page).getAttribute('href'), '/?open=d2');
  }
  await page.route('**/.auth/me', (route) => route.fulfill({ status: 403 }));
  await page.goto(`${base}/recording.html?id=d2`);
  await page.getByText('This account has no access.').waitFor();
  assert.equal(await way(page).isVisible(), false);
  assert.equal(await headerLink(page).isVisible(), true);
  await context.close();
});

test('below 1024 px the header has the way back: tonal from 700 px, an arrow on a phone', async () => {
  for (const width of [390, 768, 1024]) {
    const { context, page } = await zoomedIn({ width, height: 900 });
    assert.equal(await way(page).isVisible(), width >= 1024, `${width}: the button`);
    assert.equal(await headerLink(page).isVisible(), width < 1024, `${width}: the header link`);
    for (const path of ['/settings.html', '/add.html?local=none', ...(width < 1024 ? ['/recording.html?id=d2'] : [])]) {
      await page.goto(base + path);
      await headerLink(page).waitFor();
      const look = await headerLink(page).evaluate((e) => [getComputedStyle(e).backgroundColor === 'rgba(0, 0, 0, 0)', e.getBoundingClientRect().height]);
      assert.deepEqual(look, [width < 700, 44], `${width} ${path}`);
    }
    if (width < 1024) {
      await page.keyboard.press('Escape');
      await sleep(300);
      assert.equal(new URL(page.url()).pathname, '/recording.html', 'no Escape without the button');
    }
    await context.close();
  }
});

test('the way back has no serious axe fault in light and dark', async () => {
  for (const colorScheme of ['light', 'dark']) {
    for (const width of [768, 1440]) {
      const { context, page } = await zoomedIn({ width, height: 900 }, { colorScheme, reducedMotion: 'reduce' });
      assert.deepEqual(await faults(page), [], `${width} ${colorScheme}`);
      await context.close();
    }
  }
});

test('proof shots of the way back', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const width of [390, 768, 1440]) {
    for (const colorScheme of ['light', 'dark']) {
      const { context, page } = await zoomedIn({ width, height: 800 }, { colorScheme, reducedMotion: 'reduce', serviceWorkers: 'block' });
      await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 }));
      for (const [name, path] of [['recording', '/recording.html?id=d2'], ['settings', '/settings.html']]) {
        await page.goto(base + path);
        await page.locator(name === 'recording' ? '#recording h3' : '#settings h1').waitFor();
        await sleep(700);
        await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${width}-${colorScheme}.png` });
      }
      await context.close();
    }
  }
});
