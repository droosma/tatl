// Runs every *.e2e.mjs in this folder, one after the other, each in its own node process.
// `--shard 2/4` runs one of four parts, split by time. CI runs the parts side by side.
import { spawnSync } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// Seconds of the slowest files, from `# duration_ms` in the log of a green run on main.
const SECONDS = {
  'settings.e2e.mjs': 188, 'pages.e2e.mjs': 134, 'bulk.e2e.mjs': 80, 'progress.e2e.mjs': 47,
  'words.e2e.mjs': 46, 'read.e2e.mjs': 39, 'layout.e2e.mjs': 37, 'share.e2e.mjs': 31,
  'first-paint.e2e.mjs': 28, 'signin.e2e.mjs': 27, 'reactions.e2e.mjs': 26, 'blocked.e2e.mjs': 21,
  'walk.e2e.mjs': 21, 'questions.e2e.mjs': 20,
};
const OTHER_SECONDS = 15;

// Longest first, always into the lightest part.
export function split(files, count) {
  const seconds = (file) => SECONDS[file] ?? OTHER_SECONDS;
  const parts = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a) || a.localeCompare(b))) {
    const part = parts.reduce((lightest, p) => (p.total < lightest.total ? p : lightest));
    part.files.push(file);
    part.total += seconds(file);
  }
  return parts.map((p) => p.files);
}

function select(files, args) {
  if (args.length === 0) return files;
  const [, part, count] = (args.length === 2 && args[0] === '--shard' && /^(\d+)\/(\d+)$/.exec(args[1])) || [];
  if (!(Number(part) >= 1 && Number(part) <= Number(count))) {
    throw new Error(`wrong arguments "${args.join(' ')}": use --shard <part>/<count>, for example --shard 2/4`);
  }
  return split(files, Number(count))[part - 1];
}

function main() {
  const files = select(readdirSync(import.meta.dirname).filter((f) => f.endsWith('.e2e.mjs')).sort(), process.argv.slice(2));
  if (files.length === 0) throw new Error('no browser test to run');
  for (const file of files) {
    console.log(`# file ${file}`);
    const { status } = spawnSync(process.execPath, [join('e2e', file)], { cwd: join(import.meta.dirname, '..'), stdio: 'inherit' });
    if (status !== 0) {
      console.error(`failed: ${file}`);
      process.exit(status || 1);
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) main();
