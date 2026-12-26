// Shared e2e harness: starts postgres (docker) and Tatl.Host, and launches Chromium.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const root = new URL('../../', import.meta.url).pathname;
// The Host chooses its own port, so no other run can take it. `before` sets the address, so read `base` in a hook or a test only.
export let base;
export let browser;
// The connection string of the Postgres of this run.
export let database;
let host, container, dataDir;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The serious and critical axe faults of the page, each with the elements that have it.
export const faults = async (page) => (await new AxeBuilder({ page }).analyze()).violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`);

// For a value that the page writes some time after a load or a click: runs `check` again until it passes.
// After `ms` the test fails with the assertion of the last try.
export async function until(check, ms = 10000) {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    try { return await check(); } catch (error) { if (Date.now() > end) throw error; }
  }
}

// Waits until `fn`, an async function in the page, gives a true value. page.waitForFunction cannot: a promise counts as true.
export const holds = (page, fn, arg) => until(async () => {
  if (!await page.evaluate(fn, arg)) throw new Error(`not true in the page: ${fn}`);
});

const environment = (env) => ({
  ...process.env,
  ASPNETCORE_ENVIRONMENT: 'Development', ASPNETCORE_URLS: 'http://127.0.0.1:0', 'Database:MigrateOnStart': 'true', 'Web:Dir': `${root}web`,
  ...env,
});

/** A Tatl.Host with `env` on top of the shared settings, once it is healthy. The caller kills `host`. */
export async function startHost(env) {
  const host = spawn('dotnet', ['run', '--project', 'src/Tatl.Host', '--no-launch-profile'], {
    cwd: root, env: environment(env), stdio: ['inherit', 'pipe', 'inherit'],
  });
  let address;
  createInterface({ input: host.stdout }).on('line', (line) => {
    process.stdout.write(`${line}\n`);
    address ??= /Now listening on: (http:\S+)/.exec(line)?.[1];
  });
  try {
    for (let i = 0; ; i++) {
      assert.equal(host.exitCode, null, 'host exited before it was healthy');
      try { if (address && (await fetch(`${address}/health`)).ok) return { host, address }; } catch {}
      assert.ok(i < 120, 'host did not start');
      await sleep(500);
    }
  } catch (error) {
    host.kill();
    throw error;
  }
}

/** A new setup key from a host that runs with `env`, as tatl-setup asks for it. */
export const setupKey = (env) => execFileSync('dotnet', ['run', '--project', 'src/Tatl.Host', '--no-build', '--no-launch-profile', '--', 'setup-key'], {
  cwd: root, env: environment(env),
}).toString().trim().split('\n').pop();

before(async () => {
  let connection = process.env.E2E_PG;
  if (!connection) {
    container = execFileSync('docker', ['run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=pw', '-p', '127.0.0.1::5432', 'postgres:17-alpine']).toString().trim();
    const hostPort = execFileSync('docker', ['port', container, '5432']).toString().trim().split('\n')[0].split(':').pop();
    for (let i = 0; i < 60; i++) {
      try { execFileSync('docker', ['exec', container, 'pg_isready', '-U', 'postgres'], { stdio: 'ignore' }); break; } catch { await sleep(500); }
    }
    connection = `Host=127.0.0.1;Port=${hostPort};Username=postgres;Password=pw;Database=postgres`;
  }
  dataDir = execFileSync('mktemp', ['-d']).toString().trim();
  database = connection;
  ({ host, address: base } = await startHost({
    'Auth:FakeLogin:Enabled': 'true', 'Auth:AllowedUsers': 'github:1',
    'ConnectionStrings:Tatl': connection, 'Storage:DataRoot': dataDir,
  }));
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  host?.kill();
  if (container) execFileSync('docker', ['stop', container], { stdio: 'ignore' });
});

