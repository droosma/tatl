import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { split } from './run.mjs';

const files = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.e2e.mjs'));

// A copy of the runner beside fake test files, so no browser starts.
function run(fakes, args = []) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-run-'));
  try {
    mkdirSync(join(dir, 'e2e'));
    copyFileSync(join(import.meta.dirname, 'run.mjs'), join(dir, 'e2e', 'run.mjs'));
    for (const [name, code] of Object.entries(fakes)) writeFileSync(join(dir, 'e2e', name), `console.log('ran ${name}'); process.exit(${code});`);
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(dir, 'e2e', 'run.mjs'), ...args], { encoding: 'utf8' });
    return { status, stderr, ran: [...stdout.matchAll(/^ran (\S+)$/gm)].map((m) => m[1]) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('four parts together hold every file exactly once', () => {
  const parts = split(files, 4);
  assert.equal(parts.length, 4);
  assert.ok(parts.every((part) => part.length > 0));
  assert.deepEqual(parts.flat().sort(), [...files].sort());
});

test('a file without a known time is in a part', () => {
  assert.deepEqual(split([...files, 'brand-new.e2e.mjs'], 4).flat().filter((f) => f === 'brand-new.e2e.mjs'), ['brand-new.e2e.mjs']);
});

test('the runner finds every e2e file, and the parts run each one once', () => {
  const fakes = { 'a.e2e.mjs': 0, 'b.e2e.mjs': 0, 'c.e2e.mjs': 0, 'settings.e2e.mjs': 0, 'helper.mjs': 0 };
  const expected = ['a.e2e.mjs', 'b.e2e.mjs', 'c.e2e.mjs', 'settings.e2e.mjs'];
  assert.deepEqual(run(fakes).ran, expected);
  assert.deepEqual([1, 2, 3, 4].flatMap((part) => run(fakes, ['--shard', `${part}/4`]).ran).sort(), expected);
});

test('the runner stops with a failure when a file fails', () => {
  const { status, ran } = run({ 'a.e2e.mjs': 0, 'b.e2e.mjs': 1, 'c.e2e.mjs': 0 });
  assert.equal(status, 1);
  assert.deepEqual(ran, ['a.e2e.mjs', 'b.e2e.mjs']);
});

test('a wrong --shard value stops with an error and runs nothing', () => {
  for (const args of [['--shard'], ['--shard', '0/4'], ['--shard', '5/4'], ['--shard', '2'], ['--shard', 'a/b'], ['--shard=2/4'], ['--shrad', '2/4']]) {
    const { status, stderr, ran } = run({ 'a.e2e.mjs': 0 }, args);
    assert.notEqual(status, 0, args.join(' '));
    assert.match(stderr, /wrong arguments/, args.join(' '));
    assert.deepEqual(ran, [], args.join(' '));
  }
});
