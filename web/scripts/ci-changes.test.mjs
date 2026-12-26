import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';

const root = join(import.meta.dirname, '..', '..');
const script = join(root, '.github', 'scripts', 'changes.sh');
const repos = [];
after(() => repos.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A repository with a base commit that holds `before`, and a second commit made by `change`.
function repo(before, change) {
  const dir = mkdtempSync(join(tmpdir(), 'tatl-changes-'));
  repos.push(dir);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  const write = (file) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), `the text of ${file}\n`);
  };
  git('init', '-q');
  before.forEach(write);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  change({ git, write });
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'change');
  return { dir, base };
}

function decide({ dir, base }, event = 'pull_request') {
  const out = execFileSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { ...process.env, EVENT: event, BASE: base }, stdio: 'pipe' });
  return Object.fromEntries(out.trim().split('\n').map((line) => line.split('=')));
}

const changed = (...files) => repo([], ({ write }) => files.forEach(write));

const CASES = [
  ['only deploy', ['deploy/proxmox/install.sh', 'deploy/test/test-install.sh'], 'true', 'false'],
  ['only docs', ['docs/decisions.md', 'docs/design/mockup.html'], 'false', 'false'],
  ['only factory files', ['.factory/prompts/fix.md'], 'false', 'false'],
  ['only Markdown in the root', ['README.md', 'HANDOFF.md'], 'false', 'false'],
  ['deploy and web', ['deploy/proxmox/install.sh', 'web/lib/status.js'], 'true', 'true'],
  ['docs and the server', ['docs/decisions.md', 'src/Tatl.Host/Program.cs'], 'false', 'true'],
  ['an unknown folder', ['newthing/file.txt'], 'false', 'true'],
  ['Markdown outside the root', ['src/Tatl.Pipeline/Prompts/output-base.md'], 'false', 'true'],
  ['a folder that only starts like a safe one', ['docs-site/index.html'], 'false', 'true'],
  ['a safe folder name deeper down', ['web/docs/page.html'], 'false', 'true'],
  ['a name that git quotes', ['docs/caf\u00e9.md'], 'false', 'true'],
  ...['.github/workflows/ci.yml', 'web/sw.js', 'tests/a.cs', 'global.json', 'Directory.Build.props', 'Tatl.slnx']
    .map((file) => [file, [file], 'false', 'true']),
  ['an empty list', [], 'true', 'true'],
];

for (const [name, files, deploy, browser] of CASES) {
  test(`pull request, ${name}: deploy=${deploy} browser=${browser}`, () => {
    assert.deepEqual(decide(changed(...files)), { deploy, browser });
  });
}

test('a file renamed from web/ to docs/ needs the browser tests', () => {
  const renamed = repo(['web/lib/status.js'], ({ git }) => {
    mkdirSync(join(repos.at(-1), 'docs'));
    git('mv', 'web/lib/status.js', 'docs/status.js');
  });
  assert.deepEqual(decide(renamed), { deploy: 'false', browser: 'true' });
});

test('a file renamed out of deploy/ still needs the install test', () => {
  const renamed = repo(['deploy/a.sh'], ({ git }) => {
    mkdirSync(join(repos.at(-1), 'docs'));
    git('mv', 'deploy/a.sh', 'docs/a.sh');
  });
  assert.deepEqual(decide(renamed), { deploy: 'true', browser: 'false' });
});

for (const [name, base] of [['a base that does not exist', '1'.repeat(40)], ['the all-zero base', '0'.repeat(40)], ['no base', '']]) {
  test(`${name} runs everything`, () => {
    assert.deepEqual(decide({ dir: changed('docs/a.md').dir, base }), { deploy: 'true', browser: 'true' });
  });
}

test('a push always runs the browser tests', () => {
  assert.deepEqual(decide(changed('docs/a.md'), 'push'), { deploy: 'false', browser: 'true' });
});

// The step of the job `build`, as ci.yml has it.
const buildStep = /\n {2}build:\n[\s\S]*?\n {8}run: (.+)\n/.exec(readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8'))[1];

// changes, browser, test, e2e, passes
const RESULTS = [
  ['success', 'true', 'success', 'success', true],
  ['success', 'false', 'success', 'skipped', true],
  ['success', 'true', 'success', 'skipped', false],
  ['success', '', 'success', 'skipped', false],
  ['success', 'true', 'success', 'cancelled', false],
  ['success', 'false', 'success', 'cancelled', false],
  ['success', 'true', 'success', 'failure', false],
  ['success', 'false', 'success', 'failure', false],
  ['success', 'false', 'failure', 'skipped', false],
  ['success', 'true', 'cancelled', 'success', false],
  ['success', 'true', 'skipped', 'success', false],
  ['failure', '', 'success', 'skipped', false],
  ['failure', 'false', 'success', 'skipped', false],
  ['cancelled', '', 'success', 'skipped', false],
  ['skipped', '', 'success', 'skipped', false],
];

for (const [CHANGES, BROWSER, TEST, E2E, passes] of RESULTS) {
  test(`build ${passes ? 'passes' : 'fails'}: changes ${CHANGES}, browser '${BROWSER}', test ${TEST}, e2e ${E2E}`, () => {
    const { status } = spawnSync('bash', ['-e', '-c', buildStep], { env: { ...process.env, CHANGES, BROWSER, TEST, E2E } });
    assert.equal(status === 0, passes);
  });
}
