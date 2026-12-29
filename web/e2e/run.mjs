// Runs every *.e2e.mjs in this folder, one after the other, each in its own node process. A failed file does not stop
// the run: the failed files are listed at the end.
// Each file runs in a network of its own where the machine allows it, so Chromium sees no change of the machine.
// `--shard 2/4` runs one of four parts, split by time. CI runs the parts side by side.
// `--changed origin/main` runs only the tests of the files that differ from the merge base with that
// branch, committed or not: the verify step. `--list` prints that choice and runs nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

// Seconds of each file, from `# duration_ms` in the log of a green run on main.
const SECONDS = {
  'pages.e2e.mjs': 162, 'read.e2e.mjs': 101, 'bulk.e2e.mjs': 95,
  'settings-test-desktop.e2e.mjs': 95, 'settings-test-phone.e2e.mjs': 94, 'light.e2e.mjs': 145, 'progress.e2e.mjs': 66, 'words.e2e.mjs': 64, 'layout.e2e.mjs': 64,
  'add.e2e.mjs': 57, 'rows.e2e.mjs': 40, 'who.e2e.mjs': 38, 'backdrop.e2e.mjs': 37,
  'parts.e2e.mjs': 36, 'settings-types.e2e.mjs': 36, 'settings-sections.e2e.mjs': 32, 'first-paint.e2e.mjs': 35, 'questions.e2e.mjs': 34, 'share.e2e.mjs': 32,
  'users.e2e.mjs': 30, 'signin.e2e.mjs': 29, 'blocked.e2e.mjs': 29, 'todo.e2e.mjs': 25,
  'reactions.e2e.mjs': 25, 'upload-top.e2e.mjs': 24, 'walk.e2e.mjs': 23, 'pane.e2e.mjs': 23,
  'profile-menu.e2e.mjs': 22, 'work.e2e.mjs': 21, 'remove.e2e.mjs': 15, 'home-frame.e2e.mjs': 15,
  'settings.e2e.mjs': 15, 'recording-view.e2e.mjs': 12, 'header.e2e.mjs': 11, 'start.e2e.mjs': 10, 'list-fit.e2e.mjs': 10,
  'export.e2e.mjs': 60, 'rounds.e2e.mjs': 170, 'rounds-seats.e2e.mjs': 65, 'onedrive.e2e.mjs': 37, 'inbox.e2e.mjs': 33, 'setup.e2e.mjs': 60,
  'label-fit.e2e.mjs': 50, 'offline.e2e.mjs': 41, 'update-check.e2e.mjs': 7, 'accept.e2e.mjs': 7, 'details.e2e.mjs': 20, 'settings-version.e2e.mjs': 85,
};
// A file that is not in the table yet.
const OTHER_SECONDS = 15;
const secondsOf = (file) => SECONDS[file] ?? OTHER_SECONDS;

// The most seconds of browser tests that `--changed` runs. CI runs the rest.
export const LIMIT_SECONDS = 180;
// The tests for a file that every page uses, for the server code and for a file without an entry below.
const SHARED = ['first-paint', 'header', 'layout'];

// The tests of the connections on Settings, and of the whole Settings page.
const CONNECTIONS = ['parts', 'settings', 'settings-test-desktop', 'settings-test-phone'];
const SETTINGS = [...CONNECTIONS, 'settings-sections', 'settings-types'];

