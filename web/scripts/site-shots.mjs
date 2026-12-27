import { copyFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { base, browser, sleep, until } from '../e2e/harness.mjs';

const root = join(import.meta.dirname, '..', '..');
const assets = join(root, 'site', 'assets');
const THEMES = ['light', 'dark'];
const PHONE = { width: 390, height: 780 };
const WIDE = { width: 1440, height: 900 };
const NOW = new Date('2026-12-23T14:20:00+01:00');
const STILL_QUALITY = 0.82, MOVING_QUALITY = 0.8, FRAME_MS = 80, MOVING_MS = 9600, MOVING_SETTLE_MS = 800;

const at = (day, time) => `2026-12-${day}T${time}:00+01:00`;
const record = (id, title, state, day, time, extra = {}) => ({
  id, title, state, uploadedAt: at(day, time), recordedAt: at(day, time), processedAt: null, attendees: ['Mara', 'Bram'], tags: [],
  locales: 'en-US', fileName: `${id}.m4a`, contentType: 'audio/mp4', sizeBytes: 4_200_000, typeId: 't1',
  artifacts: { raw: true, corrected: true, output: state === 'Done' }, ...extra,
});

const QUESTIONS = [
  { text: 'Who orders the bulbs for the front beds?', kind: 'material', changes: 'owner', why: 'Two people offered and nobody settled it.', lines: [4, 5], options: ['Mara', 'Bram'] },
  { text: 'Which Saturday is the planting day?', kind: 'material', changes: 'deadline', why: 'I heard two dates.', lines: [7], options: ['9 January', '16 January'] },
];
const TRANSCRIPT = [
  'Mara: Let us start with the front beds.',
  'Tess: The soil there is ready, we turned it last week.',
  'Bram: Then the bulbs have to come in before the frost.',
  'Mara: I can order them, I still have the list.',
  'Bram: Or I do it, I pass the nursery on Friday.',
  'Tess: Either is fine, as long as somebody does.',
  'Mara: Planting on the ninth, or was it the sixteenth?',
  'Tess: Let us check who can come.',
].join('\n');

const ready = () => record('ask', 'Garden club planning', 'AwaitingAnswers', '23', '11:30', { questionCount: 2, attendees: ['Mara', 'Bram', 'Tess'], tags: ['garden'] });
const writing = () => record('write', 'Autumn fair, the stalls', 'Writing', '23', '10:05', { tags: ['fair'] });
const hearing = () => record('hear', 'Library volunteers', 'Transcribing', '23', '09:15', { attendees: ['Noor', 'Tess'] });
const finished = () => [
  record('done', 'Choir committee', 'Done', '22', '19:30', { attendees: ['Mara', 'Bram', 'Tess'], tags: ['choir'], namedTranscript: true, speakersDone: true, outputHtml: 'none', outputVersion: 'v1' }),
  record('bike', 'Repair café rota', 'Done', '21', '18:00', { attendees: ['Bram', 'Noor'], tags: ['repair'] }),
  record('plot', 'Allotment waiting list', 'Done', '18', '20:10', { attendees: ['Tess', 'Mara'] }),
  record('hall', 'Village hall booking', 'Done', '16', '16:45', { attendees: ['Bram'] }),
];

const OUTPUT = `<p>The choir sings at the winter market and moves its rehearsal to make room for it.</p>
<h3>Decided</h3>
<ul><li>The winter concert is on Sunday 17 January in the village hall.</li><li>Rehearsals move to Thursday evening until then.</li><li>Entry is free, with a bowl at the door for the roof fund.</li></ul>
<h3>To do</h3>
<ul><li>Noor books the hall and asks about the piano.</li><li>Mara sends the song list to everybody on Friday.</li></ul>
<h3>Still open</h3>
<p>Who brings the coffee. Ask again at the next rehearsal.</p>`;

const excerpt = (label, line, text) => ({ label, line, context: [{ line, label, text }] });
const SPEAKERS = [
  { label: 'Guest-1', proposal: { attendee: 'Mara', reason: 'Opens the meeting' }, saved: null, sample: { line: 2 }, excerpts: [excerpt('Guest-1', 2, 'Welcome all, the fair is in three weeks.')], hasMore: true },
  { label: 'Guest-2', proposal: { attendee: 'Bram', reason: 'Talks about the tables he builds' }, saved: null, sample: { line: 8 }, excerpts: [excerpt('Guest-2', 8, 'I can have six tables ready.')], hasMore: false },
  { label: 'Guest-3', proposal: { attendee: null, reason: 'Unclear' }, saved: null, sample: { line: 12 }, excerpts: [excerpt('Guest-3', 12, 'And where do we park?')], hasMore: false },
];

const wave = () => {
  const n = 48000, buffer = Buffer.alloc(44 + n * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + n * 2, 4); buffer.write('WAVEfmt ', 8); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24); buffer.writeUInt32LE(32000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36); buffer.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buffer.writeInt16LE(Math.round(26000 * Math.sin(i / 9) * Math.abs(Math.sin(i / 2300) * Math.sin(i / 7100 + 1))), 44 + i * 2);
  return buffer;
};

