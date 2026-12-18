# Chief of Staff handoff

## Update 2026-12-05 (10:30)

- factory-cli 0.1.3 (a476f3e) moved state to SQLite. The legacy import failed on `worker_panes` without `handle`.
- Repaired with the owner's approval: flat herdr pane fields moved into `handle: {launcher: "herdr", data}`. Script: none kept. Backup: `.git/factory/state.json.bak-2026-12-05`. Imported 81 sessions. Filed #191.
- #188 (#168) merged. #189 (#186) conflicted after that merge: fix worker dispatched to rebase.
- #157 relaunched from WIP commit `a579298` on slot-1. #165 audit claimed and dispatched on slot-2.
- Tick: session-only cron every 5 minutes. It ends with this session.
- `jq` is not installed. Use python3 to parse factory JSON.

## Update 2026-12-05 (14:00)

- Merged today: #188, #189, #192, #193, #194, #196, #197, #199, #200, #201, #202, #204, #205, #206.
- Release v0.1.4 is NOT tagged: auto mode blocks `git push origin v0.1.4`. The owner pushes it, or allows it. Candidate commit `c29a7f0` (green CI); a later green main also includes #190 and #176.
- Open: #208 (#207 fairy-idle, screenshots committed but not embedded in the PR body; worker told), #209 (#174 chips, ready), #210 (#198 duplicate upload).
- Epic #211 applied (plan `.factory/plans/organize-and-name-speakers.toml`, owner approved): #212 filters, #218 output rename, #224 correction steps and models, #231 speaker naming. Unblocked now: #213, #219, #225, #228.
- Owner decisions for #211 are in the epic body. Tags and attendees stay organic (no store, no page).
- Factory under-counts held claims when a claim has no assignee (#175 had TRACKER_REJECTED). Count real sessions before you dispatch.
- Pipe factory JSON to a file, then parse it: piping into python got the factory killed (exit 144) twice.

## Update 2026-12-05 (14:00 tick)

- #208 merged after the worker fixed a mistyped sha in its image URLs. Check that proof image URLs resolve, not only that they exist.
- #209 and #210 wait for CI after the update onto main. Both have accepted proof.
- #219 claimed and dispatched on slot-1 (pane w5:p4T). It starts the output rename chain.
- `factory ... --json 2>&1` mixes log lines into the JSON. Redirect stderr to /dev/null.

## Update 2026-12-05 (Fable reviews)

- Reports (untracked): `docs/reviews/2026-12-05-security.md`, `docs/reviews/2026-12-05-code-quality.md`. Review worktree: `/home/duncan/vibecode/tatl.review` (detached).
- Filed (fixable, p1): #262 questions 500 with Correct off, #263 corrections list always empty, #265 stale transcript chain, #266 token save requeues all Done.
- Security filed with owner approval (neutral wording): #267 ffmpeg input formats and environment, #268 workflow permissions, token scope and pinning, #269 share-target origin and __Host- cookie. Not filed (owner design calls): per-tenant upload quota (L2), shared Data Protection cert and DB role between web and worker (L4), release provenance (L6). Not checked: Claude CLI "no tools" flag (one live test), dependency advisories.
- Not yet checked: quality M1 (Speakers fingerprint misses speakers.ask.json), M3 (delete during a running job). M5 (e2e port 5099) and M7 (DESIGN/README summarize names) are known.
- Follow-ups done 2026-12-05: dependency scan clean (`dotnet list package --vulnerable --include-transitive`: none; `npm audit`: 0, web has no runtime deps). Claude CLI under Tatl's flags (local 2.1.337, pin 2.1.336): the stream-json init event lists tools [], mcp_servers [], 0 slash commands, so transcript text cannot make Claude act. One local CLI call hung until a 180 s timeout with no output (cause unknown).
- Filed: #280 delete during a running job (dispatched), #281 e2e fixed port 5099, #282 flaky Postgres test. M7 (summarize names in docs) was already fixed by #259.
- Release note for v0.1.4: a recording in AwaitingAnswers during the upgrade runs Output again once (fingerprint change in #245, artifact_name rewrite in the rename migration). Finish or answer such recordings before upgrading.

## Update 2026-12-05 (public repository)

- The owner made droosma/tatl public. CI stays as it is (standard runners are free on public repositories). The local-gate plan is dropped.
- Auto mode denied the repository settings changes and the commit and push of the factory guard. The owner applies them:
  - interaction limits: collaborators only, six months (renew before they expire);
  - fork PR workflow approval for all external contributors;
  - `unlabeled_is_task = false`, prepared in worktree `/tmp/claude-1000/s/808304105318/scratchpad/harden` (branch `chore/public-repo-factory-guard`, not committed);
  - optional branch protection on main (no force push, no deletion, required check `build`).
- Guard merged (#253), and the factory uses `unlabeled_is_task: false` (checked with `factory config`). Interaction limits run until 2027-06-05: renew them before then. Branch protection on main requires `build`.
- **Proof check scope:** a real shepherd run can merge a PR that the dry run showed as "waiting on mergeability check" (#252 did). Check proof for every open PR whose CI is green, not only `would_merge` ones.
- `factory` reads `factory.toml` from this main checkout. Fast-forward main after a config change merges.
- Main checkout fast-forwarded 2026-12-05. The owner's old local `HANDOFF.md` change (2026-12-03) is in `git stash` ("local HANDOFF.md ..."). Local `docs/design/mockup.html` and `mockup.src.html` differ from upstream and stay as uncommitted changes.
- #235 merged as #260: the speaker carousel exists, so the AwaitingSpeakers hold is over. (Was: do not tag a release from main until #235 merges.) Since #251 (#233), a recording with attendees and Guest labels waits in AwaitingSpeakers. The speakers API (#234) and the carousel (#235) let the owner continue. Workaround: switch "Name the attendees" off on the Settings page.

## Update 2026-12-05 (later ticks)

- Merged: #209, #210, #238 (#219), #239 (#225), #240 (#213), #241 (#220).
- #221 merged as #243: the output gap is closed. (Was: do not tag a release from main until #221 merges.) Since #241, new recordings write `output.md`, but `web/lib/recording-page.js` still loads `artifacts/summary.md` (lines 63, 218). #221 serves `output.md` with the `summary.md` fallback and moves the web link.
- In flight: #221 (slot-1, wG:p3N), #214 filter panel (slot-2, needs an embedded screenshot), #242 (#228, ready, waits after the update).

## 2026-12-04, end of session

Read this first. Then run `factory status --json` and `factory shepherd --dry-run --json`.

## State

- **WIP limit:** 3, all held. The worker panes are closed. No cron tick runs.
- **Sessions:** the three sessions are still claimed, and their worktrees are kept. I did not release them.

| Issue | Slot | Branch state | PR | Next action |
|---|---|---|---|---|
| #157 Background Sync upload | slot-1 | WIP commit `a579298`, pushed. Not verified. | none | `factory dispatch 157 --relaunch --reason "Continue from the WIP commit a579298; finish, verify, submit"` |
| #168 Live socket client | slot-2 | Conflict fixed, pushed (`ce2aee4`) | #188, waits for CI | Shepherd. Check the proof image first. |
| #186 Delete a recording | slot-3 | Pushed (`b98a015`) | #189, waits for CI | Shepherd. Check both proof images first. |

## Deployed

- Tatl **v0.1.3** runs on potato in LXC 9201 at https://tatl.roosma.me.
- How to update:
  1. Tag on `main` after CI passes.
  2. `gh release download`.
  3. `scp` the tarball and its `.sha256` to `pve-dev:/root/`.
  4. Replace `/root/tatl.sh` from the tarball (`deploy/proxmox/ct/tatl.sh`).
  5. Run `bash /root/tatl.sh --update 9201 --tarball /root/tatl-<v>-linux-musl-x64.tar.gz`, with `--dry-run` first.
  6. Verify `/health`, and that both dotnet processes run with `Umask: 0007`.
- The owner said: "you push the tag, stop asking me to do it". The CoS tags and pushes releases.
- NPM "Cache Assets" is off (verified at session end). The css and js files now return `cache-control: no-cache` with an ETag, so a release reaches the browser without a hard refresh.
- NPM needs "Websockets Support" on the tatl.roosma.me host for `/api/live`. The live audit (#171) checks it.

## Plan in progress: epic #152 "Dogfood feedback round 1" (`.factory/plans/dogfood-feedback.toml`)

- **Merged:**
  - #154 hold before Transcribe
  - #155 installable app
  - #156 add screen
  - #160 prompt layers, no cap of three questions
  - #161 types store
  - #162 type on a recording
  - #163 Types page
  - #164 type field and Start, "Hey, listen!"
  - #167 `/api/live` endpoint
- **Open:**
  - #157, #168 and #186 (table above).
  - P2 tasks not started: #169 fairy poses, #170 antics, #173 suggestions, #174 chips, #175 select style, #176 profile menu (design in `docs/design/mockup-profile.html`, untracked in the main checkout; the task copies it).
  - #190 questions carousel, gold context bar and movable context window (P2, approved and created at session end, blocks #177).
  - Audits: #158, #165, #171, #177.
- **Audit note on #165:** PR #187 shows the type twice on an AwaitingType recording ("Type" in the status card, "Output type" in Details).

## Waiting for the owner

- **Backup job:** whether to create a daily vzdump job for 9201 on the host. That is a host-level change and needs the owner's yes.
- **GitHub environment `claude-live`:** the owner creates it, with the secret `CLAUDE_CODE_OAUTH_TOKEN`, which comes from `claude setup-token`.
- **#36:** the owner's Android share test.

## Rules learned this session

- **Proof:**
  - A PR that changes `web/lib/status.js` labels is a UI change and needs an embedded screenshot. Relaunch the worker for a screenshot before the real shepherd run.
  - The shepherd cannot exclude one PR, so hold the real run while any would-merge PR lacks proof.
- **Do not release a session with uncommitted work.** `factory release` returns the worktree to the pool.
- **Slow commands:** `factory` commands can take over 2 minutes. Wrap them in `timeout` and keep each tool call to one command.
- **Not for workers:** #76, #81 and #140 are factory CLI suggestions, so workers skip them.

## Update 2026-12-05 (end of ticks)

- Merged: #283 (#280), #284 (#281), #286 (#282). All Fable review fixes are merged.
- No session is active. Select lists only skipped issues (#36, #76, #81, #140, #191, #285). The cron tick is cancelled.
- Local main fast-forwarded to d79c469.
- Owner items: push tag v0.1.4 (then the CoS deploys to LXC 9201, dry run first), sign in again after the deploy, run #36, confirm NPM "Websockets Support", decide the three design calls (upload quota, shared Data Protection cert and DB role, release provenance).
- Clean up the review worktree `/home/duncan/vibecode/tatl.review` when it is no longer needed.
- v0.1.4 tagged on d79c469 and pushed by the CoS (owner: "just do it", no asking). Deployed to LXC 9201: migrations StepSettings, RenameSummarizeToOutput, OutputTypeStatusLine, DropClaudeConnectionModel applied. `/health` returns ok. Web and worker dotnet processes run with Umask 0007.

## Update 2026-12-05 (home list date groups)

- Owner design session: mockup `docs/design/mockup-date-groups.html` (built by `docs/design/build-date-groups.py`, both untracked), published as a private artifact https://claude.ai/artifact/AVh5jfFvWPr8X9NzFewMKr.
- Plan `.factory/plans/home-date-groups.toml` applied with owner approval: feature #287, tasks #288 groups module, #289 render, #290 needs-you button, #291 row delete, #292 period filter, #293 audit. Owner accepted: future dates go in Today, 400 ms double-tap guard on the confirm Delete.
- #288 dispatched on slot-1 (pane wG:p5G). Cron tick restarted (session-only).
- Landing page: plan `.factory/plans/landing-page.toml` applied as #295 (p3, owner approved). Dispatched on slot-2 (pane wG:p5H). After merge the owner sets Settings > Pages source to GitHub Actions.

## Update 2026-12-05 (end of session, about 22:10)

Read this first. Then run `factory status --json` and `factory shepherd --dry-run --json`.

- **Running:** #293 (audit of feature #287) on slot-1, herdr pane `wG:p50`. Phase `verified`, no PR yet. Left running on purpose. No cron tick runs: the owner stopped the session and asked to start nothing new.
- **Next steps for the next CoS:**
  1. When #293 opens a PR: check its Proof section (an embedded image if visible output changed, else test output), then run the real shepherd.
  2. When #293 merges, feature #287 is complete. Select then lists only skipped issues (#36, #76, #81, #140, #191, #285).
  3. Fast-forward the main checkout after merges (`git pull --ff-only`). Local `docs/design/mockup.html` and `mockup.src.html` changes are the owner's. Keep them.
- **Merged this evening:** #294 (#288 date-groups module and DESIGN.md section), #297 (#289 grouped list), #299 (#290 fairy needs-you button), #300 (#292 period filter), #298 (#291 row delete), #296 (#295 landing page).
- **Landing page live:** https://droosma.github.io/tatl/ (GitHub Pages, source GitHub Actions, `.github/workflows/pages.yml` publishes `site/` on push to main).
- **Release state:** v0.1.4 runs on LXC 9201. The date-groups feature is not released yet. After #293 merges and main CI is green, tag v0.1.5 and deploy (dry run first). The owner wants the CoS to tag, push and deploy without asking.
- **Owner rules learned this session:**
  - Apply plans without asking for dry-run approval. Settle open design decisions first.
  - Push release tags and deploy without asking.
  - Squirrel worker panes share workspace `wG` (for example `wG:p5V`, `wG:p5W`, `wG:p5X`). They belong to the Squirrel CoS (`w5:p1`). Do not touch them.
- **Proof lesson:** #298 first embedded a swipe screenshot that showed no trash button. Open every proof image, do not only check that it exists. A repinned URL can point to the same old file: compare the image.
- **Untracked local files:** `docs/design/build-date-groups.py`, `docs/design/mockup-date-groups.html` (the date-groups mockup, also a private artifact https://claude.ai/artifact/AVh5jfFvWPr8X9NzFewMKr), `.factory/plans/home-date-groups.toml`, `.factory/plans/landing-page.toml`, `docs/reviews/`.

## Update 2026-12-06

- #293 audit merged as #301. Feature #287 is complete (all six tasks closed). #287 and epic #211 stay open: the factory has no close command for parents.
- v0.1.5 tagged on 55651f3 and pushed. The release build passed and the assets exist. The tarball sha256 checks OK (local copy in the job tmp dir).
- **Deploy blocked:** `pve-dev` (10.0.0.54) gives "No route to host", ping gets no answer, and https://tatl.roosma.me/health times out. The first `scp` of the tarball failed midway, so `/root/tatl-0.1.5-*` on the host may be partial: copy it again. When the host is back: `gh release download v0.1.5`, scp tarball + .sha256 + `tatl.sh`, `--update 9201 ... --dry-run`, then the real update, then check `/health` and Umask 0007.
- No session is active. Select lists only skipped issues.
- 2026-12-06 10:10: host back (it had rebooted). v0.1.5 deployed to LXC 9201: no migrations, /health ok, web and worker Umask 0007, /lib/date-groups.js served.

## Update 2026-12-06 (questions clarity)

- Design session: mockup `docs/design/mockup-questions.html` (built by `docs/design/build-questions.py`, untracked), private artifact https://claude.ai/artifact/JgSboMSEdpuVEpy5nMPf7a.
- Owner decisions: layout A (snippets in a capped scroll box), Ctrl+Enter = next question and save on the last one, arrows only when no input has focus (already built), the model names what a MATERIAL question changes, help lines become "i" info buttons.
- Plan `.factory/plans/questions-clarity.toml` applied without dry-run approval (owner rule): #302 structured question format (pipeline + API), #303 question card + Ctrl+Enter (blocked by #302), #304 info buttons.
- Dispatched #302 on slot-1 (pane wG:p62) and #304 on slot-2 (pane wG:p63). Cron tick restarted.
- After #302 merges and is deployed, someone with the Claude token should check one live recording: the new question fields come back from Claude. Workers cannot run live Claude tests.

## Update 2026-12-06 (questions clarity released)

- #304 (PR #306, info popovers) and #303 (PR #307, question card, snippet box, Ctrl+Enter) merged. #302 was merged before as PR #305.
- v0.1.6 tagged on 665785f after main CI passed. Release run 47639132368 passed.
- Deployed to LXC 9201: dry run, then the real update. No migrations. /health ok, /opt/tatl/current -> releases/0.1.6, tatl-web and tatl-worker Umask 0007.
- Installer path: deploy/proxmox/ct/tatl.sh (host side). The container uses OpenRC (supervise-daemon), not systemd.
- Cron 15ee79b8 cancelled: no active session, select lists only skipped issues.
- Open: the first real recording after this deploy shows whether Claude follows the new question format (reason, kind, changes). Old drafts use the old display.

## Update 2026-12-06 (v0.1.7)

- Owner reports after v0.1.6, all fixed and merged:
  - #308 (PR #310): output-base.md used the old "**Why this matters**" question line. It now uses the Changes/Question/Why/Lines blocks. The parser splits legacy items into question and why.
  - #309 (PR #311): Day/Week/Month period buttons fit on one line.
  - #312 (PR #313): the home delete message is a bottom toast that hides after 4 s.
- The help line the owner saw under the questions was the cached v0.1.5 shell. A new release needs the "A new version is ready" Reload click.
- v0.1.7 tagged on f546086 after main CI passed. Release run 47662711694. Deployed to LXC 9201 (dry run, then real). No migrations. /health ok, current -> releases/0.1.7, Umask 0007.
- Cron bd47cd3d cancelled: no active session, select lists only skipped issues.
- Note: the local main checkout is behind origin/main. Read code with `git show origin/main:<path>`.

## Update 2026-12-06 (v0.1.8 and factory 0.3.0)

- The owner installed factory 0.3.0. It rejects [verify.review.policy] with CONFIG_INVALID. With owner approval I pushed ab68424 (remove the table) and ffef3d4 (delete .factory/review-rules.toml) straight to main. Factory reads factory.toml from the main checkout, not from the cwd worktree.
- #314 (PR #315): the Choose file accept list has no entry that Android maps to video (.webm was video/webm and added the camera). Chrome still adds Voice recorder for any audio type.
- v0.1.8 tagged on 26272af after main CI passed. Release run 47665421562. Deployed to LXC 9201 (dry run, then real). No migrations. /health ok, current -> releases/0.1.8, Umask 0007, served accept list checked.
- No active session, no cron. select lists only skipped issues.

## Update 2026-12-06 (observability recorded, not started)

- Owner decisions: Grafana stack plus gateway collector in its own LXC, set up by the owner by hand. Tatl exports OTLP straight to it. No sidecar now. Scope: everything.
- Feature #316 with tasks #317 (SDK), #318 (installer endpoint), #319 (/health), #320 (pipeline metrics), #321 (usage), #322 (client), #323 (audit). Priority p3. Plan: .factory/plans/observability.toml.
- DO NOT dispatch #316-#323 until the owner says go. Add them to the skip list when refilling slots.
- DESIGN.md "Observability" topic is Decided (local edit, not committed).

## Update 2026-12-06 (v0.1.9)

- #324 (PR #328): speakers step through like questions (dots, Back/Next, Save on the last), Claude's reason behind an "i" popover, suggestChoices pre-selects the free attendee.
- #325 (PR #327): owner edits of corrections in transcript.edits.json (raw-hash bound), PUT/DELETE /corrections/{line}, rebuilds corrected and named transcripts, output becomes outdated.
- #326 (PR #329): collapsible Corrections, no strike-through, pencil edit with Use original and Undo my edit.
- v0.1.9 tagged on c620c87 after main CI passed. Release run 47678800181. Deployed to LXC 9201 (dry run, then real). No migrations. /health ok, current -> releases/0.1.9, Umask 0007.
- No active session, no cron. Observability #316-#323 waits for the owner's go. DESIGN.md observability edit is still local and uncommitted.

## Update 2026-12-06 (v0.1.10)

- #330 (PR #332): legacy questions "N. [MATERIAL] [TERM] ... (L0183: "...") ... **Why this matters**" get the specific kind and a clean question.
- #331 (PR #333): Ctrl+Enter, Next and Back focus the next answer field (questions) or select (speakers); download links numbered chronologically (highest = most refined).
- v0.1.10 tagged on 87c0009 after main CI passed. Release run 47683466121. Deployed to LXC 9201 (dry run, then real). No migrations. /health ok, current -> releases/0.1.10, Umask 0007.
- No active session, no cron. Observability #316-#323 waits. DESIGN.md observability edit still local.

## v0.1.11 (2026-12-06)

- Tag on bb7ea97 (main CI 47689793554, release run 47690290126).
- Content: multi-file pick and share (#334 parallel uploads, #335 stacked one-card-per-file add screen).
- Deployed to LXC 9201: dry run, then update. No migrations. /health ok, current -> releases/0.1.11, Umask 0007 on all Tatl processes.
- Open: #336 (parts backend) in progress, #337 (join toggle) blocked on #336.

## v0.1.12 (2026-12-06)

- Tag on 0a0a501 (main CI 47693704215, release run 47694200234).
- Content: join several files into one recording (#336 parts backend via PR #340, #337 Join switch via PR #341). Multi-upload plan done.
- Deployed to LXC 9201: dry run, then update. Migration RecordingParts applied. /health ok, current -> releases/0.1.12, Umask 0007.
- Supervision cron ed7e5d8e cancelled: no active session, select has only skipped candidates.

## 2026-12-07 design canvases (owner review pending)

- Speaker pane: https://claude.ai/artifact/UZD11kok2baK3x5cEAKt8x (A arrow pager, B dots, C compact). No issue yet: waits for the owner's pick.
- Fairy reactions: https://claude.ai/artifact/N7Lg8cw6RNrPXPxwbGNu7H (idle, upload caught, saved zip, done hop, needs-you tug, failed droop). No issue yet.
- Issues from 2026-12-07: #342 date (merged), #343 doubts pipeline (merged), #344 doubts API (merged), #345 doubts web, #349 question context names (merged), #351 quick select, #352 label rename API, #353 label settings UI.

## v0.1.13 (2026-12-07)

- Tag on cf22083 (main CI 47848421024, release run 47849589730).
- Content: meeting date to Claude (#342), possible transcription errors as Not fixed rows with pencil (#343-#345), question context from the named transcript (#349), attendee/tag rename-merge-delete API (#352).
- Deployed to LXC 9201: dry run, then update. No migrations. /health ok, current -> releases/0.1.13, Umask 0007.
- Open: #351 quick select (relaunched after a phantom tool rejection), #353 labels settings UI, #357 fairy base; #358-#361 fairy blocked; speaker pane canvas waits for the owner's pick.

## v0.1.14 (2026-12-07)

- Tag on d5366f0 (main CI 47858235921, release run 47859042256).
- Content: quick select in Attendees and Tags (#351), Attendees and tags section in Settings (#353), inline fairy with beating wings (#357).
- Deployed to LXC 9201: dry run, then update. No migrations. /health ok, current -> releases/0.1.14, Umask 0007.
- Open: #358 flight (PR #367), #359 upload caught and saved zip (PR #366); #360 and #361 blocked. Factory suggestion #365 (relaunch delivery) is for the factory CLI, not a Tatl worker.
- Workaround for relaunch: herdr pane send-keys <pane> ctrl+u, then herdr pane run <pane> "<text>".

## v0.1.15 (2026-12-07)

- Tag on 2840f8d (main CI 47872943785, release run 47874061754).
- Content: fairy reactions feature #356 — flight #358, upload caught and Save zip #359, hop/tug/droop #360, audit #361. Feature #356 is still open on GitHub (the factory did not close it).
- Deployed to LXC 9201: sha256 ok, dry run, update. No migrations. /health ok, current -> releases/0.1.15, Umask 0007 (x4).
- #360 proof catch: the status card got class `needs`, which the global `.needs` badge rule styled as a gold pill. Renamed to `needs-you`.
- Speaker pane: owner picked mockup C. Issue #370 (plan speaker-pane-compact.toml) dispatched to wG:p75. Tick cron is now fb831c7a.

## v0.1.16 (2026-12-07)

- Tag on 46174b6 (main CI 47877981725, release run 47879143323).
- Content: speaker pane mockup C (#370, PR #371): compact ‹ N / M › pager, More in the excerpt footer, sparkle Ask button beside the select.
- Deployed to LXC 9201: sha256 ok, dry run, update. No migrations. /health ok, current -> releases/0.1.16, Umask 0007 (x4).
- Owner closed feature #356 and approved observability #316-#323. #317 dispatched to wG:p76. Tick cron 42bbc0aa (no longer skips #316-#323).
- Factory suggestion #372: auto-close a feature when all children close. 14 more finished features still open (owner asked only about #356).
- DESIGN.md observability section still uncommitted on chore/factory-config-update; it says "Not started".

## v0.1.17 (2026-12-07)

- Tag on 81f8550 (main CI 47892836840, release run 47893842173).
- Content: observability feature #316 (#317 SDK, #318 installer OTLP endpoint + tatl-otel, #319 /health checks DB and worker heartbeat, #320 pipeline/Claude/Speech metrics, #321 usage signals, #322 PWA error reports, #323 audit + DESIGN.md "Observability").
- Deployed to LXC 9201. Migrations applied: WorkerHeartbeats, RecordingStateChangedAt. /health {"status":"ok","db":"ok","worker":"ok"}, current -> releases/0.1.17, Umask 0007 (x4). No OTEL_ lines in tatl.env: telemetry is off until the owner runs `pct exec 9201 -- tatl-otel http://<collector-ip>:4318`.
- Owner rule (memory): close a feature or epic when all sub-issues are done. Closed #316, #356, 14 older features and epics #211, #152.
- Local DESIGN.md observability edit restored (main has the final section). Backup in the CoS job tmp dir.
- No active session, no cron. Remaining: owner items (#36, NPM Websockets, collector LXC, live check of the question format), DESIGN open questions 3 (Vault) and 4 (retention), three older design calls, factory suggestions #76 #81 #140 #191 #285 #365 #372, local untracked plans and mockups.

## 2026-12-07 evening (owner requests)

- Security review (Fable, read-only): `docs/reviews/2026-12-07-security-adversarial.md`, kept LOCAL (public repo). 0 critical, 1 high (factory issue text -> auto-merge -> auto-deploy, no human gate), 4 medium, 11 low. Anonymous internet attacker cannot read data today.
- Nightly OS upgrade and backup never ran: the Proxmox host goes down every evening (22:00-24:00, logged as "crash"), so the 02:00 periodic/daily jobs never fire. No vzdump job exists.
- `/etc/tatl/tatl.env.bak-proxy` in 9201: stale copy of tatl.env with secrets (only KnownProxies format differs). Delete was denied to the CoS: owner deletes.
- #380 (update check on visibility) PR #381 held for its screenshot; request queued in pane wG:p7D.
- Factory suggestions: closed #81 #191 #372 (fixed upstream; `factory run` reconciles parents). Filed xms-factory #1116-#1119 (from #76 #140 #285 #365) with a temp config, because the local xms-factory factory.toml still has [verify.review.policy].
- PR #382: factory 0.3.2 config + apm.lock. PR #383: docs/decisions.md + slice-1 plan removal. Merge is denied to the CoS: owner merges.
- Plans and mockups of finished work deleted (backup tgz in CoS job tmp). Removed worktrees tatl.review and slot-4..10; pool warmed.
- #380 merged as PR #381 (31b634f). GitHub Actions stopped running after ~19:05 UTC: no push run on main for 31b634f; tag v0.1.18 (on 31b634f, tree identical to PR head 7b7fd91 which passed CI 47897956214) gave release run 47900536987 = startup_failure, rerun stays queued with 0 jobs. githubstatus.com: all operational; repo Actions settings normal. Stopped after 2 attempts. v0.1.18 is NOT built or deployed; LXC 9201 runs 0.1.17. Next: when Actions runs again, rerun 47900536987 (or delete and re-push the tag), then deploy as usual.
- Owner deleted /etc/tatl/tatl.env.bak-proxy in 9201 (checked: gone). Security finding L1 closed. PRs #382 and #383 merged; local checkout on main, old branch deleted.

## 2026-12-10 (owner requests: upload flow, HTML output, audio clips)

- PR #384 (branch `web/upload-and-task-flow`, hand-made, not a factory session): pending-upload line on home, Save back to list, next task after names/answers, Download output on Done rows, DESIGN.md decisions for HTML output and audio clips. Proof images embedded and resolve. Merge is the owner's call (CoS merges were denied before).
- Plan `.factory/plans/output-html-and-audio-clips.toml` applied: feature #385 HTML output (#386 side-request queue, #387 render, #388 API, #389 web, #390 audit), feature #391 audio clips (#392 map, #393 handler, #394 API, #395 speakers UI, #396 corrections UI, #397 audit). #393 depends on #386 and #392.
- Dispatched: #386 in pane wG:p7E, #392 in pane wG:p7F. Tick cron 5f1257e6 (session-only).
- Known gap (owner accepted no limit): correction clips requested after Done stay until the next Done or a delete.
- Workers reset to main: DESIGN.md decisions reach main only when #384 merges. The issue bodies carry the decisions, so work can start before that.
- Later 2026-12-10: all 11 tasks merged (PRs #398-#408). Features #385 and #391 closed. Tick cron 5f1257e6 cancelled.
- PR #384 also carries the DESIGN.md "Built" updates for both features (commits 023d383, 577c378). After the owner merges it, tag and deploy the next release (it then holds the upload flow changes and both features).
- 2026-12-10: v0.1.18 never built (Actions outage), stuck run cancelled. v0.1.19 tagged on e7c9a23 (HTML output #385, audio clips #391). Release run 48586914957. Deployed to LXC 9201: sha256 ok, dry run, update. Migration SideRequests applied. /health ok, current -> releases/0.1.19, Umask 0007. PR #384 still open: it goes out in the next release after the owner merges it.
- 2026-12-10: #409 (wide HTML page, source hash covers the prompt) merged as 5dcf4f0 with owner approval. v0.1.20 tagged and deployed to LXC 9201: dry run, update, no migrations, /health ok, current -> releases/0.1.20, Umask 0007.
