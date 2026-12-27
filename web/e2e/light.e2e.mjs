// Run: node web/e2e/light.e2e.mjs. The one fairy of a page: one pair of canvases, her seats, and when she draws.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, holds } from './harness.mjs';

const SAMPLE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>
  body { margin: 0; min-height: 2000px } .seat { position: absolute; width: 40px; height: 40px } header { height: 40px }
  #a { left: 100px; top: 200px } #b { left: 500px; top: 300px } #flow { padding-top: 400px } #c { display: block; width: 40px; height: 40px; margin-left: 300px }
</style></head><body><header class="top" style="position:static"><span data-home data-perch style="display:block;width:28px;height:28px"></span></header>
<span class="seat" id="a" data-perch></span><span class="seat" id="b" data-perch></span><div id="flow"><span id="c" data-perch></span></div></body></html>`;

/** A sample page with her on it. Every requestAnimationFrame of the page is counted. */
async function open({ reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width: 900, height: 700 }, reducedMotion });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__frames = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => { window.__frames++; return raf(cb); };
  });
  await page.route('**/sample.html', (route) => route.fulfill({ body: SAMPLE, contentType: 'text/html' }));
  await page.goto(`${base}/sample.html`);
  await page.evaluate(async () => { window.light = await import('/lib/light.js'); });
  return { context, page };
}
const rest = (page) => page.waitForFunction(() => window.light.state().resting, null, { timeout: 15_000 });
/** Is her core over the seat: near its middle, between one of her sizes above its bottom edge and the edge? */
const onSeat = (page, id) => page.evaluate((id) => {
  const r = document.getElementById(id).getBoundingClientRect(), s = window.light.state();
  return s.shown && s.seat?.id === id && Math.abs(s.x - (r.left + r.width / 2)) < 0.4 * s.size && s.y < r.bottom && s.y > r.bottom - s.size;
}, id);
const frames = (page, n) => page.evaluate((n) => new Promise((done) => {
  const next = (left) => (left ? requestAnimationFrame(() => next(left - 1)) : done());
  next(n);
}), n);

test('20 quick calls give one fairy and the last seat wins; a removed seat sends her home', async () => {
  const { context, page } = await open();
  await page.evaluate(() => { for (let i = 0; i < 20; i++) window.light.seat(document.getElementById(i % 2 ? 'b' : 'a'), 'ask'); });
  await rest(page);
  assert.equal(await page.locator('canvas.light-body').count(), 1);
  assert.equal(await page.locator('canvas.light-glow').count(), 1);
  assert.equal(await page.locator('canvas[aria-hidden="true"]').count(), 2);
  assert.equal(await onSeat(page, 'b'), true);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.light-body')).pointerEvents), 'none');
  await page.evaluate(() => document.getElementById('b').remove());
  await rest(page);
  assert.deepEqual(await page.evaluate(() => [window.light.state().seat.hasAttribute('data-home'), window.light.state().mood]), [true, 'rest']);
  await context.close();
});

test('she keeps to her seat on a scroll and on an inserted row, within 3 frames, and hides when it is out of sight', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.light.seat(document.getElementById('c'), 'ask'));
  await rest(page);
  await page.evaluate(() => scrollTo(0, 150));
  await frames(page, 3);
  assert.equal(await onSeat(page, 'c'), true, 'after a scroll');
  await page.evaluate(() => {
    const row = document.createElement('p');
    row.style.height = '80px';
    document.getElementById('flow').prepend(row);
  });
  await frames(page, 3);
  assert.equal(await onSeat(page, 'c'), true, 'after an inserted row');
  await page.evaluate(() => scrollTo(0, 1200));
  await frames(page, 3);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.light-body')).visibility), 'hidden');
  await page.evaluate(() => scrollTo(0, 0));
  await frames(page, 3);
  assert.equal(await onSeat(page, 'c'), true, 'back in sight');
  await context.close();
});

test('she dims behind an open dialog', async () => {
  const { context, page } = await open();
  const opacity = () => page.evaluate(() => getComputedStyle(document.querySelector('.light-body')).opacity);
  await page.evaluate(() => { const d = document.body.appendChild(document.createElement('dialog')); d.show(); });
  await frames(page, 2);
  assert.equal(await opacity(), '0.3');
  await page.evaluate(() => document.querySelector('dialog').remove());
  await frames(page, 2);
  assert.equal(await opacity(), '1');
  await context.close();
});

test('she is not seen under an open dialog that covers her seat', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.light.seat(document.getElementById('a'), 'ask'));
  await rest(page);
  await page.evaluate(() => {
    const d = document.body.appendChild(document.createElement('dialog'));
    d.style.cssText = 'position:fixed;left:60px;top:160px;width:200px;height:120px;margin:0';
    d.show();
  });
  await frames(page, 2);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.light-body')).opacity), '0');
  await context.close();
});

test('a moment keeps her; done goes back to rest by itself', async () => {
  const { context, page } = await open();
  await page.evaluate(() => {
    window.light.moment(document.getElementById('a'), 'done', 1500);
    window.light.seat(document.getElementById('b'), 'ask');
  });
  await sleep(500);
  assert.deepEqual(await page.evaluate(() => [window.light.state().seat.id, window.light.state().mood]), ['a', 'done']);
  await page.waitForFunction(() => window.light.state().seat.id === 'b', null, { timeout: 5000 });
  await page.evaluate(() => window.light.seat(document.getElementById('a'), 'done'));
  await page.waitForFunction(() => window.light.state().mood === 'rest', null, { timeout: 7000 });
  await context.close();
});

test('a moment still ends when her seat is removed earlier in the same turn, and a later call waits for it', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.light.seat(document.getElementById('a'), 'ask'));
  await rest(page);
  await page.evaluate(() => {
    document.getElementById('a').remove();
    window.light.moment(document.getElementById('b'), 'done', 1500);
    window.light.seat(document.getElementById('c'), 'ask');
  });
  await sleep(500);
  assert.deepEqual(await page.evaluate(() => [window.light.state().seat.id, window.light.state().mood]), ['b', 'done']);
  await page.waitForFunction(() => window.light.state().seat.id === 'c' && window.light.state().mood === 'ask', null, { timeout: 5000 });
  await context.close();
});

const drawing = (page) => page.evaluate(() => document.querySelector('.light-body').toDataURL());

test('a voice moves her in mood listen only, and the loop stops after it ends', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.light.seat(document.getElementById('b'), 'listen'));
  await rest(page);
  const before = await drawing(page);
  assert.equal(await page.evaluate(() => {
    window.light.hear(1);
    window.__voice = setInterval(() => window.light.hear(1), 50);
    return window.light.state().resting;
  }), false, 'the voice wakes her');
  await sleep(500);
  assert.notEqual(await drawing(page), before, 'she moves to the voice');
  await page.evaluate(() => clearInterval(window.__voice));
  await rest(page);
  await page.evaluate(() => {
    window.__voice = setInterval(() => window.light.hear(1), 50);
    window.light.seat(document.getElementById('b'), 'rest');
  });
  await rest(page); // the voice goes on, but she does not move to it in another mood
  await context.close();
});

test('act() plays a gesture and she comes back to rest', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.light.seat(document.getElementById('b')));
  await rest(page);
  const before = await drawing(page);
  assert.equal(await page.evaluate(() => { window.light.act('nod'); return window.light.state().resting; }), false);
  await sleep(250);
  assert.notEqual(await drawing(page), before, 'she moves');
  await rest(page);
  assert.equal(await onSeat(page, 'b'), true);
  await context.close();
});

test('a removed seat that was out of view still gives her the light of rest', async () => {
  const { context, page } = await open();
  await page.evaluate(() => {
    document.getElementById('b').style.display = 'none';
    window.light.seat(document.getElementById('b'), 'trouble');
  });
  await rest(page);
  const before = await page.evaluate(() => {
    const n = window.light.state().frames;
    document.getElementById('b').remove();
    return n;
  });
  await frames(page, 3);
  assert.ok(await page.evaluate(() => window.light.state().frames) > before, 'she draws the change of mood');
  assert.equal(await page.evaluate(() => window.light.state().mood), 'rest');
  await context.close();
});

test('a hidden tab stops the frames', async () => {
  const { context, page } = await open();
  await page.evaluate(() => window.light.seat(document.getElementById('b'), 'ask'));
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const before = await page.evaluate(() => window.light.state().frames);
  await sleep(700);
  assert.equal(await page.evaluate(() => window.light.state().frames), before);
  await page.evaluate(() => { delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction((n) => window.light.state().frames > n, before);
  await context.close();
});

test('at rest for 20 s the frame loop is stopped at least 70% of the time', async () => {
  const { context, page } = await open();
  await rest(page);
  const share = await page.evaluate(() => new Promise((done) => {
    let stopped = 0, all = 0;
    const timer = setInterval(() => {
      all++;
      if (window.light.state().resting) stopped++;
      if (all === 400) { clearInterval(timer); done(stopped / all); }
    }, 50);
  }));
  console.log(`stopped ${(share * 100).toFixed(0)}% of 20 s`);
  assert.ok(share >= 0.7, `stopped ${share}`);
  await context.close();
});

test('reduced motion: no frame after the first drawing, and the mood is right', async () => {
  const { context, page } = await open({ reducedMotion: 'reduce' });
  const counted = () => page.evaluate(() => [window.light.state().frames, window.__frames]);
  assert.deepEqual(await counted(), [0, 0]);
  await page.evaluate(() => { window.light.seat(document.getElementById('b'), 'trouble'); window.light.act('nod'); window.light.hear(1); });
  await sleep(800);
  assert.equal(await onSeat(page, 'b'), true, 'she stands at the new seat at once');
  assert.equal(await page.evaluate(() => window.light.state().mood), 'trouble');
  assert.deepEqual(await counted(), [0, 0]);
  const ink = await page.evaluate(() => document.querySelector('.light-body').toDataURL() !== Object.assign(document.createElement('canvas'), { width: document.querySelector('.light-body').width, height: document.querySelector('.light-body').height }).toDataURL());
  assert.equal(ink, true, 'she is drawn');
  await page.evaluate(() => window.light.seat(document.getElementById('b'), 'trouble', { size: 60 }));
  assert.equal(await page.evaluate(() => window.light.state().size), 60, 'a new size is drawn');
  assert.deepEqual(await counted(), [0, 0]);
  await context.close();
});

test('every page with one seat: she loads after the first paint and sits at it: the wordmark, or the block of the add page without files', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Done', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  await withRow(page);
  // Connections is not in the list: there she sits at a connection that needs you (settings.e2e.mjs).
  for (const path of ['/', '/add.html', '/settings.html#tags', '/users.html', '/recording.html?id=r1']) {
    await page.goto(base + path);
    await page.locator('canvas.light-body').waitFor({ state: 'visible' });
    const [block, seat] = path === '/add.html' ? ['.add-none', '.add-none [data-perch]'] : ['.brand', '.brand [data-home]'];
    if (path === '/add.html') await holds(page, async () => { const s = (await import('/lib/light.js')).state(), r = document.querySelector('.add-none [data-perch]').getBoundingClientRect(); return Math.abs(s.x - (r.left + r.width / 2)) < 12; });
    const found = await page.evaluate(async ([block, seat]) => {
      const light = await import('/lib/light.js'), painted = performance.getEntriesByName('first-paint')[0].startTime;
      const early = performance.getEntriesByType('resource').filter((e) => /\/lib\/light(-body|-flight|-moods|-wing)?\.js/.test(e.name) && e.startTime < painted);
      const r = document.querySelector(seat).getBoundingClientRect(), s = light.state();
      return { early: early.length, seated: s.seat?.closest(block) != null, mood: s.mood, off: Math.abs(s.x - (r.left + r.width / 2)) };
    }, [block, seat]);
    assert.deepEqual({ ...found, off: found.off < 12 }, { early: 0, seated: true, mood: 'rest', off: true }, path);
    assert.equal(await page.locator('canvas.light-body').count(), 1, path);
  }
  await context.close();
});

const SPARK = /\/lib\/light(-body|-flight|-moods|-wing)?\.js$/;

/** A page whose first paint is reported only when the test calls window.__paint(). sparks: the requests for her modules. */
async function unpainted({ signedIn = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage(), sparks = [];
  page.on('request', (request) => { if (SPARK.test(request.url())) sparks.push(new URL(request.url()).pathname); });
  await page.addInitScript(() => {
    const Real = window.PerformanceObserver, held = [];
    window.__paint = () => held.splice(0).forEach((observe) => observe());
    window.PerformanceObserver = class extends Real {
      observe(options) {
        if (options.type === 'paint') held.push(() => super.observe(options));
        else super.observe(options);
      }
    };
  });
  if (signedIn) await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  sparks.length = 0;
  return { context, page, sparks };
}

test('until the first paint is there, no page requests a module of Spark; then she comes to the last seat', async () => {
  const { context, page, sparks } = await unpainted();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Done', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  await withRow(page);
  for (const path of ['/', '/add.html', '/settings.html#tags', '/users.html', '/recording.html?id=r1']) {
    sparks.length = 0;
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await sleep(500);
    assert.deepEqual(sparks, [], path);
    await page.evaluate(() => window.__paint());
    await page.locator('canvas.light-body').waitFor({ state: 'visible' });
    if (path === '/add.html') await holds(page, async () => (await import('/lib/light.js')).state().seat?.closest('.add-none') != null);
  }
  await context.close();
});

test('until the first paint is there, the sign-in view works and requests no module of Spark', async () => {
  const { context, page, sparks } = await unpainted({ signedIn: false });
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  await page.locator('#signin .gate-button').waitFor({ state: 'visible' });
  await sleep(500);
  assert.deepEqual(sparks, []);
  await page.evaluate(() => window.__paint());
  await page.locator('canvas.gate-fairy').waitFor({ state: 'attached' });
  await context.close();
});

test('when her module is refused, the add page still takes a file', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/lib/light.js', (route) => route.abort());
  const refused = page.waitForEvent('requestfailed', (request) => SPARK.test(request.url()));
  await page.goto(`${base}/add.html`);
  await refused;
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.add-none button').click();
  await (await chooser).setFiles({ name: 'sync.m4a', mimeType: 'audio/mp4', buffer: Buffer.alloc(64) });
  await page.locator('.sheet-row').waitFor({ state: 'visible' });
  assert.equal(await page.locator('canvas.light-body').count(), 0);
  await context.close();
});

test('when her modules are refused, the sign-in view ends its show and keeps the button', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.route('**/lib/light-flight.js', (route) => route.abort());
  await page.goto(`${base}/`);
  await page.locator('#gate[data-show="done"]').waitFor();
  assert.equal(await page.locator('#signin .gate-button').isVisible(), true);
  assert.equal(await page.locator('canvas.gate-fairy').count(), 0);
  await context.close();
});

// A page load moves some parts itself, by its own timing. So each page first settles without her, and then she comes.
test('she moves nothing when she comes to a page', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/lib/light-boot.js', (route) => route.fulfill({ body: 'export const light = new Promise(() => {}); export const saved = () => {}; export const gateLight = () => light;', contentType: 'text/javascript' }));
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  const rects = () => page.evaluate(() => [...document.querySelectorAll('body *:not(canvas)')].map((e) => {
    const r = e.getBoundingClientRect();
    return `${e.tagName}#${e.id}.${e.getAttribute('class')} ${r.x},${r.y},${r.width},${r.height}`;
  }));
  for (const path of ['/', '/add.html', '/settings.html', '/users.html', '/recording.html?id=r1']) {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await sleep(1000);
    const before = await rects();
    await page.evaluate(async () => { await import('/lib/light.js'); });
    await page.locator('canvas.light-body').waitFor({ state: 'visible' });
    await sleep(300);
    assert.deepEqual(await rects(), before, path);
  }
  await context.close();
});