async function open(theme, records, path, { viewport = PHONE, scale = 2, chance } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: scale, colorScheme: theme, locale: 'en-GB', timezoneId: 'Europe/Amsterdam', serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.clock.install({ time: NOW });
  if (chance !== undefined) await page.addInitScript((value) => { Math.random = () => value; }, chance);
  const json = (url, body) => page.route(url, (route) => route.fulfill({ json: body }));
  await page.routeWebSocket('**/api/live', () => {});
  await page.route('**/api/avatars/**', (route) => route.fulfill({ status: 404 }));
  await json('**/api/me', { userId: '1', provider: 'github', role: 'User', displayName: 'Mara' });
  await json('**/api/recordings', records);
  await page.route(/\/api\/recordings\/[^/?]+$/, (route) => route.fulfill({ json: records.find((r) => route.request().url().endsWith(`/${r.id}`)) }));
  await page.route('**/api/recordings/*/output-view', (route) => route.fulfill({ body: OUTPUT, contentType: 'text/html' }));
  await page.route('**/api/recordings/*/artifacts/**', (route) => route.fulfill({ body: TRANSCRIPT, contentType: 'text/plain' }));
  await json('**/api/recordings/*/questions', { questions: QUESTIONS });
  await json('**/api/recordings/*/corrections', { changes: [], doubts: [], canEdit: true });
  await json('**/api/recordings/*/speakers', { attendees: ['Mara', 'Bram', 'Tess'], asking: null, labels: SPEAKERS });
  await page.route('**/api/recordings/*/clips', (route) => route.fulfill({ status: 200, body: '' }));
  await page.route('**/api/recordings/*/clips/**', (route) => route.fulfill({ body: wave(), contentType: 'audio/wav' }));
  await json('**/api/types', [{ id: 't1', name: 'Meeting', instructions: 'A short summary first.', statusLine: '' }]);
  await json('**/api/tags', { tags: [] });
  await json('**/api/attendees', { attendees: [] });
  await json('**/api/settings/speech', { endpoint: 'https://example.cognitiveservices.azure.com/', keyLast4: '7f3a', updatedAt: at('02', '10:00'), test: { status: 'passed', reason: null, finishedAt: at('22', '09:00') } });
  await json('**/api/settings/claude', { tokenLast4: 'k2Qd', expiresAbout: '2027-11-02T10:00:00Z', model: 'haiku', test: { status: 'passed', reason: null, finishedAt: at('22', '09:00') } });
  await json('**/api/settings/onedrive', { available: true, connected: true, account: 'Mara Lind', date: at('02', '10:00'), trouble: null, folder: '', place: 'Apps/Tatl' });
  await json('**/api/settings/steps', []);
  await page.goto(`${base}${path}`);
  await page.evaluate(() => document.fonts.ready);
  return { context, page };
}

