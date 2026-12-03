// Run: npm run e2e --prefix web. Real page behavior, replacing the old string checks of index.html: sign-in, list, 403, sign-out, 404 stop, Delete confirm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base, browser } from './harness.mjs';

const pages = ['/', '/recording.html?id=r1', '/settings.html'];

const signedIn = async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/.auth/login/github?post_login_redirect_uri=/`);
  return { context, page };
};

test('anonymous visitor sees the GitHub sign-in link', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${base}/`);
  const link = page.getByRole('link', { name: 'Sign in with GitHub' });
  await link.waitFor();
  assert.match(await link.getAttribute('href'), /^\/\.auth\/login\/github/);
  await context.close();
});

test('signed-in user sees their name, and each recording links to its form with a state badge', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings', (route) => route.fulfill({ json: [{ id: 'r1', title: 'Weekly sync', state: 'Queued', uploadedAt: '2026-12-01T10:05:00Z' }] }));
  await page.goto(`${base}/`);
  await page.getByText('dev-user').waitFor();
  const link = page.getByRole('link', { name: 'Weekly sync' });
  assert.equal(await link.getAttribute('href'), '/recording.html?id=r1');
  assert.equal(await page.locator('.badge').innerText(), 'Queued');
  await context.close();
});

test('a 403 shows the allow-list message', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings', (route) => route.fulfill({ status: 403 }));
  await page.goto(`${base}/`);
  await page.getByText('not on the allow-list').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Sign out' }).isVisible(), true);
  await context.close();
});

test('every page has a Sign out button that posts to /.auth/logout', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ json: { id: 'r1', state: 'Queued', title: 't', attendees: [], tags: [], locales: 'nl-NL' } }));
  for (const path of pages) {
    await page.goto(`${base}${path}`);
    const form = page.locator('form[action="/.auth/logout"]');
    assert.equal(await form.getAttribute('method'), 'post', path);
    assert.equal(await form.getByRole('button', { name: 'Sign out' }).isVisible(), true, path);
  }
  await context.close();
});

test('the recording page stops polling and disables the form on 404', async () => {
  const { context, page } = await signedIn();
  await page.route('**/api/recordings/r1', (route) => route.fulfill({ status: 404 }));
  await page.goto(`${base}/recording.html?id=r1`);
  await page.waitForFunction(() => document.getElementById('title').disabled);
  assert.equal(await page.locator('#retry').isVisible(), false);
  await context.close();
});

test('Delete on the settings page asks to confirm and keeps the connection on Cancel', async () => {
  const { context, page } = await signedIn();
  let deleted = 0;
  await page.route('**/api/settings/speech', (route) => {
    if (route.request().method() === 'DELETE') { deleted++; return route.fulfill({ status: 204 }); }
    return route.fulfill({ json: { endpoint: 'https://x.cognitiveservices.azure.com/', keyLast4: '1234', updatedAt: '2026-12-01T10:00:00Z' } });
  });
  let message = '';
  page.on('dialog', (d) => { message = d.message(); d.dismiss(); });
  await page.goto(`${base}/settings.html`);
  await page.getByRole('button', { name: /delete/i }).click();
  assert.match(message, /Delete the Speech connection/);
  assert.equal(deleted, 0);
  await context.close();
});