/** The box of what is drawn of her, and every text, field, link and button that it lies on. It runs in the page.
 *  area: the part of the window to read, [left, top, width, height]. Without it, the whole canvas. */
function look(area) {
  const c = document.querySelector('.light-body'), k = c.width / c.clientWidth;
  const [ax, ay, aw, ah] = area ? area.map((v) => Math.round(v * k)) : [0, 0, c.width, c.height];
  const data = c.getContext('2d').getImageData(ax, ay, aw, ah).data;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] <= 40) continue; // the faint edge of her light
    const x = (ax + (i >> 2) % aw) / k, y = (ay + Math.floor((i >> 2) / aw)) / k;
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  const hits = (r) => r.width > 1 && r.height > 1 && r.left < right && r.right > left && r.top < bottom && r.bottom > top;
  const seen = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !e.closest('.vh, .back-text');
  const on = [...document.querySelectorAll('input, select, textarea, button, summary, a, label')]
    .filter((e) => !e.matches('.brand') && seen(e) && hits(e.getBoundingClientRect())).map((e) => e.outerHTML.slice(0, 80));
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = texts.nextNode());) {
    // The wordmark is her seat: its line box reaches above the letters that she sits on.
    if (!node.data.trim() || node.parentElement.matches('.brand') || !seen(node.parentElement)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if ([...range.getClientRects()].some(hits)) on.push(node.data.trim());
  }
  return { drawn: right > left, inWindow: top >= 0 && right <= innerWidth, on, left, top, right, bottom: bottom + 1 / k }; // the lower edge of her last row
}
const covered = (page) => page.evaluate(look);

