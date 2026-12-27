// Run: node web/e2e/rounds.e2e.mjs. The fairy works at the working rows of the home list (#909), with the proof
// pictures (E2E_SHOTS=<dir>).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser, sleep, until, faults } from './harness.mjs';

const at = (day) => `2026-12-${day}T10:05:00Z`;
const rec = (id, title, state, day) => ({ id, title, state, uploadedAt: at(day), processedAt: null, attendees: ['Mara'], tags: ['weekly'] });
const working = () => [
  rec('hear', 'Architecture review', 'Transcribing', '18'),
  rec('old', 'Weekly sync', 'Done', '17'),
  rec('write', 'Budget 2027 and a very long title that does not fit in the list of any screen', 'Writing', '16'),
];
const VIEWS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

/** The home page with a fake list. server.data is what the server says now, server.down makes it silent, tell() sends a live message. */
async function open(options, data = working()) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  // down: the ways in which the list does not answer, one after the other. status: it refuses.
  const server = { data, down: null, status: 0, asked: 0, socket: null };
  const SILENT = [
    (route) => route.abort(),
    (route) => route.fulfill({ status: 500, body: '' }),
    (route) => route.fulfill({ body: '<html>a proxy page</html>', contentType: 'text/html' }),
    () => {}, // no answer at all
  ];
  await page.addInitScript(() => {
    window.__frames = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => { window.__frames++; return raf(cb); };
  });
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.route('**/api/recordings', (route) => {
    server.asked++;
    if (server.status) return route.fulfill({ status: server.status, body: '' });
    return server.down ? server.down[server.asked % server.down.length](route) : route.fulfill({ json: server.data });
  });
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ status: 404, body: '' }));
  await page.routeWebSocket('**/api/live', (ws) => { server.socket = ws; });
  // On a wide screen the work area stays empty, as after Escape.
  await page.goto(`${base}/?open=none`);
  await page.locator('#recordings li').first().waitFor();
  const tell = (id, state) => {
    server.data.find((r) => r.id === id).state = state;
    server.socket.send(JSON.stringify({ type: 'state', id, state, step: 4 }));
  };
  return { context, page, server, tell, SILENT };
}
const light = (page) => page.evaluate(async () => {
  const s = (await import('/lib/light.js')).state();
  return { job: s.job, mood: s.mood, shown: s.shown, x: s.x, y: s.y, size: s.size, writing: s.writing, resting: s.resting, seat: s.seat?.closest('li')?.dataset.id ?? (s.seat?.matches('[data-home]') ? 'home' : s.seat?.id ?? null) };
});
const sitsAt = (page, seat, ms = 10000) => until(async () => assert.equal((await light(page)).seat, seat), ms);
const heights = (page) => page.locator('#recordings li').evaluateAll((lis) => lis.map((li) => `${li.dataset.id} ${li.getBoundingClientRect().height}`));
const shot = (page, name) => process.env.E2E_SHOTS && page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` });

/** The texts and controls under the middle of her: her core and the inner wings. */
const covered = (page) => page.evaluate(async () => {
  const s = (await import('/lib/light.js')).state();
  const her = { left: s.x - s.size * 0.4, right: s.x + s.size * 0.4, top: s.y - s.size * 0.4, bottom: s.y + s.size * 0.2 };
  const hits = (r) => r.width > 0 && r.left < her.right && r.right > her.left && r.top < her.bottom && r.bottom > her.top;
  const out = [];
  const walk = document.createTreeWalker(document.querySelector('.home-list'), NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const clip = node.parentElement.getBoundingClientRect();
    for (const r of range.getClientRects()) {
      const seen = { left: Math.max(r.left, clip.left), right: Math.min(r.right, clip.right), top: r.top, bottom: r.bottom };
      if (hits({ ...seen, width: seen.right - seen.left })) out.push(node.textContent);
    }
  }
  // The actions of a row are not there until the pointer or the focus is on it: then the row makes room for them.
  for (const control of document.querySelectorAll('button, input')) if (getComputedStyle(control.closest('.actions') ?? control).opacity !== '0' && hits(control.getBoundingClientRect())) out.push(control.getAttribute('aria-label') ?? control.id);
  return out;
});

for (const viewport of VIEWS) {
  test(`at ${viewport.width} px she is at each working row within 30 s, listens at one and writes at the other, and covers nothing`, async () => {
    const { context, page } = await open({ viewport });
    const before = await heights(page);
    const seen = new Map(), under = new Set();
    let wrote = false;
    for (const end = Date.now() + 30000; Date.now() < end && !(seen.size === 2 && wrote); await sleep(150)) {
      const s = await light(page);
      if (!s.job) continue;
      assert.equal(s.seat, s.job);
      seen.set(s.job, s.mood);
      wrote ||= s.job === 'write' && s.writing;
      // In flight she passes over the list; on her place she covers nothing.
      const sits = await page.evaluate(async () => { const s = (await import('/lib/light.js')).state(), r = s.seat.getBoundingClientRect(); return Math.abs(s.x - (r.left + r.width / 2)) <= 14 && Math.abs(s.y - r.bottom) < 14; });
      if (sits) for (const text of await covered(page)) under.add(text);
    }
    assert.deepEqual(Object.fromEntries(seen), { hear: 'listen', write: 'think' });
    assert.equal(wrote, true, 'the line of light follows her');
    assert.deepEqual([...under], []);
    assert.deepEqual(await heights(page), before);
    assert.equal(await page.locator('canvas.light-body').count(), 1);
    await context.close();
  });

  test(`at ${viewport.width} px a row that gets Done is left within 1 s, and the other rows keep their height`, async () => {
    const { context, page, tell } = await open({ viewport });
    await sitsAt(page, 'hear');
    const before = await heights(page);
    tell('hear', 'Done');
    await until(async () => assert.equal((await light(page)).mood, 'done'), 1000);
    await until(async () => assert.equal((await light(page)).job, 'write'), 1000);
    assert.deepEqual(await heights(page), before);
    tell('write', 'Failed');
    await until(async () => assert.equal((await light(page)).seat, 'home'), 1000);
    await context.close();
  });
}

test('a list drawn again keeps her at her row, without a flight home', async () => {
  const { context, page, tell } = await open({ viewport: VIEWS[0] });
  await sitsAt(page, 'hear');
  await sleep(1500);
  await page.evaluate(async () => {
    const light = await import('/lib/light.js');
    window.__seats = [];
    window.__watch = setInterval(() => window.__seats.push([light.state().job, Math.round(light.state().y)]), 20);
  });
  tell('old', 'Done');
  await sleep(600);
  const seats = await page.evaluate(() => (clearInterval(window.__watch), window.__seats));
  assert.deepEqual([...new Set(seats.map(([job]) => job))], ['hear']);
  const ys = seats.map(([, y]) => y);
  assert.ok(Math.max(...ys) - Math.min(...ys) <= 6, `she stays in place: ${Math.min(...ys)} to ${Math.max(...ys)}`);
  await context.close();
});

test('she goes only to rows in sight: a scroll takes her to one, or home', async () => {
  const data = [rec('top', 'Top', 'Transcribing', '20'), ...Array.from({ length: 60 }, (_, i) => rec(`d${i}`, `Old ${i}`, 'Done', '15')), rec('bottom', 'Bottom', 'Writing', '10')];
  const { context, page } = await open({ viewport: VIEWS[1] }, data);
  await sitsAt(page, 'top');
  await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await sitsAt(page, 'bottom');
  await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight / 2, behavior: 'instant' }));
  await until(async () => assert.equal((await light(page)).job, null));
  await context.close();
});

test('without an answer of the server for 20 s she goes home, and comes back with the next one', async () => {
  const { context, page, server, SILENT } = await open({ viewport: VIEWS[0] });
  await sitsAt(page, 'hear');
  const rows = await page.locator('#recordings li').elementHandles();
  await sleep(23000);
  assert.ok((await light(page)).job, 'the same answer is news');
  assert.ok(server.asked >= 3, `the list is asked again: ${server.asked}`);
  assert.equal(await rows[0].evaluate((e) => e.isConnected), true, 'the same states draw nothing anew');
  server.down = SILENT;
  await until(async () => assert.deepEqual((({ job, mood, seat }) => ({ job, mood, seat }))(await light(page)), { job: null, mood: 'rest', seat: 'home' }), 25000);
  server.down = null;
  await until(async () => assert.ok((await light(page)).job), 15000);
  await context.close();
});

test('a change that no live message told is found by asking again; a lost session gives the sign-in view', async () => {
  const { context, page, server } = await open({ viewport: VIEWS[0] });
  await sitsAt(page, 'hear');
  server.data[0].state = 'Failed';
  await until(async () => assert.equal(await page.locator('li[data-id=hear] .row-perch').count(), 0), 15000);
  await until(async () => assert.equal((await light(page)).job, 'write'), 1000);
  server.status = 401;
  await page.locator('#signin').waitFor({ state: 'visible', timeout: 15000 });
  await context.close();
});

test('Start keeps her, with a round of 5 s to the work after 25 s; a selection keeps her at home', async () => {
  const data = [...working(), rec('ask', 'Release planning', 'AwaitingAnswers', '19')];
  const { context, page } = await open({ viewport: VIEWS[0] }, data);
  await sitsAt(page, 'startSeat');
  await sleep(15000);
  assert.equal((await light(page)).seat, 'startSeat');
  await until(async () => assert.ok((await light(page)).job), 15000);
  await sitsAt(page, 'startSeat', 8000);
  await page.getByRole('button', { name: 'Select Weekly sync' }).click({ force: true });
  await sitsAt(page, 'home');
  await context.close();
});

test('the frame loop runs at most 60% of the time while she works', async () => {
  const { context, page } = await open({ viewport: VIEWS[0] }, [rec('write', 'Budget', 'Writing', '16')]);
  await sitsAt(page, 'write');
  await sleep(2000);
  const share = await page.evaluate(async () => {
    const light = await import('/lib/light.js');
    return new Promise((done) => {
      let running = 0, all = 0;
      const timer = setInterval(() => {
        all++;
        if (!light.state().resting) running++;
        if (all === 400) { clearInterval(timer); done(running / all); }
      }, 50);
    });
  });
  console.log(`running ${(share * 100).toFixed(0)}% of 20 s`);
  assert.ok(share <= 0.6 && share > 0.2, `running ${share}`);
  await context.close();
});

for (const colorScheme of ['light', 'dark']) {
  test(`reduced motion, ${colorScheme}: she stands at the first working row without strokes; no axe fault`, async () => {
    const { context, page } = await open({ viewport: VIEWS[0], reducedMotion: 'reduce', colorScheme });
    await sitsAt(page, 'hear');
    const frames = await page.evaluate(async () => (await import('/lib/light.js')).state().frames);
    await sleep(8000);
    const s = await light(page);
    assert.deepEqual([s.seat, s.mood, s.writing], ['hear', 'listen', false]);
    assert.equal(await page.evaluate(async () => (await import('/lib/light.js')).state().frames), frames);
    assert.deepEqual(await faults(page), []);
    await context.close();
  });
}

const noFace = (page) => page.evaluate(() => { for (const img of document.querySelectorAll('header.top details.profile img')) img.style.visibility = 'hidden'; }); // no face of a real person in a picture

test('proof pictures', { skip: !process.env.E2E_SHOTS }, async () => {
  for (const viewport of VIEWS) {
    const { context, page } = await open({ viewport, colorScheme: 'dark' });
    await noFace(page);
    await sitsAt(page, 'hear');
    // 25 s of the upper part of the page; the name of each picture is its time in ms, for the GIF.
    const clip = { x: 0, y: 0, width: Math.min(viewport.width, 460), height: 420 };
    for (const start = Date.now(); Date.now() - start < 25000; await sleep(40)) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${viewport.width}-${String(Date.now() - start).padStart(5, '0')}.png`, clip });
    await context.close();
  }
  const { context, page } = await open({ viewport: VIEWS[0], colorScheme: 'light' });
  await noFace(page);
  await until(async () => assert.equal((await light(page)).job, 'write'), 20000);
  await sleep(2600);
  await shot(page, 'light');
  await context.close();
});