// The tests of each module, style sheet and page under web/, by the name of the test file.
// Name only the tests that own the file: the limit drops the longest ones first.
export const TESTS = {
  'e2e/rounds-open.mjs': ['rounds', 'rounds-seats'],
  'e2e/settings-open.mjs': SETTINGS,

  'add.html': ['add', 'layout'],
  'index.html': ['empty', 'home-frame', 'pages', 'rows', 'signin'],
  'recording.html': ['pages', 'read', 'recording-view'],
  'settings.html': SETTINGS,
  'setup.html': ['setup'],
  'types.html': ['parts', 'settings-types'],
  'users.html': ['users'],

  'app.css': SHARED,
  'sw.js': SHARED,
  'css/add.css': ['add'],
  'css/bulk.css': ['bulk'],
  'css/index.css': ['empty', 'home-frame', 'list-fit', 'rows'],
  'css/menu.css': ['profile-menu'],
  'css/parts.css': SHARED,
  'css/progress.css': ['label-fit', 'progress'],
  'css/questions.css': ['questions'],
  'css/read.css': ['read'],
  'css/recording.css': ['layout', 'pages', 'read'],
  'css/settings.css': [...SETTINGS, 'users'],
  'css/signin.css': ['signin'],
  'css/users.css': ['settings-sections', 'users'],
  'css/who.css': ['who'],
  'setup.css': ['setup'],
  'css/words.css': ['words'],
  'css/work.css': ['label-fit', 'pane', 'work'],

  'lib/access.js': ['profile-menu', 'users'],
  'lib/add-boot.js': ['add'],
  'lib/add-page.js': ['add'],
  'lib/add-resolve.js': ['add'],
  'lib/add-run.js': ['add'],
  'lib/add-sheet.js': ['add', 'share'],
  'lib/backdrop.js': ['backdrop'],
  'lib/boot-guard.js': ['boot'],
  'lib/bulk-panel.js': ['bulk'],
  'lib/bulk.js': ['bulk'],
  'lib/changed-words.js': ['words'],
  'lib/chip-editor.js': ['add', 'pages'],
  'lib/chips.js': ['add', 'bulk', 'home-frame'],
  'lib/claude-expiry.js': ['parts', 'settings', 'settings-sections'],
  'lib/clip-player.js': ['read', 'who'],
  'lib/date-groups.js': ['home-frame', 'rows'],
  'lib/defer.js': ['bulk', 'todo'],
  'lib/discard.js': ['add', 'remove'],
  'lib/gate.js': ['signin'],
  'lib/index-boot.js': ['offline', 'signin'],
  'lib/index-filters.js': ['empty', 'home-frame', 'rows'],
  'lib/index-page.js': ['empty', 'home-frame', 'offline', 'pages', 'pane', 'rounds', 'rounds-seats', 'rows', 'signin', 'todo'],
  'lib/index-select.js': ['bulk', 'todo'],
  'lib/labels.js': ['parts', 'settings-sections'],
  'lib/light-body.js': ['light', 'signin'],
  'lib/light-boot.js': ['light'],
  'lib/light-flight.js': ['light', 'signin'],
  'lib/light-moods.js': ['light', 'signin'],
  'lib/light-rounds.js': ['rounds', 'rounds-seats'],
  'lib/light-wing.js': ['light', 'signin'],
  'lib/light.js': SHARED,
  'lib/list-filter.js': ['home-frame', 'walk'],
  'lib/live.js': ['pages', 'pane'],
  'lib/lock.js': ['offline', 'share'],
  'lib/marker-svg.js': ['rows'],
  'lib/outbox.js': ['offline', 'remove', 'share', 'upload-top'],
  'lib/output-html.js': ['pane', 'read'],
  'lib/profile-menu.js': ['profile-menu', 'users'],
  'lib/questions.js': ['questions', 'who'],
  'lib/recording-boot.js': ['pages', 'recording-view'],
  'lib/recording-form.js': ['add', 'pages'],
  'lib/recording-save.js': ['pages', 'work'],
  'lib/recording-view.js': ['pages', 'read', 'recording-view'],
  'lib/recording/corrections.js': ['blocked', 'read', 'words'],
  'lib/recording/details.js': ['details', 'pages', 'read'],
  'lib/recording/dom.js': ['questions', 'read', 'who'],
  'lib/recording/edit-output.js': ['read'],
  'lib/recording/files.js': ['read'],
  'lib/recording/inbox.js': ['inbox'],
  'lib/recording/joined.js': ['pages'],
  'lib/recording/playback.js': ['read', 'words'],
  'lib/recording/questions.js': ['questions'],
  'lib/recording/read.js': ['read'],
  'lib/recording/speakers.js': ['who'],
  'lib/recording/status.js': ['blocked', 'details', 'progress', 'reactions'],
  'lib/recording/word-list.js': ['words'],
  'lib/recording/writing.js': ['progress'],
  'lib/reporter.js': ['pages'],
  'lib/row-text.js': ['rows'],
  'lib/session.js': ['header', 'profile-menu'],
  'lib/settings-boot.js': ['parts', 'settings', 'settings-sections'],
  'lib/settings-connections.js': CONNECTIONS,
  'lib/settings-data.js': ['export', 'settings-sections'],
  'lib/settings-dom.js': [...SETTINGS, 'users'],
  'lib/settings-labels.js': ['parts', 'settings-sections'],
  'lib/settings-onedrive.js': ['onedrive'],
  'lib/settings-model-card.js': ['parts', 'settings'],
  'lib/settings-page.js': ['parts', 'settings', 'settings-sections', 'users'],
  'lib/settings-seat.js': CONNECTIONS,
  'lib/settings-sections.js': ['parts', 'settings', 'settings-sections'],
  'lib/settings-steps.js': ['parts', 'settings'],
  'lib/settings-types.js': ['parts', 'settings-types'],
  'lib/settings-version.js': ['settings-version'],
  'lib/setup-page.js': ['setup'],
  'lib/share-origin.js': ['share'],
  'lib/speakers.js': ['walk', 'who'],
  'lib/status.js': ['progress', 'read', 'rows'],
  'lib/sync-boot.js': ['share', 'upload-top'],
  'lib/sync.js': ['add', 'offline', 'share'],
  'lib/text-changes.js': ['read'],
  'lib/top-title.js': ['header'],
  'lib/tus-fetch.js': ['remove', 'share'],
  'lib/types-page.js': ['parts', 'settings-types'],
  'lib/update-check.js': ['update-check'],
  'lib/upload-bar.js': ['remove', 'upload-top'],
  'lib/upload.js': ['share', 'upload-top'],
  'lib/users-page.js': ['users'],
  'lib/walk.js': ['start', 'walk'],
  'lib/wave.js': ['who'],
  'lib/work-pane.js': ['pane', 'work'],
};