/** The top of the ink of the last letter of the wordmark. The text's box starts at the font's ascent, above the baseline. */
const letterTop = (page) => page.evaluate(() => {
  const brand = document.querySelector('.brand'), text = brand.firstChild, range = document.createRange();
  range.setStart(text, text.length - 1);
  range.setEnd(text, text.length);
  const g = document.createElement('canvas').getContext('2d');
  g.font = getComputedStyle(brand).font;
  const m = g.measureText(text.data.at(-1));
  return range.getBoundingClientRect().top + m.fontBoundingBoxAscent - m.actualBoundingBoxAscent;
});

// With no recordings she sits in the middle of the home page (empty.e2e.mjs). One processed row keeps her at the wordmark.
const withRow = (page) => page.route('**/api/recordings', (route) => route.fulfill({ json: [{ id: 'p1', title: 'Processed', state: 'Done', processedAt: '2026-12-02T10:00:00Z', uploadedAt: '2026-12-01T10:00:00Z' }] }));

const PAGES = ['/', '/recording.html?id=r1', '/settings.html', '/settings.html#tags', '/users.html', '/add.html'];
const TITLE = 'Weekly planning with the platform team and friends'; // two lines and more on a phone

async function openApp(options) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await withRow(page);
  // Done: no work runs and nothing is asked, so nothing takes her from the wordmark or the title.
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Done', title: TITLE, attendees: [], tags: [], locales: 'nl-NL' } }));
  const go = async (path) => {
    await page.goto(base + path, { waitUntil: 'networkidle' });
    await page.locator('canvas.light-body').waitFor({ state: 'visible' });
    await page.evaluate(async () => { window.light = await import('/lib/light.js'); });
  };
  return { context, page, go };
}

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`at ${width} she rests on no text, field or button`, async () => {
    const { context, page, go } = await openApp({ viewport: { width, height }, reducedMotion: 'reduce' });
    for (const path of PAGES) {
      await go(path);
      await sleep(500);
      const { bottom, left, top, right, ...found } = await covered(page);
      assert.deepEqual(found, { drawn: true, inWindow: true, on: [] }, path);
      if (width === 1440 && (path === '/' || path.startsWith('/recording'))) { // she sits on the last letter
        const contact = bottom - await letterTop(page);
        assert.ok(Math.abs(contact) <= 2, `${path}: ${contact} px into the last letter`);
      }
      assert.equal(await page.evaluate(() => window.light.state().frames), 0, `${path}: reduced motion`);
    }
    await context.close();
  });
}