const fairy = (page) => page.evaluate(async () => {
  const { state } = await import('/lib/light.js');
  const { job, writing: draws } = state();
  return { job, draws };
});

const PICTURES = {
  list: {
    records: () => [ready(), writing(), ...finished()], path: '/', ready: '#recordings li',
    async settle(page) {
      for (let i = 0; i < 80; i++) {
        const { job, draws } = await fairy(page);
        if (job === 'write' && draws) return;
        await page.clock.runFor(i < 60 ? 500 : 100);
        await sleep(30);
      }
      throw new Error('the fairy did not come to write at the row');
    },
  },
  question: { records: () => [ready()], path: '/recording.html?id=ask', ready: '.q-item.open' },
  text: { records: () => [finished()[0]], path: '/recording.html?id=done', ready: '#outputText h3' },
  who: {
    records: () => [record('who', 'Autumn fair, first round', 'AwaitingSpeakers', '23', '10:05', { attendees: ['Mara', 'Bram', 'Tess'] })],
    path: '/recording.html?id=who', ready: '.who-card',
  },
  connections: { records: () => finished(), path: '/settings.html#connections', ready: '#onedrive' },
  wide: { records: () => [ready(), writing(), ...finished()], path: '/?open=done', ready: '#paneBody h3', viewport: WIDE, scale: 1 },
};
async function encode(page, png, type, quality) {
  const data = await page.evaluate(async ({ source, type, quality }) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${source}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type, quality })).arrayBuffer());
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
  }, { source: png.toString('base64'), type, quality });
  return Buffer.from(data, 'base64');
}

