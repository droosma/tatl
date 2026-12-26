import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { startPostgres } from './postgres.mjs';

const socket = (connection) => join(/^Host=([^;]+)/.exec(connection)[1], '.s.PGSQL.5432');
const connects = (path) => new Promise((resolve, reject) => {
  const client = createConnection(path, () => resolve(client.destroy()));
  client.on('error', reject);
});
const containers = (name) => execFileSync('docker', ['ps', '-a', '-q', '--filter', `name=${name}`], { encoding: 'utf8' }).trim();
const gone = async (name) => {
  for (const end = Date.now() + 30000; containers(name); await new Promise((r) => setTimeout(r, 200))) {
    assert.ok(Date.now() < end, `the container ${name} stays`);
  }
};

async function withDocker(script, check) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  try {
    const docker = join(dir, 'docker');
    writeFileSync(docker, `#!/bin/sh\n${script}\n`);
    chmodSync(docker, 0o755);
    await check(docker);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('two runs at the same time each get a Postgres without a network interface, and stop removes it', async () => {
  const both = await Promise.all([startPostgres(), startPostgres()]);
  try {
    assert.notEqual(socket(both[0].connection), socket(both[1].connection));
    for (const { name, connection } of both) {
      assert.equal(execFileSync('docker', ['inspect', '-f', '{{.HostConfig.NetworkMode}}', name], { encoding: 'utf8' }).trim(), 'none');
      await connects(socket(connection));
    }
  } finally {
    await Promise.all(both.map((p) => p.stop()));
  }
  for (const { name, connection } of both) {
    assert.equal(containers(name), '');
    assert.equal(existsSync(socket(connection)), false);
  }
});

for (const [when, kill] of [['while Postgres starts', 'created'], ['after Postgres is ready', 'ready']]) {
  test(`a run that is killed ${when} leaves no container`, async () => {
    const code = `import { startPostgres } from ${JSON.stringify(new URL('./postgres.mjs', import.meta.url).href)};
      const p = await startPostgres(); console.log(p.name); setInterval(() => {}, 1000);`;
    const run = spawn(process.execPath, ['--input-type=module', '-e', code], { detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
    const prefix = `tatl-e2e-pg-${run.pid}-`;
    if (kill === 'ready') await once(run.stdout, 'data');
    else for (const end = Date.now() + 60000; !containers(prefix); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < end, 'no container started');
    const sockets = execFileSync('docker', ['inspect', '-f', '{{range .Mounts}}{{if eq .Destination "/sock"}}{{.Source}}{{end}}{{end}}', containers(prefix)], { encoding: 'utf8' }).trim();
    process.kill(-run.pid, 'SIGKILL');
    await gone(prefix);
    rmSync(dirname(sockets), { recursive: true, force: true });
  });
}

test('a docker that refuses the run shows its message', async () => {
  await withDocker('echo "permission denied while trying to connect to the Docker daemon socket" >&2; exit 126', async (docker) => {
    await assert.rejects(startPostgres({ docker }), /Postgres did not start: docker run ended with code 126\n[\s\S]*permission denied/);
  });
});

test('a machine without docker says so', async () => {
  await assert.rejects(startPostgres({ docker: '/no/docker' }), /Postgres did not start: spawn \/no\/docker ENOENT/);
});

test('a Postgres that never gets ready ends after the time limit, with its output', async () => {
  await withDocker('echo "initdb: still busy"; exec cat >/dev/null', async (docker) => {
    await assert.rejects(startPostgres({ docker, seconds: 1 }), /it was not ready after 1 s\ninitdb: still busy/);
  });
});