test('on a phone she rests at the end of the page title, and leaves and comes back with it', async () => {
  const { context, page, go } = await openApp({ viewport: { width: 390, height: 500 } });
  const atTitle = () => window.light.state().shown && window.light.state().seat.closest('h1') !== null;
  await go('/recording.html?id=r1');
  await page.waitForFunction(atTitle);
  await page.evaluate(() => { document.querySelector('h1').textContent = 'Another title'; }); // the page writes it anew
  await page.waitForFunction(atTitle);
  assert.equal(await page.locator('h1 [data-home]').count(), 1);
  await page.evaluate(() => { document.body.style.minHeight = '2000px'; scrollTo(0, 600); });
  await page.waitForFunction(() => !window.light.state().shown);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction(atTitle);
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.waitForFunction(() => window.light.state().seat?.closest('.brand'));
  await context.close();
});

test('home, a finished recording, Settings and Users have no running animation 5 s after the load', async () => {
  const { context, page, go } = await openApp({ viewport: { width: 1440, height: 900 } });
  for (const path of ['/', '/recording.html?id=r1', '/settings.html', '/users.html']) {
    await go(path);
    await sleep(5000);
    const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').map((a) => a.animationName ?? a.transitionProperty));
    assert.deepEqual(running, [], path);
  }
  await context.close();
});

