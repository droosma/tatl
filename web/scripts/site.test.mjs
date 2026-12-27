import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const site = join(import.meta.dirname, '..', '..', 'site');
const PAGES = ['index.html', 'privacystatement.html', 'termsofservice.html'];
const read = (file) => readFileSync(join(site, file), 'utf8');

// GitHub Pages serves name.html at the address name, so a link without the ending leads to that file.
const fileOf = (path) => ['', './'].includes(path) ? 'index.html' : [path, `${path}.html`].find((file) => existsSync(join(site, file)));

for (const page of PAGES) {
  const html = read(page);

  test(`${page}: each link of the site leads to a page and a part that exist`, () => {
    for (const [, href] of html.matchAll(/<a\s[^>]*href="([^"]*)"/g)) {
      if (href.startsWith('https://')) continue;
      const [path, part] = href.split('#');
      const file = path ? fileOf(path) : page;
      assert.ok(file, `${href} has no page`);
      if (part) assert.ok(read(file).includes(`id="${part}"`), `${href} has no part`);
    }
  });

  test(`${page}: the page loads nothing from another host and runs no script`, () => {
    const loaded = [...html.matchAll(/(?:\ssrc|\ssrcset|<link\s[^>]*href)="([^"]*)"/g)].map((m) => m[1]);
    for (const address of loaded) assert.ok(!address.includes('//') && existsSync(join(site, address)), address);
    assert.ok(!html.includes('<script'));
    assert.doesNotMatch(read('style.css'), /url\(|@import/);
  });

  test(`${page}: the footer links to Privacy and Terms`, () => {
    const footer = html.slice(html.indexOf('<footer>'));
    assert.match(footer, /href="privacystatement">Privacy</);
    assert.match(footer, /href="termsofservice">Terms</);
  });
}
