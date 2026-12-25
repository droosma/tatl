import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { saved } from './light-boot.js';

test('a saved button reads Saved for a moment, then its label again, also after two saves', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const button = { dataset: {}, textContent: 'Save' };
  saved(button);
  saved(button);
  assert.equal(button.textContent, '✓ Saved');
  t.mock.timers.tick(2500);
  assert.equal(button.textContent, 'Save');
  assert.equal(button.dataset.label, undefined);
});

// A module of Spark that a page imports itself can be requested before the first paint.
test('no page and no other module imports a module of Spark', () => {
  const web = new URL('../', import.meta.url);
  const spark = /^lib\/light(-boot|-body|-flight|-moods|-wing)?\.js$/;
  const load = /(?:\bfrom\s*|\bimport\s*\(?\s*|\b(?:src|href)=)["'`][^"'`]*\blight(?:-body|-flight|-moods|-wing)?\.js/;
  const found = ['', 'lib/', 'lib/recording/']
    .flatMap((dir) => readdirSync(new URL(dir || '.', web)).map((file) => dir + file))
    .filter((file) => /\.(js|html)$/.test(file) && !file.endsWith('.test.js') && !spark.test(file) && file !== 'sw.js')
    .filter((file) => load.test(readFileSync(new URL(file, web), 'utf8')));
  assert.deepEqual(found, []);
});