/* ---------------- her home at the name, and calm flights (#907) ---------------- */

/** Where she is from the last letter of the wordmark: across from its left edge, and down into the top of its ink. */
const atLetter = async (page) => {
  const top = await letterTop(page);
  const left = await page.evaluate(() => {
    const text = document.querySelector('.brand').firstChild, range = document.createRange();
    range.setStart(text, text.length - 1);
    range.setEnd(text, text.length);
    return range.getBoundingClientRect().left;
  });
  const { bottom } = await covered(page);
  return { across: await page.evaluate(() => window.light.state().x) - left, into: bottom - top };
};

test('at every width she rests on the last letter of the name, on home, a recording and Settings', async () => {
  const places = [];
  for (const width of [390, 768, 1024, 1440, 1920]) {
    const { context, page, go } = await openApp({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    for (const path of width < 700 ? ['/'] : ['/', '/recording.html?id=r1', '/settings.html#tags']) { // a phone shows the name on home only
      await go(path);
      await holds(page, () => window.light.state().seat?.closest('.brand') != null);
      await sleep(300);
      const found = await atLetter(page);
      places.push({ width, path, ...found });
      assert.ok(Math.abs(found.into) <= 2, `${width} ${path}: ${found.into} px into the last letter`);
    }
    await context.close();
  }
  const across = places.map((p) => p.across);
  assert.ok(Math.max(...across) - Math.min(...across) <= 2, JSON.stringify(places));
  assert.ok(across.every((x) => x > -4 && x < 16), `she is not over the letter: ${JSON.stringify(places)}`);
});

const WORKING = ['Queued', 'Transcribing', 'Writing', 'Correcting'];

/** The home page at 1440 with one finished recording and four that are worked on. Her place is noted after each frame of the page. */
async function openWorking(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.__path = [];
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((now) => {
      cb(now);
      const s = window.light?.state();
      if (!s?.shown) return;
      if (window.__path.at(-1)?.now === now) window.__path.pop();
      window.__path.push({ now, x: s.x, y: s.y });
    });
  });
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  const all = ['Done', ...WORKING].map((state, i) => ({ id: `w${i}`, title: `${state} recording`, state, uploadedAt: `2026-12-0${9 - i}T10:00:00Z` }));
  await page.routeWebSocket('**/api/live', () => {});
  await page.route('**/api/recordings', (route) => route.fulfill({ json: all }));
  await page.route('**/api/recordings/w*', async (route) => {
    await sleep(300); // a real answer takes a moment: the old seat is gone and the new one is not there yet
    const row = all.find((r) => route.request().url().endsWith(`/${r.id}`));
    return route.fulfill({ json: { ...row, attendees: [], tags: [], locales: 'nl-NL', artifacts: {} } });
  });
  await page.goto(`${base}/?open=none`, { waitUntil: 'networkidle' });
  await page.locator('canvas.light-body').waitFor({ state: 'visible' });
  await page.evaluate(async () => { window.light = await import('/lib/light.js'); });
  await rest(page);
  const press = (i) => page.locator(`#recordings li[data-id="w${i}"] a.row`).click();
  const onStep = () => holds(page, () => !!window.light.state().seat?.closest('.step-seat, .coming') && window.light.state().resting);
  return { context, page, press, onStep };
}

