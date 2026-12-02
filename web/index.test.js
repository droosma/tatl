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
