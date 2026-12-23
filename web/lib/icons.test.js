import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { pose } from './status.js';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', root), 'utf8'));
const size = (file) => {
  const png = readFileSync(file);
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
};

test('each manifest icon is a PNG of the declared size', () => {
  for (const i of manifest.icons) {
    assert.equal(size(new URL(i.src.slice(1), root)), i.sizes, i.src);
  }
});

test('apple-touch-icon is 180x180', () => {
  assert.equal(size(new URL('icons/apple-touch-icon.png', root)), '180x180');
});

test('manifest has separate any, maskable and monochrome icons', () => {
  const purposes = manifest.icons.map((i) => i.purpose);
  for (const p of ['any', 'maskable', 'monochrome']) assert.ok(purposes.includes(p), p);
  assert.ok(!purposes.includes('any maskable'));
});

test('SVG icons contain nothing the CSP blocks', () => {
  const dir = new URL('icons/', root);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.svg'))) {
    assert.doesNotMatch(readFileSync(new URL(f, dir), 'utf8'), /<script|<style|style=|href="http/, f);
  }
});

test('fairy pose SVGs are 96x96 decoration with nothing the CSP blocks', () => {
  const dir = new URL('icons/', root);
  for (const n of ['idle', 'listen', 'scribble', 'scroll', 'wave', 'loop']) {
    const f = `fairy-${n}.svg`;
    const svg = readFileSync(new URL(f, dir), 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 96 96">/, f);
    assert.doesNotMatch(svg, /<script|<style|style=|href="http|role=/, f);
  }
});

test('chevron SVGs parse and hold no style or script', () => {
  for (const f of ['glyph-chevron.svg', 'glyph-chevron-dark.svg']) {
    const svg = readFileSync(new URL(`icons/${f}`, root), 'utf8');
    assert.match(svg, /^<svg [^>]*viewBox="0 0 24 24"[^>]*>[\s\S]*<\/svg>\s*$/, f);
    assert.doesNotMatch(svg, /<script|<style|style=/, f);
  }
});

test('profile menu glyphs are plain SVG paths', () => {
  for (const n of ['profile', 'settings', 'signout', 'users']) {
    const svg = readFileSync(new URL(`icons/glyph-${n}.svg`, root), 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24">[\s\S]*<\/svg>\s*$/, n);
    assert.doesNotMatch(svg, /<script|<style|style=/, n);
  }
});

test('every pose() result has an icon file and a service worker shell entry', () => {
  const sw = readFileSync(new URL('sw.js', root), 'utf8');
  const poses = new Set();
  for (const tone of ['you', 'attn', 'work', 'done', 'fail', undefined])
    for (const step of [0, 1, 2, 3, 4, 5, 6])
      for (const busy of [true, false]) poses.add(pose({ tone, step, busy }));
  assert.ok(poses.has('idle'));
  for (const p of poses) {
    assert.ok(readdirSync(new URL('icons/', root)).includes(`fairy-${p}.svg`), p);
    assert.ok(sw.includes(`'/icons/fairy-${p}.svg'`), p);
  }
});
