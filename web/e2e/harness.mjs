// Shared e2e harness: starts postgres (docker) and Tatl.Host, and launches Chromium.
import { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url).pathname;
// Ask the OS for a free port so parallel runs each get their own Host.
// shortcut: the port is free when closed, not reserved; a rare race remains.
const port = await new Promise((resolve, reject) => {
  const s = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});
export const base = `http://localhost:${port}`;
export let browser;
let host, container, dataDir;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// For a value that the page writes some time after a load or a click: runs `check` again until it passes.
// After `ms` the test fails with the assertion of the last try.
export async function until(check, ms = 10000) {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    try { return await check(); } catch (error) { if (Date.now() > end) throw error; }
  }
}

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
  host = spawn('dotnet', ['run', '--project', 'src/Tatl.Host', '--no-launch-profile'], {
    cwd: root,
    env: {
      ...process.env,
      ASPNETCORE_ENVIRONMENT: 'Development', ASPNETCORE_URLS: base,
      'Auth:FakeLogin:Enabled': 'true', 'Auth:AllowedUsers': 'github:1', 'Database:MigrateOnStart': 'true',
      'ConnectionStrings:Tatl': connection, 'Storage:DataRoot': dataDir, 'Web:Dir': `${root}web`,
    },
    stdio: 'inherit',
  });
  for (let i = 0; ; i++) {
    assert.equal(host.exitCode, null, 'host exited before it was healthy');
    try { if ((await fetch(`${base}/health`)).ok) break; } catch {}
    assert.ok(i < 120, 'host did not start');
    await sleep(500);
  }
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  host?.kill();
  if (container) execFileSync('docker', ['stop', container], { stdio: 'ignore' });
});