const chunk = (name, data) => {
  const head = Buffer.alloc(8);
  head.write(name, 0);
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
};
const uint24 = (...values) => Buffer.concat(values.map((v) => Buffer.from([v & 255, (v >> 8) & 255, (v >> 16) & 255])));
function frameData(webp) {
  const parts = [];
  for (let i = 12; i < webp.length;) {
    const name = webp.toString('latin1', i, i + 4), size = webp.readUInt32LE(i + 4);
    if (['ALPH', 'VP8 ', 'VP8L'].includes(name)) parts.push(chunk(name, webp.subarray(i + 8, i + 8 + size)));
    i += 8 + size + (size % 2);
  }
  return Buffer.concat(parts);
}
function changes(page, frames) {
  return page.evaluate(async ({ frames, ms, quality }) => {
    const out = [];
    let before = null;
    for (const source of frames) {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${source}`)).blob());
      const { width, height } = bitmap;
      const full = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
      full.drawImage(bitmap, 0, 0);
      const pixels = full.getImageData(0, 0, width, height).data;
      let left = width, top = height, right = -1, bottom = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = 4 * (y * width + x);
          if (before && Math.abs(pixels[i] - before[i]) + Math.abs(pixels[i + 1] - before[i + 1]) + Math.abs(pixels[i + 2] - before[i + 2]) < 7) continue;
          left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y);
        }
      }
      if (right < 0) { out.at(-1).ms += ms; continue; }
      left -= left % 2; top -= top % 2;
      const w = right - left + 1, h = bottom - top + 1;
      const part = new OffscreenCanvas(w, h);
      part.getContext('2d').drawImage(full.canvas, left, top, w, h, 0, 0, w, h);
      const bytes = new Uint8Array(await (await part.convertToBlob({ type: 'image/webp', quality })).arrayBuffer());
      let text = '';
      for (const byte of bytes) text += String.fromCharCode(byte);
      out.push({ x: left, y: top, w, h, ms, webp: btoa(text), width, height });
      before = pixels;
    }
    return out;
  }, { frames: frames.map((f) => f.toString('base64')), ms: FRAME_MS, quality: MOVING_QUALITY });
}

async function animation(page, frames) {
  const parts = await changes(page, frames);
  const [{ width, height }] = parts;
  const body = Buffer.concat([
    chunk('VP8X', Buffer.concat([Buffer.from([2, 0, 0, 0]), uint24(width - 1, height - 1)])),
    chunk('ANIM', Buffer.alloc(6)),
    ...parts.map((p) => chunk('ANMF', Buffer.concat([
      uint24(p.x / 2, p.y / 2, p.w - 1, p.h - 1, p.ms), Buffer.from([2]),
      frameData(Buffer.from(p.webp, 'base64')),
    ]))),
  ]);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0); head.writeUInt32LE(body.length + 4, 4); head.write('WEBP', 8);
  return Buffer.concat([head, body]);
}
async function moving(theme) {
  const records = [writing(), hearing(), ...finished()];
  const { context, page } = await open(theme, records, '/', { chance: 0 });
  await page.locator('#recordings li').first().waitFor();
  await until(async () => { if ((await fairy(page)).job !== 'write') throw new Error('she is not at the row yet'); });
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 500));
  await page.clock.runFor(MOVING_SETTLE_MS);
  const list = await page.locator('#recordings').boundingBox();
  const clip = { x: 0, y: Math.floor(list.y), width: PHONE.width, height: 300 };
  const frames = [];
  for (let t = 0; t < MOVING_MS; t += FRAME_MS) {
    frames.push(await page.screenshot({ clip }));
    await page.clock.runFor(FRAME_MS);
  }
  await context.close();
  return frames;
}
async function brand(theme) {
  const { context, page } = await open(theme, [], '/', { viewport: { width: 1440, height: 900 }, scale: 3 });
  await page.locator('#empty').waitFor();
  await page.evaluate(async () => {
    const { seat } = await import('/lib/light.js');
    seat(null);
  });
  await sleep(2500);
  const box = await page.locator('.top .brand').boundingBox();
  await page.evaluate(() => {
    for (const e of [document.documentElement, document.body]) e.style.background = 'transparent';
    for (const e of document.querySelectorAll('body > :not(.top, canvas), .top > :not(.brand), .backdrop')) e.style.visibility = 'hidden';
    document.querySelector('.top').style.background = 'transparent';
  });
  const png = await page.screenshot({ clip: { x: box.x - 8, y: box.y - 12, width: 100, height: 60 }, omitBackground: true });
  await context.close();
  return png;
}

test('the pictures of the website', { timeout: 600_000 }, async () => {
  const made = ['icon.svg', 'card.jpg'];
  const save = (name, data) => { writeFileSync(join(assets, name), data); made.push(name); };
  const worker = await browser.newPage();
  copyFileSync(join(root, 'web', 'icons', 'icon.svg'), join(assets, 'icon.svg'));
  for (const theme of THEMES) {
    for (const [name, picture] of Object.entries(PICTURES)) {
      const { context, page } = await open(theme, picture.records(), picture.path, picture);
      await page.locator(picture.ready).first().waitFor();
      await sleep(2500);
      await picture.settle?.(page);
      save(`${name}-${theme}.webp`, await encode(worker, await page.screenshot(), 'image/webp', STILL_QUALITY));
      await context.close();
    }
    const frames = await moving(theme);
    save(`fairy-${theme}.webp`, await animation(worker, frames));
    save(`fairy-still-${theme}.webp`, await encode(worker, frames[Math.round(1500 / FRAME_MS)], 'image/webp', STILL_QUALITY));
    save(`brand-${theme}.png`, await brand(theme));
  }
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 }, colorScheme: 'dark' });
  const page = await context.newPage();
  await page.goto(pathToFileURL(join(root, 'site', 'index.html')).href);
  await page.evaluate(() => Promise.all([...document.images].filter((i) => i.loading !== 'lazy').map((i) => i.decode())));
  await page.locator('.hero .muted').evaluate((e) => e.remove());
  writeFileSync(join(assets, 'card.jpg'), await page.screenshot({ type: 'jpeg', quality: 86 }));
  await context.close();
  for (const name of readdirSync(assets)) if (!made.includes(name)) rmSync(join(assets, name));
  for (const name of made) console.log(`# ${name}: ${Math.round(statSync(join(assets, name)).size / 1024)} KB`);
});
