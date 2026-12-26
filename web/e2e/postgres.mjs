import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, chmodSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT = 'exec 3<&0; docker-entrypoint.sh postgres -c listen_addresses= -c unix_socket_directories=/var/run/postgresql,/sock 2>&1 & cat <&3 >/dev/null & wait -n';
const READY = /init process complete[\s\S]*ready to accept connections/;

export async function startPostgres({ docker = 'docker', seconds = 120 } = {}) {
  const dir = mkdtempSync('/tmp/tatl-pg-');
  const sockets = join(dir, 'sock');
  mkdirSync(sockets);
  chmodSync(sockets, 0o777);
  const log = join(dir, 'log');
  const out = openSync(log, 'w');
  const name = `tatl-e2e-pg-${process.pid}-${randomBytes(4).toString('hex')}`;
  const run = spawn(docker, ['run', '--rm', '-i', '--network', 'none', '--name', name, '-e', 'POSTGRES_PASSWORD=pw',
    '-v', `${sockets}:/sock`, '--entrypoint', 'bash', 'postgres:17-alpine', '-c', SCRIPT], { detached: true, stdio: ['pipe', out, out] });
  closeSync(out);
  run.stdin.on('error', () => {});
  let failure;
  const exited = new Promise((resolve) => {
    run.on('error', (error) => { failure = error.message; resolve(); });
    run.on('exit', (code) => { failure = `docker run ended with code ${code}`; resolve(); });
  });
  const stop = async () => {
    run.stdin.end();
    await exited;
    rmSync(dir, { recursive: true, force: true });
  };
  for (const end = Date.now() + seconds * 1000; ; await new Promise((r) => setTimeout(r, 100))) {
    const output = readFileSync(log, 'utf8');
    if (!failure && READY.test(output)) return { name, connection: `Host=${sockets};Username=postgres;Password=pw;Database=postgres`, stop };
    if (failure || Date.now() > end) {
      const reason = failure ?? `it was not ready after ${seconds} s`;
      await stop();
      throw new Error(`Postgres did not start: ${reason}\n${output.slice(-2000)}`);
    }
  }
}
