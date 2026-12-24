// The tokens of web/app.css keep their contrast in both themes (WCAG 2.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SKY, SHADE } from './backdrop.js';

const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const declarations = (body) => Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
const block = (pattern) => {
  const found = css.match(pattern);
  assert.ok(found, String(pattern));
  return declarations(found[1]);
};

const light = block(/^:root \{([^}]*)\}/m);
const dark = { ...light, ...block(/@media \(prefers-color-scheme: dark\) \{\s*:root \{([^}]*)\}/) };
// On a sheet the light theme washes with ink, so those washes are other colors.
const onSheet = { light: { ...light, ...block(/@media \(prefers-color-scheme: light\) \{\s*\.card[^{]*\{([^}]*)\}/) }, dark };

const MOODS = ['rest', 'listen', 'think', 'ask', 'done', 'trouble', 'sleep'];

function color(tokens, value) {
  const ref = value.match(/^var\((--[\w-]+)\)$/);
  if (ref) return color(tokens, tokens[ref[1]] ?? assert.fail(`no token ${ref[1]}`));
  const hex = value.match(/^#([0-9a-f]{6})$/i);
  if (hex) return [...[0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)), 1];
  const rgb = value.match(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/);
  if (rgb) return rgb.slice(1).map(Number);
  return assert.fail(`no color: ${value}`);
}

/** The color of a stack of grounds, the lowest first. A wash mixes with what is under it. */
const ground = (tokens, names) => names.map((n) => color(tokens, `var(${n})`))
  .reduce((under, [r, g, b, a]) => [r, g, b].map((c, i) => c * a + under[i] * (1 - a)), [0, 0, 0]);

const luminance = (rgb) => rgb.slice(0, 3)
  .map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);

function check(tokens, ink, grounds, least) {
  const [a, b] = [luminance(color(tokens, `var(${ink})`)), luminance(ground(tokens, grounds))];
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  assert.ok(ratio >= least, `${ink} on ${grounds.join(' + ')}: ${ratio.toFixed(2)} < ${least}`);
}

for (const [theme, tokens] of [['light', light], ['dark', dark]]) {
  test(`ink, muted and link are at least 4.5:1 on every ground, ${theme}`, () => {
    for (const ink of ['--ink', '--muted', '--link', '--text']) {
      for (const under of [['--ground'], ['--sheet'], ['--float'], ['--ground', '--surface-2'], ['--sheet', '--surface-2'], ['--ground', '--tone']]) {
        check(tokens, ink, under, 4.5);
      }
      for (const wash of ['--tone', '--tone-2', '--pick']) check(onSheet[theme], ink, ['--sheet', wash], 4.5);
    }
  });

  test(`each mood ink is at least 4.5:1 on ground, sheet and its own tint, ${theme}`, () => {
    for (const mood of MOODS) {
      for (const under of ['--ground', '--sheet', `--${mood}-tint`]) check(tokens, `--${mood}-ink`, [under], 4.5);
    }
  });

  test(`the old state colors and the primary button text are at least 4.5:1, ${theme}`, () => {
    for (const state of ['--info', '--attn', '--ok', '--danger']) {
      for (const under of ['--bg', '--surface', `${state}-bg`]) check(tokens, state, [under], 4.5);
    }
    for (const fill of ['--primary', '--primary-2']) check(tokens, '--on-primary', [fill], 4.5);
  });

  test(`the field edge is at least 3:1, ${theme}`, () => {
    for (const under of [['--ground'], ['--sheet'], ['--ground', '--surface-2'], ['--sheet', '--surface-2']]) {
      check(tokens, '--edge', under, 3);
    }
  });
}

test('ink, muted and link are at least 4.5:1 on every color of the ground', () => {
  for (const [theme, tokens] of [['light', light], ['dark', dark]]) {
    for (const [i, [, hex]] of SKY[theme].entries()) {
      for (const ink of ['--ink', '--muted', '--link']) check({ ...tokens, [`--sky-${i}`]: hex }, ink, [`--sky-${i}`], 4.5);
    }
  }
  // The shade darkens the end of the paper.
  const [r, g, b, a] = SHADE;
  const paper = { ...light, '--sky-end': SKY.light.at(-1)[1], '--shade': `rgb(${r} ${g} ${b} / ${a})` };
  for (const ink of ['--ink', '--muted', '--link']) check(paper, ink, ['--sky-end', '--shade'], 4.5);
});

test('each mood sets its ink, tint and light', () => {
  for (const mood of MOODS) {
    const set = block(new RegExp(`\\[data-mood="${mood}"\\]\\s*\\{([^}]*)\\}`));
    assert.deepEqual(set, { '--m-ink': `var(--${mood}-ink)`, '--m-tint': `var(--${mood}-tint)`, '--m-light': `var(--${mood}-light)` });
  }
});
