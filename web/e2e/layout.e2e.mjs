// Run: npm run e2e --prefix web. Phone layout (360x740) and axe-core on every page, light and dark.
// E2E_SHOTS=<dir> saves a screenshot per page and scheme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import { base, browser } from './harness.mjs';

const FAILED = {
  id: 'f1', state: 'Failed', failureReason: 'speech-auth', title: 'Weekly sync', recordedAt: '2026-12-01T10:00:00Z',
  uploadedAt: '2026-12-01T10:05:00Z', attendees: ['Ann', 'Bob'], tags: ['weekly'], locales: 'nl-NL,en-US',
};

// Done, then the locales changed: the page offers "Transcribe again".
const OUTDATED = { ...FAILED, id: 'f2', state: 'Done', failureReason: null, locales: 'en-US', transcriptOutdated: true };

const pages = [
  ['index', '/'],
  ['index-empty', '/'],
  ['recording-failed', '/recording.html?id=f1'],
  ['recording-outdated', '/recording.html?id=f2'],
  ['settings', '/settings.html'],
];

for (const scheme of ['light', 'dark']) {
  for (const [name, path] of pages) {
    test(`${name} fits a phone and passes axe in ${scheme} mode`, async () => {
      const context = await browser.newContext({ viewport: { width: 360, height: 740 }, colorScheme: scheme });
      const page = await context.newPage();
      await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
      await page.route('**/api/recordings/f1', (route) => route.fulfill({ json: FAILED }));
      await page.route('**/api/recordings/f2', (route) => route.fulfill({ json: OUTDATED }));
      const seeded = [FAILED, ...['AwaitingAnswers', 'Summarizing', 'Done'].map((state, i) => ({ ...FAILED, id: `s${i}`, state, title: `Recording ${state}` }))];
      if (name.startsWith('index')) await page.route('**/api/recordings', (route) => route.fulfill({ json: name === 'index' ? seeded : [] }));
      if (name === 'settings') {
        await page.route('**/api/settings/speech', (route) => route.fulfill({ json: { endpoint: 'https://x.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' } }));
        await page.route('**/api/settings/claude', (route) => route.fulfill({ json: { tokenLast4: '9876', model: 'haiku', expiresAbout: new Date(Date.now() + 5 * 864e5).toISOString() } }));
      }
      await page.goto(base + path);
      await page.waitForFunction(() => document.getElementById('current')?.textContent !== 'Loading…' && (document.getElementById('state')?.textContent ?? 'x') !== '' && (!document.getElementById('recordings') || document.querySelector('#recordings li, #empty:not([hidden])')));
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}-${scheme}.png`, fullPage: true });

      if (name === 'recording-outdated') assert.equal(await page.textContent('#retry'), 'Transcribe again');
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), scheme === 'dark' ? 'rgb(18, 17, 38)' : 'rgb(247, 245, 239)');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360), 'horizontal scroll');
      const small = await page.$$eval('a, button', (els) => els.filter((e) => e.offsetParent).map((e) => ({ t: e.textContent.trim(), r: e.getBoundingClientRect() }))
        .filter(({ r }) => r.width < 44 || r.height < 44).map(({ t, r }) => `${t} ${r.width}x${r.height}`));
      assert.deepEqual(small, [], 'touch targets under 44px');
      const unlabeled = await page.$$eval('input', (els) => els.filter((e) => !document.querySelector(`label[for="${e.id}"]`)).map((e) => e.id));
      assert.deepEqual(unlabeled, [], 'inputs without label[for]');

      const { violations } = await new AxeBuilder({ page }).analyze();
      const bad = violations.filter((v) => ['serious', 'critical'].includes(v.impact));
      console.log(`axe ${name} ${scheme}: ${violations.length} violations, ${bad.length} serious or critical`);
      assert.deepEqual(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), []);
      await context.close();
    });
  }
}

test('the fairy does not animate under reduced motion', async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  await page.goto(`${base}/settings.html`);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.fairy, .brand img')).animationName), 'none');
  await context.close();
});