/** Of the noted path: the most speed of a frame, and how many times she set off after she stood still for 0.2 s. */
const flown = (page) => page.evaluate(() => {
  let top = 0, flights = 0, still = Infinity;
  window.__path.slice(1).forEach((p, i) => {
    const q = window.__path[i], dt = (p.now - q.now) / 1000, gone = Math.hypot(p.x - q.x, p.y - q.y);
    const speed = gone / Math.min(Math.max(dt, 1 / 60), 0.05); // the frame loop takes at most 0.05 s in a frame
    top = Math.max(top, speed);
    if (speed > 60) {
      if (still > 0.2) flights++;
      still = 0;
    } else still += dt;
  });
  return { top, flights, frames: window.__path.length };
});

test('four quick presses on recordings give one flight to the last seat, and no frame is over 1300 px/s', async () => {
  const { context, page, press, onStep } = await openWorking();
  await page.evaluate(() => { window.__path.length = 0; });
  for (const i of [1, 2, 3, 4]) {
    await press(i);
    await sleep(350);
  }
  await onStep();
  await sleep(1500); // longer than the wait: she does not set off for home
  await rest(page);
  const { top, flights, frames: noted } = await flown(page);
  assert.ok(noted > 30, `${noted} frames`);
  assert.ok(top <= 1300, `${top} px/s`);
  assert.equal(flights, 1);
  assert.equal(await page.evaluate(() => !!window.light.state().seat.closest('.step-seat')), true);
  await context.close();
});

const place = (page) => page.evaluate(() => { const s = window.light.state(); return { x: s.x, y: s.y, home: !!s.seat?.matches('[data-home]') }; });

test('a finished recording opened after a working one: after the wait she goes back to the work in the list', async () => {
  const { context, page, press, onStep } = await openWorking();
  await press(2);
  await onStep();
  const before = await place(page);
  await press(0);
  await sleep(500);
  const waiting = await place(page);
  assert.ok(Math.hypot(waiting.x - before.x, waiting.y - before.y) < 30 && !waiting.home, JSON.stringify([before, waiting]));
  await holds(page, () => !!window.light.state().seat.closest('#recordings') && window.light.state().resting);
  assert.ok((await flown(page)).top <= 1300);
  await context.close();
});

test('a recording that never answers: she waits, then goes back to the work, and the list takes the next press', async () => {
  const { context, page, press, onStep } = await openWorking();
  await press(2);
  await onStep();
  await page.route('**/api/recordings/w1', () => {});
  await press(1);
  await holds(page, () => !!window.light.state().seat.closest('#recordings') && window.light.state().resting);
  await press(3);
  await onStep();
  await context.close();
});

test('a seat that comes in the wait takes her straight there, and reduced motion does not wait', async () => {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const { context, page } = await open({ reducedMotion });
    await page.evaluate(() => window.light.seat(document.getElementById('b'), 'ask'));
    await rest(page);
    const before = await place(page);
    await page.evaluate(() => document.getElementById('b').remove());
    await sleep(400);
    const gone = await place(page);
    if (reducedMotion === 'reduce') assert.equal(gone.home, true, 'home at once');
    else assert.ok(!gone.home && Math.hypot(gone.x - before.x, gone.y - before.y) < 30, JSON.stringify([before, gone]));
    const lowest = page.evaluate(() => new Promise((done) => {
      let low = Infinity;
      const timer = setInterval(() => { low = Math.min(low, window.light.state().x); }, 20);
      setTimeout(() => { clearInterval(timer); done(low); }, 1500);
    }));
    await page.evaluate(() => window.light.seat(document.getElementById('a'), 'ask'));
    const leftmost = await lowest;
    await rest(page);
    assert.equal(await onSeat(page, 'a'), true, reducedMotion);
    if (reducedMotion !== 'reduce') assert.ok(leftmost > 80, `she went by way of home: x ${leftmost}`); // home is at x 14, a at x 120
    await context.close();
  }
});

