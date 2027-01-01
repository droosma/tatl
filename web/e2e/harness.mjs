// Shared e2e harness: starts postgres (docker) and Tatl.Host, and launches Chromium.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { startPostgres } from './postgres.mjs';

const root = new URL('../../', import.meta.url).pathname;
// The Host chooses its own port, so no other run can take it. `before` sets the address, so read `base` in a hook or a test only.
export let base;
export let browser;
// The connection string of the Postgres of this run.
export let database;
let host, postgres, dataDir;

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

async function stopHost(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const ended = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  const timer = setTimeout(() => {
    spawnSync('pkill', ['-KILL', '-P', String(child.pid)]);
    child.kill('SIGKILL');
  }, 10000);
  await ended;
  clearTimeout(timer);
}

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
    await stopHost(host);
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
    postgres = await startPostgres();
    connection = postgres.connection;
  }
  dataDir = mkdtempSync(join(tmpdir(), 'tatl-e2e-data-'));
  database = connection;
  ({ host, address: base } = await startHost({
    'Auth:FakeLogin:Enabled': 'true', 'Auth:AllowedUsers': 'github:1',
    'ConnectionStrings:Tatl': connection, 'Storage:DataRoot': dataDir,
  }));
  browser = await chromium.launch();
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    await stopHost(host);
    try {
      await postgres?.stop();
    } finally {
      if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    }
  }
});

