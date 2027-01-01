import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

// Runs one test file that uses the harness, with `dotnet` replaced by a node script. No Postgres, .NET or Chromium is used.
function harness(dotnet) {
  const dir = mkdtempSync(join(tmpdir(), 'tatl-harness-test-'));
  try {
    const temp = join(dir, 'temp');
    mkdirSync(temp);
    writeFileSync(join(dir, 'dotnet'), `#!${process.execPath}\n${dotnet}\n`);
    chmodSync(join(dir, 'dotnet'), 0o755);
    const file = join(dir, 'fixture.mjs');
    writeFileSync(file, `import { test } from 'node:test';\nimport '${new URL('harness.mjs', import.meta.url)}';\ntest('one', () => {});\n`);
    const env = { ...process.env, TMPDIR: temp, E2E_PG: 'unused', PIDS: join(dir, 'pids'), PLAYWRIGHT_BROWSERS_PATH: join(dir, 'none'), PATH: `${dir}${delimiter}${process.env.PATH}` };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--test', file], { env, encoding: 'utf8', timeout: 60000 });
    let pids = [];
    try { pids = readFileSync(env.PIDS, 'utf8').trim().split('\n').map(Number); } catch {}
    return { status: run.status, output: run.stdout + run.stderr, left: readdirSync(temp).filter((n) => n.startsWith('tatl-e2e-data-')), pids };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const alive = (pid) => {
  try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; }
};

test('a host that does not start is the reason of the failure, and no data folder stays', () => {
  const { status, output, left } = harness('process.exit(1);');
  assert.equal(status, 1, output);
  assert.match(output, /host exited before it was healthy/);
  assert.deepEqual(left, []);
});

test('a host that ignores the stop is killed with its application, and no data folder stays', () => {
  const { status, output, left, pids } = harness(`
    const { appendFileSync } = require('node:fs');
    process.on('SIGTERM', () => {});
    appendFileSync(process.env.PIDS, process.pid + '\\n');
    if (process.argv[2] === 'app') {
      const server = require('node:http').createServer((_, response) => response.end('ok'));
      server.listen(0, '127.0.0.1', () => console.log('Now listening on: http://127.0.0.1:' + server.address().port));
    } else {
      require('node:child_process').spawn(process.execPath, [__filename, 'app'], { stdio: 'inherit' });
      setInterval(() => {}, 1000);
    }`);
  assert.equal(status, 1, output);
  assert.match(output, /Executable doesn't exist/);
  assert.deepEqual(left, []);
  assert.equal(pids.length, 2, output);
  assert.deepEqual(pids.filter(alive), []);
});
