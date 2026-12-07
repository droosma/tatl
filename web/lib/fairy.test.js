import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountFairy } from './fairy.js';

// A small DOM stand-in: an svg clone with pose groups, wings and a host.
function fakeHost() {
  const groups = ['idle', 'wave', 'trail'].map((pose) => {
    const g = { dataset: { pose }, on: false };
    g.classList = { toggle: (_, v) => { g.on = v; } };
    return g;
  });
  const attrs = {};
  const el = {
    setAttribute: (k, v) => { attrs[k] = v; },
    querySelectorAll: () => groups,
    querySelector: (s) => s,
    cloneNode: () => el,
  };
  globalThis.document = { getElementById: () => ({ content: { firstElementChild: el } }) };
  const host = { replaceChildren: (n) => { host.child = n; } };
  return { host, groups, attrs, el };
}
const shown = (groups) => groups.filter((g) => g.on).map((g) => g.dataset.pose);

test('mountFairy sizes the svg, shows the first pose and returns the wings', () => {
  const { host, groups, attrs, el } = fakeHost();
  const f = mountFairy(host, { size: 40, pose: 'wave' });
  assert.equal(attrs.width, 40);
  assert.deepEqual(shown(groups), ['wave']);
  assert.equal(host.child, el);
  assert.deepEqual(f.wings, { up: '.wing-up', down: '.wing-down' });
});

test('setPose switches the visible pose group and an unknown pose falls back to idle', () => {
  const { host, groups } = fakeHost();
  const f = mountFairy(host);
  assert.deepEqual(shown(groups), ['idle']);
  f.setPose('trail');
  assert.deepEqual(shown(groups), ['trail']);
  f.setPose('nope');
  assert.deepEqual(shown(groups), ['idle']);
});
