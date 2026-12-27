import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const site = join(root, 'site');
const PAGES = ['index.html', 'privacystatement.html', 'termsofservice.html'];
const read = (file) => readFileSync(join(site, file), 'utf8');
const index = read('index.html');
const HOME = 'https://droosma.github.io/tatl/';

// GitHub Pages serves name.html at the address name, so a link without the ending leads to that file.
const fileOf = (path) => ['', './'].includes(path) ? 'index.html' : [path, `${path}.html`].find((file) => existsSync(join(site, file)));
const loaded = (html) => [...html.matchAll(/(?:\ssrc|\ssrcset|<link\s[^>]*href)="([^"]*)"/g)].map((m) => m[1]);
const meta = (name) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)">`).exec(index)?.[1];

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
    for (const address of loaded(html)) assert.ok(!address.includes('//') && existsSync(join(site, address)), address);
    assert.doesNotMatch(html, /<script|<iframe|\son[a-z]+=|javascript:/i);
    assert.doesNotMatch(read('style.css'), /url\(|@import/);
  });

  test(`${page}: the footer links to Privacy and Terms`, () => {
    const footer = html.slice(html.indexOf('<footer>'));
    assert.match(footer, /href="privacystatement">Privacy</);
    assert.match(footer, /href="termsofservice">Terms</);
  });
}

const LEGAL_OF_V050 = {
  'privacystatement.html': '4b5340cdc2ab5ac096bf64c30514cd0c1895626dfa8a96264af06ef7a1d5a1da',
  'termsofservice.html': '564a6819e58b6602246ee023a416c5b0ef57e738a7ba6c1794f40ae7c304fb83',
};
const words = (html) => html.match(/<title>.*?<\/title>|<meta name="description"[^>]*>|<main[\s\S]*<\/main>/g).join('');
const released = (page) => {
  try {
    return execFileSync('git', ['show', `v0.5.0:site/${page}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};

for (const [page, hash] of Object.entries(LEGAL_OF_V050)) {
  test(`${page}: the text is the text of v0.5.0`, () => {
    const before = released(page);
    if (before) assert.equal(words(read(page)), words(before));
    assert.equal(createHash('sha256').update(words(read(page))).digest('hex'), hash);
  });
}

test('the install line is the line of README.md', () => {
  const [, line] = /## Install on Proxmox[\s\S]*?```bash\n(.*)\n```/.exec(readFileSync(join(root, 'README.md'), 'utf8'));
  assert.equal(/<pre><code>(.*?)<\/code><\/pre>/.exec(index)[1], line);
});

test('a shared link shows a card: title, description and a picture of 1200 x 630 from this site', () => {
  assert.equal(meta('og:title'), /<title>(.*?)<\/title>/.exec(index)[1]);
  assert.equal(meta('og:description'), meta('description'));
  const address = meta('og:image');
  assert.ok(address.startsWith(HOME), address);
  const jpeg = readFileSync(join(site, address.slice(HOME.length)));
  let i = 2;
  while (![0xc0, 0xc2].includes(jpeg[i + 1])) i += 2 + jpeg.readUInt16BE(i + 2);
  assert.deepEqual([jpeg.readUInt16BE(i + 7), jpeg.readUInt16BE(i + 5)], [1200, 630]);
});

test('each picture in site/assets is used', () => {
  const used = [...PAGES.flatMap((page) => loaded(read(page))), meta('og:image').slice(HOME.length)];
  for (const file of readdirSync(join(site, 'assets'))) assert.ok(used.includes(`assets/${file}`), `${file} is not used`);
});

test('the whole page is at most 2.5 MB for one theme', () => {
  for (const [theme, other] of [['light', 'dark'], ['dark', 'light']]) {
    const files = new Set(['index.html', 'style.css', ...loaded(index).filter((file) => !new RegExp(`-${other}\\.`).test(file))]);
    const bytes = [...files].reduce((sum, file) => sum + statSync(join(site, file)).size, 0);
    assert.ok(bytes <= 2.5 * 1024 * 1024, `${theme}: ${bytes} bytes`);
  }
});

const frameTimes = (webp) => {
  const out = [];
  for (let i = 12; i < webp.length; i += 8 + webp.readUInt32LE(i + 4) + (webp.readUInt32LE(i + 4) % 2)) {
    if (webp.toString('latin1', i, i + 4) === 'ANMF') out.push(webp.readUIntLE(i + 20, 3));
  }
  return out;
};

for (const theme of ['light', 'dark']) {
  test(`the moving picture, ${theme}: 6 to 10 s, at most 600 KB, and a still picture under reduced motion`, () => {
    const moving = readFileSync(join(site, 'assets', `fairy-${theme}.webp`));
    assert.ok(moving.length <= 600 * 1024, `${moving.length} bytes`);
    const ms = frameTimes(moving).reduce((sum, t) => sum + t, 0);
    assert.ok(ms >= 6000 && ms <= 10000, `${ms} ms`);
    assert.deepEqual(frameTimes(readFileSync(join(site, 'assets', `fairy-still-${theme}.webp`))), []);
  });
}

test('under reduced motion the still picture stands where the moving one is', () => {
  const picture = /<picture>(?:(?!<\/picture>)[\s\S])*fairy-still[\s\S]*?<\/picture>/.exec(index)[0];
  const sources = [...picture.matchAll(/<source media="([^"]*)" srcset="([^"]*)">/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(sources, [
    ['(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)', 'assets/fairy-still-dark.webp'],
    ['(prefers-reduced-motion: reduce)', 'assets/fairy-still-light.webp'],
    ['(prefers-color-scheme: dark)', 'assets/fairy-dark.webp'],
  ]);
});