// The test files for the changed paths (from the repository root), and the ones over the limit.
// `files` is every test file that exists.
export function choose(changed, files) {
  const own = new Set();
  const others = new Set();
  const add = (names) => names.forEach((name) => others.add(`${name}.e2e.mjs`));
  for (const path of changed) {
    if (path.endsWith('.md') || path.endsWith('.test.js')) continue;
    if (path.startsWith('src/')) add(SHARED);
    if (!path.startsWith('web/')) continue;
    const name = path.slice('web/'.length);
    if (name.startsWith('e2e/') && name.endsWith('.e2e.mjs')) own.add(name.slice('e2e/'.length));
    else add(TESTS[name] ?? SHARED);
  }
  const shortestFirst = (a, b) => secondsOf(a) - secondsOf(b) || a.localeCompare(b);
  const wanted = [...[...own].sort(shortestFirst), ...[...others].filter((f) => !own.has(f)).sort(shortestFirst)];
  const run = [];
  const left = [];
  let total = 0;
  for (const file of wanted.filter((f) => files.includes(f))) {
    if (total + secondsOf(file) > LIMIT_SECONDS) left.push(file);
    else {
      run.push(file);
      total += secondsOf(file);
    }
  }
  return { run, left };
}

// Longest first, always into the lightest part.
export function split(files, count) {
  const parts = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const file of [...files].sort((a, b) => secondsOf(b) - secondsOf(a) || a.localeCompare(b))) {
    const part = parts.reduce((lightest, p) => (p.total < lightest.total ? p : lightest));
    part.files.push(file);
    part.total += secondsOf(file);
  }
  return parts.map((p) => p.files);
}

