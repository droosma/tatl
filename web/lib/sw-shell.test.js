import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const list = /SHELL_FILES = \[([^\]]*)\]/.exec(readFileSync(new URL('sw.js', root), 'utf8'))[1];
const shell = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
const ls = (dir, keep) => readdirSync(new URL(dir, root)).filter(keep).map((f) => `/${dir}${f}`);
// The setup page is used once, on the home network, before there is an app to install: the service worker does not keep it.
const SETUP = ['/setup.html', '/setup.css', '/lib/setup-page.js'];

test('every SHELL_FILES entry exists under web/', () => {
  for (const f of shell) assert.ok(existsSync(new URL(f === '/' ? 'index.html' : f.slice(1), root)), f);
});

test('SHELL_FILES lists every page, lib module, icon, the stylesheets, manifest and tus', () => {
  const expected = [
    '/', '/app.css', '/manifest.webmanifest', '/vendor/tus.min.js',
    ...ls('', (f) => f.endsWith('.html')),
    ...ls('lib/', (f) => f.endsWith('.js') && !f.endsWith('.test.js')),
    ...ls('lib/recording/', (f) => f.endsWith('.js') && !f.endsWith('.test.js')),
    ...ls('css/', (f) => f.endsWith('.css')),
    ...ls('icons/', () => true),
  ];
  assert.deepEqual([...shell].sort(), expected.filter((f) => !SETUP.includes(f)).sort());
  assert.deepEqual(shell.filter((f) => SETUP.includes(f)), []);
});

test('every module a page or lib imports is in SHELL_FILES', () => {
  const sources = [...ls('', (f) => f.endsWith('.html')), ...ls('lib/', (f) => f.endsWith('.js') && !f.endsWith('.test.js')), ...ls('lib/recording/', (f) => f.endsWith('.js') && !f.endsWith('.test.js'))];
  for (const s of sources.filter((f) => !SETUP.includes(f))) {
    const text = readFileSync(new URL(s.slice(1), root), 'utf8');
    for (const m of text.matchAll(/(?:src="|from '|import\(')(\/[^"']+\.js)/g)) assert.ok(shell.includes(m[1]), `${s} loads ${m[1]}`);
  }
});