/** Is her line of light at the row of her work: under 12 px high, at the foot of her place? null: there is no line. */
const lineAtRow = (page) => page.evaluate(async () => {
  const { state } = await import('/lib/light.js');
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))); // the line is drawn in her frame after a scroll
  const s = state();
  if (!s.line) return null;
  const [x, y, width, height] = s.line, r = document.querySelector('li[data-id=write] .row-perch').getBoundingClientRect();
  const ok = height < 12 && Math.abs(y + height / 2 - r.bottom) < 8 && Math.abs(x + width / 2 - (r.left + r.width / 2)) < 16;
  return ok || JSON.stringify({ line: s.line, bottom: r.bottom, middle: r.left + r.width / 2 });
});

test('a scroll while she writes takes her line of light along with the row', async () => {
  const done = (from, n, day) => Array.from({ length: n }, (_, i) => rec(`d${from + i}`, `Old ${from + i}`, 'Done', day));
  const { context, page } = await open({ viewport: VIEWS[1] }, [...done(0, 3, '18'), rec('write', 'Budget', 'Writing', '16'), ...done(3, 30, '10')]);
  await until(async () => assert.equal((await light(page)).writing, true));
  await sleep(300);
  await page.evaluate(() => scrollTo({ top: 80, behavior: 'instant' }));
  const seen = [];
  for (const end = Date.now() + 600; Date.now() < end; await sleep(30)) seen.push(await lineAtRow(page));
  assert.ok(seen.includes(true), 'she still writes after the scroll');
  assert.deepEqual(seen.filter((v) => typeof v === 'string'), [], 'no line is left where the row was');
  await context.close();
});

