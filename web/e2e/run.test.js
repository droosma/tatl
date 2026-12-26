import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { choose, split, TESTS } from './run.mjs';

const files = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.e2e.mjs'));

// A copy of the runner beside fake test files, so no browser starts.
function run(fakes, args = [], { env = {}, tools = {}, project = false } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'e2e-run-'));
  const dir = join(top, 'web');
  try {
    mkdirSync(join(dir, 'e2e'), { recursive: true });
    mkdirSync(join(top, 'tools'));
    for (const [name, script] of Object.entries(tools)) writeFileSync(join(top, 'tools', name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    if (project) mkdirSync(join(top, 'src', 'Tatl.Host'), { recursive: true });
    copyFileSync(join(import.meta.dirname, 'run.mjs'), join(dir, 'e2e', 'run.mjs'));
    for (const [name, code] of Object.entries(fakes)) writeFileSync(join(dir, 'e2e', name), `console.log('ran ${name}'); ${typeof code === 'number' ? `process.exit(${code});` : code}`);
    const { E2E_PG, ...inherited } = process.env;
    const { status, stdout, stderr } = spawnSync(process.execPath, [join(dir, 'e2e', 'run.mjs'), ...args], {
      encoding: 'utf8', env: { ...inherited, PATH: `${join(top, 'tools')}:${inherited.PATH}`, ...env },
    });
    return { status, stdout, stderr, ran: [...stdout.matchAll(/^ran (\S+)$/gm)].map((m) => m[1]) };
  } finally {
    rmSync(top, { recursive: true, force: true });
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

test('a failed file does not stop the run, and the end names it', () => {
  const { status, stderr, ran } = run({ 'a.e2e.mjs': 0, 'b.e2e.mjs': 1, 'c.e2e.mjs': 0 });
  assert.equal(status, 1);
  assert.deepEqual(ran, ['a.e2e.mjs', 'b.e2e.mjs', 'c.e2e.mjs']);
  assert.equal(stderr, '# 1 of 3 test files failed\nfailed: b.e2e.mjs\n');
});

test('each failed file is in the list, also one that a signal ended', () => {
  const { status, stderr, ran } = run({ 'a.e2e.mjs': "process.kill(process.pid, 'SIGKILL');", 'b.e2e.mjs': 0, 'c.e2e.mjs': 7 });
  assert.equal(status, 1);
  assert.deepEqual(ran, ['a.e2e.mjs', 'b.e2e.mjs', 'c.e2e.mjs']);
  assert.equal(stderr, '# 2 of 3 test files failed\nfailed: a.e2e.mjs\nfailed: c.e2e.mjs\n');
});

test('a wrong --shard value stops with an error and runs nothing', () => {
  for (const args of [['--shard'], ['--shard', '0/4'], ['--shard', '5/4'], ['--shard', '2'], ['--shard', 'a/b'], ['--shard=2/4'], ['--shrad', '2/4']]) {
    const { status, stderr, ran } = run({ 'a.e2e.mjs': 0 }, args);
    assert.notEqual(status, 0, args.join(' '));
    assert.match(stderr, /wrong arguments/, args.join(' '));
    assert.deepEqual(ran, [], args.join(' '));
  }
});

const chosen = (...changed) => choose(changed, files);
const fixed = ['header.e2e.mjs', 'first-paint.e2e.mjs', 'layout.e2e.mjs'];

test('a changed page module or test file chooses its tests', () => {
  assert.deepEqual(chosen('web/lib/users-page.js'), { run: ['users.e2e.mjs'], left: [] });
  assert.deepEqual(chosen('web/e2e/walk.e2e.mjs'), { run: ['walk.e2e.mjs'], left: [] });
  assert.deepEqual(chosen('web/e2e/deleted.e2e.mjs'), { run: [], left: [] });
});

test('a shared file, the harness, server code and an unknown module give the fixed set', () => {
  for (const path of ['web/app.css', 'web/css/parts.css', 'web/sw.js', 'web/lib/light.js', 'web/e2e/harness.mjs', 'src/Tatl.Host/TatlLive.cs', 'web/lib/brand-new.js']) {
    assert.deepEqual(chosen(path), { run: fixed, left: [] }, path);
  }
});

test('docs, unit tests and files outside web/ and src/ choose no test', () => {
  assert.deepEqual(chosen('DESIGN.md', 'docs/design/tokens.css', 'web/vendor/README.md', 'web/lib/walk.test.js', 'tests/Tatl.Tests/A.cs', 'factory.toml'), { run: [], left: [] });
});

test('each test file fits in the limit, so that a change of it runs it', () => {
  for (const file of files) assert.deepEqual(chosen(`web/e2e/${file}`).run.filter((f) => f === file), [file], file);
});

test('a change of one page runs the tests of that page', () => {
  assert.deepEqual(chosen('web/recording.html').run, ['recording-view.e2e.mjs', 'read.e2e.mjs']);
  assert.deepEqual(chosen('web/types.html'), { run: ['settings-types.e2e.mjs', 'parts.e2e.mjs'].sort(), left: [] });
  assert.deepEqual(chosen('web/settings.html').run, ['settings.e2e.mjs', 'settings-sections.e2e.mjs', 'parts.e2e.mjs', 'settings-types.e2e.mjs']);
  assert.deepEqual(chosen('web/lib/settings-connections.js').run, ['settings.e2e.mjs', 'parts.e2e.mjs', 'settings-test-phone.e2e.mjs']);
});

test('a change of the drawing of Spark runs the test of the sign-in page', () => {
  for (const module of ['light-body', 'light-flight', 'light-moods', 'light-wing']) {
    assert.deepEqual(chosen(`web/lib/${module}.js`), { run: ['signin.e2e.mjs', 'light.e2e.mjs'], left: [] }, module);
  }
});

test('over the limit, the changed test files stay, then the shortest', () => {
  assert.deepEqual(chosen('web/lib/settings-connections.js').left, ['settings-test-desktop.e2e.mjs']);
  assert.deepEqual(chosen('web/e2e/pages.e2e.mjs', 'web/lib/recording/read.js', 'web/lib/top-title.js'), {
    run: ['pages.e2e.mjs', 'header.e2e.mjs'],
    left: ['read.e2e.mjs'],
  });
});

test('each page, module and style sheet has an entry, and each entry names files that exist', () => {
  const web = join(import.meta.dirname, '..');
  const sources = ['', 'css', 'lib', 'lib/recording'].flatMap((dir) =>
    readdirSync(join(web, dir))
      .filter((f) => /\.(js|css|html)$/.test(f) && !f.endsWith('.test.js'))
      .map((f) => (dir ? `${dir}/${f}` : f)));
  assert.deepEqual(sources.filter((f) => !TESTS[f]), [], 'add the file to TESTS in e2e/run.mjs');
  assert.deepEqual(Object.keys(TESTS).filter((f) => !existsSync(join(web, f))), [], 'remove the entry from TESTS');
  assert.deepEqual([...new Set(Object.values(TESTS).flat())].filter((name) => !files.includes(`${name}.e2e.mjs`)), []);
});

test('--changed runs the tests of committed and new files, and --list runs nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-changed-'));
  try {
    const git = (...args) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir }).status, 0, args.join(' '));
    const write = (path, text) => writeFileSync(join(dir, path), text);
    mkdirSync(join(dir, 'web', 'e2e'), { recursive: true });
    mkdirSync(join(dir, 'web', 'lib'));
    copyFileSync(join(import.meta.dirname, 'run.mjs'), join(dir, 'web', 'e2e', 'run.mjs'));
    for (const name of ['users', 'walk', 'bulk']) write(`web/e2e/${name}.e2e.mjs`, `console.log('ran ${name}');`);
    const changed = (...args) => spawnSync(process.execPath, [join(dir, 'web', 'e2e', 'run.mjs'), '--changed', 'main', ...args], { encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('switch', '-q', '-c', 'work');
    assert.match(changed().stdout, /no browser test to run/);
    write('web/lib/users-page.js', '1');
    git('add', '.');
    git('commit', '-q', '-m', 'page');
    write('web/lib/walk.js', '1');
    const listed = changed('--list');
    assert.equal(listed.status, 0, listed.stderr);
    assert.match(listed.stdout, /chosen: walk.*\n.*chosen: users/);
    assert.doesNotMatch(listed.stdout, /^ran /m);
    const ran = changed();
    assert.equal(ran.status, 0, ran.stderr);
    assert.deepEqual([...ran.stdout.matchAll(/^ran (\S+)$/gm)].map((m) => m[1]), ['walk', 'users']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A promise counts as true, so such a wait passes at once and checks nothing (#723). Use `until` of harness.mjs.
test('no waitForFunction gets a function that returns a promise', () => {
  const bad = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.mjs'))
    .filter((f) => /waitForFunction\(\s*(async\b|(\(\)\s*=>\s*)?import\()/.test(readFileSync(join(import.meta.dirname, f), 'utf8')));
  assert.deepEqual(bad, []);
});

// The paths under web/ that a script loads at its start, and the ones that it loads later with import().
function loads(web, file) {
  const code = readFileSync(join(web, file), 'utf8');
  const path = (spec) => (spec.startsWith('/') ? spec.slice(1) : posix.join(posix.dirname(file), spec));
  const statics = [...code.matchAll(/^(?:import|export)\b(?:[^'";]*?\bfrom)?\s*['"]([./][^'"]+)['"]/gm)].map((m) => path(m[1]));
  // `by` is the exported function that holds the import(), when one does: only its importers load the target.
  const later = code.split('\n').flatMap((line) => {
    const by = /^export const (\w+) = (?:async )?\([^)]*\) =>/.exec(line)?.[1];
    return [...line.matchAll(/(?<!@type \{)\bimport\(\s*['"]([./][^'"]+)['"]\s*\)/g)].map((m) => ({ to: path(m[1]), by }));
  });
  return { code, statics, later };
}

test('a module that a page loads with import() names a test of that page', () => {
  const web = join(import.meta.dirname, '..');
  const pages = readdirSync(web).filter((f) => f.endsWith('.html')).map((page) => {
    const scripts = [...readFileSync(join(web, page), 'utf8').matchAll(/<script type="module" src="\/([^"]+)"/g)].map((m) => m[1]);
    const modules = new Map();
    const queue = [...scripts];
    for (const file of queue) {
      if (modules.has(file)) continue;
      const module = loads(web, file);
      modules.set(file, module);
      queue.push(...module.statics, ...module.later.map((l) => l.to));
    }
    const first = new Set(scripts);
    for (const file of first) for (const to of modules.get(file).statics) first.add(to);
    return { page, modules, first };
  }).filter((p) => p.modules.size > 0);
  const targets = new Map();
  for (const { page, modules, first } of pages) {
    for (const { later } of modules.values()) {
      for (const { to, by } of later) {
        if (by && ![...modules.values()].some((m) => new RegExp(`^import\\s*\\{[^}]*\\b${by}\\b`, 'm').test(m.code))) continue;
        targets.set(to, (targets.get(to) ?? new Set()).add(page));
      }
    }
  }
  const missing = [];
  for (const [to, askers] of targets) {
    // A module that each page has, from its start or with import(), is not of one page: its own tests own it.
    // The setup page is before the first sign-in and has none of the modules of a signed-in page, so it does not count here.
    if (pages.every((p) => p.page === 'setup.html' || p.first.has(to) || askers.has(p.page))) continue;
    for (const { page, first } of pages) if (askers.has(page) && !first.has(to) && !TESTS[page].some((t) => TESTS[to].includes(t))) missing.push(`${to}: no test of ${page}`);
  }
  assert.deepEqual(missing, [], 'add a test of the page to the entry in TESTS in e2e/run.mjs');
});

const HAS_NAMESPACE = spawnSync('unshare', ['--map-current-user', '--keep-caps', '--net', 'ip', 'link', 'add', 'e2e0', 'type', 'dummy']).status === 0;

test('a test file sees only the two interfaces of its own network', { skip: !HAS_NAMESPACE && 'this machine allows no network namespace' }, () => {
  const { status, stdout } = run({ 'a.e2e.mjs': `import('node:os').then((os) => console.log('sees ' + Object.keys(os.networkInterfaces()).sort()));` });
  assert.equal(status, 0);
  assert.match(stdout, /^sees e2e0,lo$/m);
});

test('a machine that refuses a network namespace says why and still runs the tests', () => {
  const { status, stdout, ran } = run({ 'a.e2e.mjs': 0 }, [], { tools: { unshare: 'echo "unshare: write failed /proc/self/uid_map: Operation not permitted" >&2; exit 1' } });
  assert.equal(status, 0);
  assert.deepEqual(ran, ['a.e2e.mjs']);
  assert.match(stdout, /^# no private network here, .*: unshare: write failed .*Operation not permitted$/m);
});

test('a database from E2E_PG keeps the tests on the network of the machine', () => {
  const { stdout, ran } = run({ 'a.e2e.mjs': 0 }, [], { env: { E2E_PG: 'Host=127.0.0.1' }, tools: { unshare: 'exit 99' } });
  assert.deepEqual(ran, ['a.e2e.mjs']);
  assert.match(stdout, /^# no private network: E2E_PG is set/m);
});

test('a Host that does not build stops the run before the first test', () => {
  const { status, stderr, ran } = run({ 'a.e2e.mjs': 0 }, [], { project: true, tools: { unshare: 'exit 0', dotnet: 'exit 1' } });
  assert.equal(status, 1);
  assert.deepEqual(ran, []);
  assert.match(stderr, /the build of Tatl\.Host failed, so no browser test ran/);
});
