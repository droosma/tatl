import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromShareSheet } from './share-origin.js';

const post = (site) => new Request('https://tatl.test/share', { method: 'POST', headers: site ? { 'Sec-Fetch-Site': site } : {} });

test('accepts the share sheet, the same origin and a browser without the header', () => {
  for (const site of ['none', 'same-origin', null]) assert.equal(fromShareSheet(post(site)), true, String(site));
});

test('refuses cross-site and same-site posts', () => {
  for (const site of ['cross-site', 'same-site']) assert.equal(fromShareSheet(post(site)), false, site);
});
