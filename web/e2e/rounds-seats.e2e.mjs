// Run: node web/e2e/rounds-seats.e2e.mjs. Where the fairy writes when her row moves, fails or takes the place of a seat (#909).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sleep, until } from './harness.mjs';
import { rec, VIEWS, open, light, sitsAt } from './rounds-open.mjs';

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

test('a round from Start takes her from no seat that another part of the page asked for', async () => {
  const data = [rec('ask', 'Release planning', 'AwaitingAnswers', '19'), rec('write', 'Budget', 'Writing', '16')];
  const { context, page } = await open({ viewport: VIEWS[0] }, data);
  await sitsAt(page, 'startSeat');
  await page.evaluate(async () => {
    const e = document.createElement('span');
    e.id = 'otherSeat';
    e.setAttribute('data-perch', '');
    e.style.cssText = 'position:fixed;left:900px;top:300px;width:40px;height:30px';
    document.body.append(e);
    (await import('/lib/light.js')).seat(e);
  });
  await sitsAt(page, 'otherSeat');
  const seats = new Set();
  for (const end = Date.now() + 33000; Date.now() < end; await sleep(100)) seats.add((await light(page)).seat);
  assert.deepEqual([...seats], ['otherSeat']);
  await context.close();
});

test('while a text is edited no work is left behind, so she goes to no row without news', async () => {
  const { context, page } = await open({ viewport: VIEWS[0] }, [rec('write', 'Budget', 'Writing', '16')]);
  await sitsAt(page, 'write');
  await page.evaluate(() => {
    const buttons = document.createElement('div'); // the Save and Cancel of an open text
    buttons.className = 'edit-buttons';
    document.body.append(buttons);
    dispatchEvent(new Event('resize'));
  });
  await sitsAt(page, 'home');
  assert.equal((await light(page)).job, null);
  await context.close();
});
