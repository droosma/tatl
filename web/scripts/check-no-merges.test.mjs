import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('check-no-merges.mjs', import.meta.url));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tatl-merges-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function repository(t) {
  const dir = directory(t);
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' });
  const commit = name => {
    writeFileSync(join(dir, name), name);
    git('add', name);
    git('commit', '-m', name);
  };
  git('init', '--initial-branch=main');
  commit('first');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  return { dir, git, commit };
}

function mergeMain({ git, commit }) {
  git('switch', '-c', 'work');
  commit('work');
  git('switch', 'main');
  commit('later');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  git('switch', 'work');
  git('merge', '--no-ff', '-m', 'Merge main into work', 'main');
}

function check(dir, extra = {}) {
  return spawnSync(process.execPath, [script], { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' });
}

function passes(dir) {
  const result = check(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
}

function refuses(result, message) {
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
}

test('passes on main itself', t => {
  passes(repository(t).dir);
});

test('passes on a branch without commits', t => {
  const repo = repository(t);
  repo.git('switch', '-c', 'work');
  passes(repo.dir);
});

test('passes on a branch without a merge when origin/main is older', t => {
  const repo = repository(t);
  repo.git('switch', '-c', 'work');
  repo.commit('one');
  repo.commit('two');
  passes(repo.dir);
});

test('refuses a merge of main, names it and says how to correct it', t => {
  const repo = repository(t);
  mergeMain(repo);
  const hash = repo.git('rev-parse', '--short', 'HEAD').trim();

  const result = check(repo.dir);

  refuses(result, new RegExp(`${hash} Merge main into work`));
  assert.match(result.stderr, /git rebase origin\/main.*solve the conflicts.*verify again/);
});

test('passes after the merge was rebased away', t => {
  const repo = repository(t);
  mergeMain(repo);
  repo.git('rebase', 'origin/main');
  passes(repo.dir);
});

test('says to fetch when origin/main is not there', t => {
  const repo = repository(t);
  repo.git('update-ref', '-d', 'refs/remotes/origin/main');
  refuses(check(repo.dir), /origin\/main is not there.*git fetch origin main/);
});

test('shows the message of git outside a repository', t => {
  const dir = directory(t);
  refuses(check(dir, { GIT_CEILING_DIRECTORIES: tmpdir() }), /not a git repository/);
});

test('says when git cannot run', t => {
  refuses(check(repository(t).dir, { PATH: '' }), /Cannot run git/);
});
