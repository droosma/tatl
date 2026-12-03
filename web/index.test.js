import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('index.html has a title', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /<title>Tatl<\/title>/);
});

test('index.html links to GitHub sign-in and shows the user', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /\/\.auth\/login\/github/);
  assert.match(html, /\/\.auth\/me/);
  assert.match(html, /displayName/);
});

test('index.html lists recordings and links to the form', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /\/api\/recordings/);
  assert.match(html, /recording\.html\?id=/);
});

test('index.html shows a state badge', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /badge/);
});

test('index.html handles 403 with the allow-list message and a sign-out link', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /status === 403/);
  assert.match(html, /not on the allow-list/);
  assert.match(html, /\/\.auth\/logout/);
});

test('every page has a sign-out link, and Delete asks to confirm', () => {
  for (const page of ['index.html', 'recording.html', 'settings.html']) {
    assert.match(readFileSync(new URL('./' + page, import.meta.url), 'utf8'), /\/\.auth\/logout/, page);
  }
  assert.match(readFileSync(new URL('./settings.html', import.meta.url), 'utf8'), /confirm\(/);
});

test('recording.html stops polling on 401 and 404 and disables the form', () => {
  const html = readFileSync(new URL('./recording.html', import.meta.url), 'utf8');
  assert.match(html, /res\.status === 401 \|\| res\.status === 404/);
  assert.match(html, /setFormEnabled\(false\)/);
  assert.match(html, /\$\('retry'\)\.disabled = true/);
});

test('sign-out is a POST form, because GET /.auth/logout does not sign out', () => {
  for (const page of ['index.html', 'recording.html', 'settings.html']) {
    assert.match(readFileSync(new URL('./' + page, import.meta.url), 'utf8'), /<form method="post" action="\/\.auth\/logout"/, page);
  }
});
