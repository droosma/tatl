// What the tests of the rounds of the fairy (rounds*.e2e.mjs) share: the home page with a fake list and where she is.
import assert from 'node:assert/strict';
import { base, browser, until } from './harness.mjs';

const at = (day) => `2026-12-${day}T10:05:00Z`;
export const rec = (id, title, state, day) => ({ id, title, state, uploadedAt: at(day), processedAt: null, attendees: ['Mara'], tags: ['weekly'] });
export const working = () => [
  rec('hear', 'Architecture review', 'Transcribing', '18'),
  rec('old', 'Weekly sync', 'Done', '17'),
  rec('write', 'Budget 2027 and a very long title that does not fit in the list of any screen', 'Writing', '16'),
];
export const VIEWS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

/** The home page with a fake list. server.data is what the server says now, server.down makes it silent, tell() sends a live message. */
export async function open(options, data = working()) {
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
export const light = (page) => page.evaluate(async () => {
  const s = (await import('/lib/light.js')).state();
  return { job: s.job, mood: s.mood, shown: s.shown, x: s.x, y: s.y, size: s.size, writing: s.writing, resting: s.resting, seat: s.seat?.closest('li')?.dataset.id ?? (s.seat?.matches('[data-home]') ? 'home' : s.seat?.id ?? null) };
});
export const sitsAt = (page, seat, ms = 10000) => until(async () => assert.equal((await light(page)).seat, seat), ms);
