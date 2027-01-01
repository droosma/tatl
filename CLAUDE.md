# Tatl: agent rules

Read `HANDOFF.md`, then `DESIGN.md`, before you change code.

## Rules

- `DESIGN.md` marks each topic as Decided, Proposed or Open. Do not build on an Open topic. Ask the owner.
- Port pipeline behavior from the CLI in `/mnt/d/vibecode/transcription` (`droosma/vibe-transcription`). Keep its tested rules: sparse correction patches, multi-stage summary, material-only questions, no hardcoded glossary.
- Each pipeline step stores its artifact before the state changes. Never repeat a step whose artifact is still valid.
- Identity enters shared code only as `(provider, userId)`. Authorize on immutable ids (`github:<numeric id>`), never on user name or email.
- No secrets in files. Config comes from environment variables or git-ignored local settings.
- LF line endings.

## Factory workers

- Failure paths: each new way in which your change can fail (a request that is refused or never answers, an empty or unknown answer, a missing permission, a time-out) gets a test that shows what the person sees or what the caller gets, also when the work item does not name it. Name these tests in your summary.
- Browser tests: the verify step `test-e2e-changed` runs the `web/e2e/*.e2e.mjs` files that belong to your changed files, and `factory finish` runs that step. `node web/e2e/run.mjs --changed origin/main --list` shows the choice and the files that it leaves for CI. While you work, run only the file that you need. Do not run the full set (`npm run e2e`) on this machine: CI runs all of it on every push in about 7 minutes, and `factory finish` waits for that result.
- Rebase your branch onto main. Never merge main into it: GitHub refuses to rebase a branch with a merge commit, and the verify step `no-merge-commits` fails.
- Temporary files: put notes, pictures, logs and builds for a work item in one folder of your own (`mktemp -d`), and remove that folder after `factory finish` has passed, also when you stop early. Do not write loose files in `/tmp`. Remove only what you made: other projects use the same `/tmp`.