/* ---------------- she is seen to live at rest (#908) ---------------- */

// The font of the name differs per machine, and with it the place of her seat. So the spacing of the name sets the seat here.
for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`at ${width} a control that nobody sees takes no room from her, wherever the name puts her seat`, async () => {
    const { context, page, go } = await openApp({ viewport: { width, height } });
    await go('/');
    await rest(page);
    const seatLeft = () => page.evaluate(() => window.light.state().seat.getBoundingClientRect().left);
    const start = await seatLeft();
    for (const spacing of [-5, -4, -3, 0, 3, 4, 5]) { // px for each of the 4 letters: the seat moves up to 20 px to each side
      await page.evaluate((spacing) => { document.querySelector('.brand').style.letterSpacing = `${spacing}px`; }, spacing);
      await frames(page, 3);
      const found = await page.evaluate(() => ['flutter', 'spread', 'turn'].filter((name) => !window.light.room(name)));
      assert.deepEqual(found, [], `seat ${await seatLeft() - start} px from its place: no room`);
    }
    await context.close();
  });
}

/** Her drawn box, and what it lies on, many times a second for 60 s. A move: an edge of the box goes 4 px or more from where it was
 *  at rest. She may stay turned to the other side, so each move is measured from the rest before it. The watch runs in the page and
 *  reads only around her seat: a loaded runner takes most of a second to send and read the whole window, and movements pass unseen. */
async function watched(width, height) {
  const { context, page, go } = await openApp({ viewport: { width, height } });
  await go('/');
  await rest(page);
  await sleep(1000);
  const start = await place(page);
  await page.evaluate(`window.look = ${look}`);
  const found = await page.evaluate((start) => new Promise((done) => {
    const around = [start.x - 100, start.y - 100, 200, 200], on = new Set(), from = performance.now();
    let moves = 0, base = window.look(around), counted = false, stopped = 0, farthest = 0, before = from;
    const timer = setInterval(() => {
      const found = window.look(around), now = window.light.state(), at = performance.now();
      found.on.forEach((what) => on.add(what));
      if (now.resting) {
        stopped += at - before;
        base = found;
        counted = false;
      } else if (!counted && ['left', 'top', 'right', 'bottom'].some((side) => Math.abs(found[side] - base[side]) >= 4)) {
        counted = true;
        moves++;
      }
      farthest = Math.max(farthest, Math.hypot(now.x - start.x, now.y - start.y));
      before = at;
      if (at - from < 60_000) return;
      clearInterval(timer);
      done({ moves, on: [...on], stopped: stopped / (at - from), farthest });
    }, 50);
  }), start);
  await rest(page);
  const end = await place(page);
  await context.close();
  return { width, ...found, off: Math.hypot(end.x - start.x, end.y - start.y) };
}

/** The sample page with a random source that always gives `random`: 0 waits 6 s and takes the first movement that may come,
 *  0.999 waits 14 s, does a small habit in the middle and takes the last one, the loop. */
async function chosen(random, options) {
  const opened = await open(options);
  await opened.page.evaluate((random) => { Math.random = () => random; }, random);
  await opened.page.evaluate(() => window.light.seat(document.getElementById('b'), 'ask'));
  await opened.page.evaluate(() => window.light.seat(document.getElementById('b'), 'rest')); // the change of mood starts the habits with this source
  await rest(opened.page);
  return opened;
}

/** For `seconds`: how far above her seat place and how far from it she came, and how far from it she is at the end. */
async function strayed(page, seconds) {
  const found = await page.evaluate((seconds) => new Promise((done) => {
    const at = window.light.state();
    let up = 0, far = 0;
    const timer = setInterval(() => {
      const s = window.light.state();
      up = Math.max(up, at.y - s.y);
      far = Math.max(far, Math.hypot(s.x - at.x, s.y - at.y));
    }, 16);
    setTimeout(() => { clearInterval(timer); const s = window.light.state(); done({ up, far, off: Math.hypot(s.x - at.x, s.y - at.y) }); }, seconds * 1000);
  }), seconds);
  return found;
}

