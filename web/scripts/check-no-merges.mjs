import { spawnSync } from 'node:child_process';

function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) fail(`Cannot run git: ${result.error.message}`);
  return result;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

const base = git('rev-parse', '--verify', '--quiet', 'origin/main^{commit}');
if (base.status !== 0) {
  fail(base.stderr.trim()
    || 'origin/main is not there, so the check for merge commits cannot run. Run "git fetch origin main", then verify again.');
}

const log = git('log', '--merges', '--format=%h %s', 'origin/main..HEAD');
if (log.status !== 0) fail(log.stderr.trim());

const merges = log.stdout.trim();
if (merges) {
  fail(`This branch holds merge commits. GitHub cannot rebase it onto main, so nobody can merge it.

${merges}

Run "git rebase origin/main", solve the conflicts, then verify again.`);
}