/** A page seat at the top and a place of work far under it, with no working row: the page itself asks for no work. */
const twoPlaces = (page) => page.evaluate(async () => {
  const { seat, work } = await import('/lib/light.js');
  const place = (id, left, top) => {
    const e = document.createElement('span');
    e.id = id;
    e.setAttribute('data-perch', '');
    e.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:40px;height:30px`;
    document.body.append(e);
    return e;
  };
  seat(place('pageSeat', 900, 200));
  await new Promise((done) => setTimeout(done, 2000)); // she is at the seat before the work comes
  work(place('workPlace', 200, 600), 'think', { key: 'write' });
});

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`a lost page seat, motion ${reducedMotion}: she writes only when she is at the row`, async () => {
    const { context, page } = await open({ viewport: VIEWS[0], reducedMotion }, [rec('old', 'Weekly sync', 'Done', '17')]);
    await twoPlaces(page);
    await sitsAt(page, 'pageSeat');
    await sleep(5900); // just before her second burst: SETTLE_MS + BURST_MS + REST_MS after the work came
    await page.evaluate(() => document.getElementById('pageSeat').remove());
    let wrote = false;
    const astray = [];
    for (const end = Date.now() + 9000; Date.now() < end; await sleep(30)) {
      const s = await light(page);
      if (!s.writing) continue;
      wrote = true;
      if (Math.abs(s.x - 220) > 20 || Math.abs(s.y - 629) > 30) astray.push([Math.round(s.x), Math.round(s.y)]);
    }
    assert.deepEqual(astray, []);
    assert.equal(wrote, reducedMotion !== 'reduce');
    assert.equal((await light(page)).seat, 'workPlace');
    await context.close();
  });
}

test('a row that fails is left for the next one below, not for the first', async () => {
  const data = ['18', '17', '16'].map((day, i) => rec(['a', 'b', 'c'][i], `Meeting ${i}`, 'Transcribing', day));
  const { context, page, tell } = await open({ viewport: VIEWS[0] }, data);
  await sitsAt(page, 'a');
  await sitsAt(page, 'b', 15000);
  tell('b', 'Failed');
  await until(async () => assert.notEqual((await light(page)).job, 'b'), 1000);
  assert.equal((await light(page)).job, 'c');
  await context.close();
});