// Committed, staged, unstaged and new files since the merge base with `ref`.
function changedSince(ref) {
  const root = join(import.meta.dirname, '..', '..');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  const base = git('merge-base', ref, 'HEAD').trim();
  return [git('diff', '--name-only', '--no-renames', '-z', base), git('ls-files', '--others', '--exclude-standard', '-z')]
    .join('').split('\0').filter(Boolean);
}

function select(files, args) {
  if (args.length === 0) return files;
  const [, part, count] = (args.length === 2 && args[0] === '--shard' && /^(\d+)\/(\d+)$/.exec(args[1])) || [];
  if (!(Number(part) >= 1 && Number(part) <= Number(count))) {
    throw new Error(`wrong arguments "${args.join(' ')}": use --shard <part>/<count>, for example --shard 2/4, or --changed <branch> [--list]`);
  }
  return split(files, Number(count))[part - 1];
}

const NAMESPACE = ['--map-current-user', '--keep-caps', '--net', 'sh', '-c',
  'ip link set lo up && ip link add e2e0 type dummy && ip addr add 10.255.255.1/32 dev e2e0 && ip link set e2e0 up && exec setpriv --inh-caps=-all --ambient-caps=-all "$@"', 'sh'];
const NO_BUILD_SERVERS = { DOTNET_CLI_USE_MSBUILD_SERVER: '0', MSBUILDDISABLENODEREUSE: '1', UseSharedCompilation: 'false' };

function isolation(web) {
  const direct = { command: process.execPath, args: [], env: process.env };
  if (process.env.E2E_PG) {
    console.log('# no private network: E2E_PG is set, and its server is on the network of this machine');
    return direct;
  }
  const probe = spawnSync('unshare', [...NAMESPACE, 'true'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    console.log(`# no private network here, so a network change on this machine can fail a test: ${(probe.error?.message ?? probe.stderr).trim()}`);
    return direct;
  }
  const project = join(web, '..', 'src', 'Tatl.Host');
  if (existsSync(project) && spawnSync('dotnet', ['build', project], { stdio: 'inherit' }).status !== 0) {
    throw new Error('the build of Tatl.Host failed, so no browser test ran');
  }
  return { command: 'unshare', args: [...NAMESPACE, process.execPath], env: { ...process.env, ...NO_BUILD_SERVERS } };
}

function main() {
  const all = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.e2e.mjs')).sort();
  const args = process.argv.slice(2);
  let files;
  if (args[0] === '--changed' && args[1] && (args.length === 2 || (args.length === 3 && args[2] === '--list'))) {
    const { run, left } = choose(changedSince(args[1]), all);
    for (const file of left) console.log(`# left for CI (limit ${LIMIT_SECONDS} s): ${file} (${secondsOf(file)} s)`);
    // A choice of only too long files must not pass as "nothing to test".
    if (run.length === 0 && left.length > 0) throw new Error(`no chosen test fits in ${LIMIT_SECONDS} s: split the file`);
    if (run.length === 0) console.log('# no browser test to run for this change');
    for (const file of run) console.log(`# chosen: ${file} (${secondsOf(file)} s)`);
    if (args[2] === '--list') return;
    files = run;
  } else {
    files = select(all, args);
    if (files.length === 0) throw new Error('no browser test to run');
  }
  const failed = [];
  const web = join(import.meta.dirname, '..');
  const { command, args: before, env } = isolation(web);
  for (const file of files) {
    console.log(`# file ${file}`);
    const { status } = spawnSync(command, [...before, join('e2e', file)], { cwd: web, env, stdio: 'inherit' });
    if (status !== 0) failed.push(file);
  }
  if (failed.length === 0) return;
  console.error(`# ${failed.length} of ${files.length} test files failed`);
  for (const file of failed) console.error(`failed: ${file}`);
  process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) main();