const BUSY = { // what the page does while she waits for her next movement
  nothing: () => {},
  typing: () => document.body.appendChild(document.createElement('textarea')).focus(),
  'an open dialog': () => { const d = document.body.appendChild(document.createElement('dialog')); d.style.cssText = 'margin:0 0 0 700px;width:100px'; d.show(); },
  'an open menu of Users': () => document.body.insertAdjacentHTML('beforeend', '<div class="user-more" style="position:absolute;left:700px;top:0"><div class="menu">x</div></div>'),
  'text above her seat': () => document.body.insertAdjacentHTML('beforeend', '<p style="position:absolute;left:480px;top:295px;margin:0;font-size:14px;line-height:16px">text above</p>'),
};

// Alone: beside other pages a loaded runner draws late, and the watch then misses movements and counts too few still samples.
test('at rest she moves so that one sees it three times a minute, comes back, covers nothing and mostly sits still', async () => {
  for (const found of await Promise.all([watched(1440, 900), watched(390, 844)])) {
    console.log(JSON.stringify(found));
    assert.ok(found.moves >= 3, `${found.width}: ${found.moves} moves`);
    assert.deepEqual(found.on, [], `${found.width}`);
    assert.ok(found.stopped >= 0.7, `${found.width}: stopped ${found.stopped}`);
    assert.ok(found.farthest <= 40 && found.off <= 1, `${found.width}: ${JSON.stringify(found)}`);
  }
});

describe('at rest, in real time: side by side', { concurrency: true }, () => {
  test('she hops on a free seat; while the person types, a dialog or a menu is open or text is above her, she does not leave her place', async () => {
    const found = await Promise.all(Object.entries(BUSY).map(async ([what, busy]) => {
      const { context, page } = await chosen(0);
      await page.evaluate(busy);
      await rest(page);
      const before = await page.evaluate(() => window.light.state().frames);
      const seen = strayed(page, 9), on = new Set();
      let done = false;
      seen.finally(() => { done = true; });
      while (what === 'text above her seat' && !done) {
        (await covered(page)).on.forEach((text) => on.add(text));
        await sleep(100);
      }
      const { up, off } = await seen;
      const frames = await page.evaluate(() => window.light.state().frames) - before;
      await context.close();
      return { what, up, off, frames, on: [...on] };
    }));
    for (const { what, up, off, frames, on } of found) {
      assert.deepEqual(on, [], `${what}: nothing is under her`);
      assert.ok(frames > 20, `${what}: she still does something, ${frames} frames`);
      assert.ok(what === 'nothing' ? up >= 4 && up <= 10 : up < 4, `${what}: up ${up}`);
      assert.ok(off <= 1, `${what}: ${off} px from her place at the end`);
    }
  });

  test('the seldom loop takes her at most 40 px from her seat and back, and not where only its far side would reach a control', async () => {
    const [free, near] = await Promise.all([chosen(0.999), chosen(0.999)]);
    await near.page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
      '<button style="position:absolute;left:465px;top:300px;width:20px;min-width:0;height:36px;min-height:0;padding:0;border:0"></button>'));
    const place = () => free.page.evaluate(() => { const s = window.light.state(); return [s.x, s.y]; });
    const from = await place();
    const [{ far }, kept] = await Promise.all([strayed(free.page, 18), strayed(near.page, 18)]); // a small habit, then the loop after 14 s
    await rest(free.page);
    const to = await place(), off = Math.hypot(to[0] - from[0], to[1] - from[1]);
    assert.ok(far >= 20 && far <= 40, `${far} px`);
    assert.ok(off <= 1, `${off} px from her place at the end`);
    assert.ok(kept.far < 15, `${kept.far} px beside the control`);
    await free.context.close();
    await near.context.close();
  });

  test('she does the habit of listening also while a sound keeps her frames running', async () => {
    const { context, page } = await open();
    await page.evaluate(() => {
      Math.random = () => 0;
      window.light.seat(document.getElementById('b'), 'listen');
      setInterval(() => window.light.hear(0.5), 50);
    });
    await sleep(1800); // her first gesture of the mood is over, the first habit comes after 2.6 s
    const frames = await page.evaluate(() => window.light.state().frames);
    const { far } = await strayed(page, 5); // the habit rolls her, and her core goes with the lean
    assert.ok(await page.evaluate(() => window.light.state().frames) - frames > 20, 'the sound keeps the frames running');
    assert.ok(far > 0.6, `${far} px`);
    await context.close();
  });

  test('at rest with reduced motion or in a hidden tab, no movement starts', async () => {
    const still = await chosen(0, { reducedMotion: 'reduce' }), hidden = await chosen(0);
    await hidden.page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const frames = (page) => page.evaluate(() => window.light.state().frames);
    const before = await frames(hidden.page);
    await sleep(9000);
    assert.deepEqual([await frames(still.page), await frames(hidden.page)], [0, before]);
    await still.context.close();
    await hidden.context.close();
  });
});
