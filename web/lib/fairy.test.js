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

import { celebrate } from './fairy.js';

// A button stand-in that records listeners and classes.
function fakeEl() {
  const l = {}; const cls = new Set();
  return {
    dataset: {}, textContent: 'Save', cls,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c) },
    addEventListener: (t, f) => { l[t] = f; }, removeEventListener: (t) => { delete l[t]; },
    fire: (animationName) => l.animationend?.({ animationName }), l,
  };
}
const motion = (reduce) => { globalThis.matchMedia = () => ({ matches: reduce }); };

test('celebrate adds the class and removes it on its own animationend', () => {
  motion(false);
  const el = fakeEl();
  celebrate('saved', el);
  assert.ok(el.cls.has('celebrate-saved'));
  assert.equal(el.textContent, '✓ Saved');
  el.fire('zip');
  assert.ok(el.cls.has('celebrate-saved'));
  el.fire('celebrate-saved');
  assert.equal(el.cls.size, 0);
  assert.equal(el.l.animationend, undefined);
});

test('celebrate under reduced motion sets the end state without the class', () => {
  motion(true);
  const el = fakeEl();
  celebrate('saved', el);
  assert.equal(el.cls.size, 0);
  assert.equal(el.textContent, '✓ Saved');
  const card = fakeEl();
  celebrate('caught', card);
  assert.equal(card.cls.size, 0);
  assert.equal(card.dataset.caught, '');
});

import { burst } from './fairy.js';

test('burst appends eight sparks spread evenly around the circle', () => {
  const made = [];
  globalThis.document = { createElement: () => { const n = { style: { setProperty: (k, v) => { n.vars = { ...n.vars, [k]: v }; } } }; made.push(n); return n; } };
  const host = { append: (...n) => { host.kids = n; } };
  const sparks = burst(host);
  assert.equal(sparks.length, 8);
  assert.deepEqual(host.kids, sparks);
  assert.deepEqual(sparks.map((s) => s.vars['--a']), [0, 45, 90, 135, 180, 225, 270, 315].map((d) => `${d}deg`));
  assert.ok(sparks.every((s) => s.className === 'spark'));
});
