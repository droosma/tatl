# Code quality review, 2026-12-05

Snapshot: `origin/main` at `051c5c1` (worktree `/home/duncan/vibecode/tatl.review`).
All paths below are relative to that worktree.

## Method and limits

- I read `CLAUDE.md`, `HANDOFF.md`, `DESIGN.md`, all of `src/Tatl.Core/Pipeline`, `src/Tatl.Pipeline`, `src/Tatl.Worker`, the Postgres adapters, the last four migrations, `src/Tatl.Host/TatlRecordings.cs`, `TatlUploads.cs`, `TatlSettings.cs`, `TatlLive.cs`, and the web modules `status.js`, `recording-page.js`, `live.js`, `sync.js`, `outbox.js`, `questions.js`, `e2e/harness.mjs`.
- I sampled the tests. I did not read every test file.
- I ran one test project: `dotnet test tests/Tatl.Adapters.Tests` (build output in `/tmp`). Result: 49 passed, 0 failed, 2 min 10 s.
- I did not run the full solution, the node tests or the Playwright tests.
- "Confirmed" means: I read the code path end to end. It does not mean I reproduced the failure at run time, unless the finding says so.
- I did not read `TatlAuth.cs`, `TatlEdge.cs`, `TatlTypes.cs`, `web/sw.js`, `add-page.js`, `index-page.js`, `app.css` or the deploy scripts in detail. No finding covers them.

## Counts

| Severity | Count |
|----------|-------|
| High | 3 |
| Medium | 7 |
| Low | 11 |

## High

### H1. The Speakers step is on by default, and the web has no screen for it

- Where: `src/Tatl.Core/StepSettings.cs:12` (default `enabled = true`), `src/Tatl.Worker/WorkerServices.cs` (step registered), `src/Tatl.Pipeline/SpeakersStep.cs:76-84` (returns `AwaitingSpeakers`), `web/lib/status.js:31` (label only), `web/lib/status.js:90` (no Retry in this state).
- Evidence: `grep -ri speakers web/lib web/*.html` finds only `status.js`, `list-filter.js` and tests. No page calls `/api/recordings/{id}/speakers`.
- Consequence: each recording with one or more attendees and a `Guest-N` label stops in `AwaitingSpeakers`. The page says "Who is who? Tell me the names." It gives no control to name, skip or retry. The owner can switch the step off in Settings, but the stopped recording still has no Retry button. Only a hand-made API call moves it on.
- Severity: high. Confidence: confirmed by reading.
- Assumption: a carousel page is planned (`TatlRecordings.cs:229` names it). I did not check open issues.
- Fix (one PR): set the Speakers default to off until the page exists. Or land the page in the same PR. Add an e2e test: a recording with attendees reaches `Done` or shows a working control.

### H2. Questions and answers fail when the Correct step is off

- Where: `src/Tatl.Host/TatlRecordings.cs:150` and `:391` read `transcript.corrected.txt` with no fallback. `ReadAll` (`:380-387`) throws `FileNotFoundException`. `src/Tatl.Core/StepSettings.cs:17` lets the owner switch Correct off.
- Consequence: with Correct off, no `transcript.corrected.txt` exists. `GET /questions` and `POST /answers` return HTTP 500. The recording stays in `AwaitingAnswers`. A retry runs Finalize again, which waits again. The owner cannot answer and cannot skip.
- Severity: high. Confidence: confirmed by reading. Not reproduced.
- Test gap: `tests/Tatl.Host.Tests/QuestionsApiTests.cs:56` always seeds `transcript.corrected.txt`.
- Fix (one PR): the Host reads the newest transcript through `TranscriptChain` (see L4). Add a Host test with only `transcript.raw.txt`. `web/lib/recording-page.js:163` has the same fixed name.

### H3. Later steps read stale transcripts

- Where: `src/Tatl.Pipeline/TranscriptChain.cs:9-13` picks the first file that exists: named, corrected, raw. `src/Tatl.Pipeline/SpeakersStep.cs:133` does the same for corrected, raw. `src/Tatl.Core/Pipeline/Pipeline.cs:90` skips a step that does not apply and leaves its old artifact. `IArtifactStore` has no delete (`SpeakersStep.cs:71` says so).
- Case 1: the owner switches Correct off, changes the locale, and presses "Transcribe again". A new `transcript.raw.txt` is written. The old `transcript.corrected.txt` stays, and Speakers and Output read it. The output comes from the old transcript. The recording shows `Done` with no "outdated" mark.
- Case 2: the same with `transcript.named.txt` when Speakers stops applying (step off, or attendees removed).
- Case 3: Speakers runs again on a new transcript. `speakers.proposal.json` and `speakers.json` hold no hash of their input (`SpeakersStep.cs:76-86`). The old map is applied to the new transcript without a question. Azure does not promise the same `Guest-N` numbers on a second run (assumption), so names can land on the wrong person.
- `tests/Tatl.Core.Tests/PipelineTests.cs:117` pins the root behavior ("keeps its old record and artifact").
- This breaks the `CLAUDE.md` rule on valid artifacts in the other direction: an invalid artifact is used.
- Severity: high. Confidence: confirmed by reading. Not reproduced.
- Fix (one PR): store the input hash in `speakers.proposal.json` and `speakers.json`, and discard them on a mismatch. Make the chain accept a transcript only when its step record matches the current input, or add `IArtifactStore.Delete` and remove the artifact of a step that does not apply. Add the three cases as tests.

## Medium

### M1. A new proposal request after "reopen" is ignored

- Where: `src/Tatl.Pipeline/SpeakersStep.cs:49-51` (the fingerprint has no `speakers.ask.json`), `:58` (the ask branch), `src/Tatl.Host/TatlRecordings.cs:271-281` (ask), `:297-304` (reopen).
- Consequence: the owner reopens a `Done` recording and asks for a new proposal. The job runs. The step record still matches, so the runner skips the step and sets `Done`. The ask file stays, and the API keeps `asking` set. Later the owner saves a map. The step then handles the old ask first, pays one Claude call, and returns `AwaitingSpeakers` without applying the map. The owner must save twice.
- Severity: medium. Confidence: confirmed by reading.
- Test gap: `SpeakersApiTests.cs:137-163` tests ask and reopen apart, with a fake step store.
- Fix (one PR): add the ask bytes to the fingerprint. Add a runner-level test: reopen, ask, expect a new proposal.

### M2. The corrections table is always empty

- Where: `src/Tatl.Pipeline/StepArtifacts.cs:38-39` writes JSON with default options, so `transcript.corrections.json` has `Changes`, `Skipped`, `Line`, `Before`, `After`. `web/lib/status.js:105-106` reads `changes`, `skipped`, `line`, `before`, `after`. The Host serves the file as it is (`TatlRecordings.cs:39`).
- Consequence: the page shows "no corrections" for each recording. The "Corrected with gaps" warning never shows, so the owner does not learn that lines were skipped.
- The tests hide it: `web/e2e/pages.e2e.mjs:407`, `:427`, `:658` and `web/lib/status.test.js:75` use lower-case mock data.
- Severity: medium. Confidence: confirmed by reading (default `System.Text.Json` keeps property names). Not run.
- Related: artifacts mix two conventions. State, corrections, answers and proposals are PascalCase. `speakers.ask.json` and `speakers.json` are camelCase (`TatlRecordings.cs:53`, `:315`).
- Fix (one PR): write the served file with `JsonSerializerDefaults.Web`. Read old files case-insensitive. Add one contract test that feeds real step output to `correctionRows`.

### M3. A delete during a running job leaves files on disk

- Where: `src/Tatl.Core/Pipeline/Pipeline.cs:88` (`?? recording` continues when the row is gone), `src/Tatl.Adapters/DiskArtifactStore.cs:11` (`Write` creates the folder again), `src/Tatl.Host/TatlRecordings.cs:162-170` (delete does not stop the job), `src/Tatl.Adapters/Postgres/PipelineStores.cs:41` (only the step row is guarded).
- Consequence: the worker keeps running the step. Correct and Output keep paying Claude for each chunk. Their writes create the folder again. Transcript and state files of a deleted recording stay on disk. No endpoint reaches them, and nothing removes them.
- `tests/Tatl.Worker.Tests/WorkerTests.cs:130-139` checks only that the loop survives.
- Severity: medium (privacy and cost). Confidence: confirmed by reading.
- Fix (one PR): the runner stops when `Get` returns null. The worker then calls `DeleteAll`. Add a test that the folder is gone.

### M4. The rename migration points step records at files that do not exist

- Where: `src/Tatl.Adapters/Postgres/Migrations/20261205130000_RenameSummarizeToOutput.cs:17` rewrites `artifact_name` to `output.draft.md`. No code renames the file on disk. `OutputStep.StateArtifact` (`OutputStep.cs:18`) is `output.state.json`, and no code reads the old `summarize.state.json`.
- Consequence: for a recording made before the rename, the runner looks for `output.draft.md`, finds nothing, and runs Output again from zero: ledgers, draft and audit are paid twice. A recording that waited in `AwaitingAnswers` gets a new draft, so its questions are asked again.
- Side effect: the legacy fallback in `FinalizeStep.cs:43` and `:53` can never be reached through the runner. It is dead code. The Host fallbacks (`TatlRecordings.cs:88`, `:149`, `:390`) are live.
- `tests/Tatl.Adapters.Tests/PostgresTests.cs:539` asserts the rewrite, without a file.
- Severity: medium. Confidence: the record and file mismatch is confirmed. "Paid twice" is plausible: I did not check whether the fingerprint formula also changed in the same change.
- Fix (one PR): a new migration cannot tell which rows it must set back. So let the Output step accept the legacy draft name when the runner checks the artifact, and read `summarize.state.json` as a fallback. Or decide that old recordings run again, and delete the legacy constants.

### M5. The e2e harness uses fixed port 5099

- Where: `web/e2e/harness.mjs:8`, health check at `:36-40`, `host.kill()` at `:46`, `mktemp -d` at `:25`.
- Consequence: two e2e runs on one machine collide (parallel factory workers do this). The second Host cannot bind. Its health check still passes, against the first Host. The tests then run against another worktree's code and database, and pass or fail for the wrong reason.
- Plausible, not checked: `host.kill()` signals `dotnet run`, and the child Host process can stay alive on the port. The six e2e files run one after the other (`web/package.json` `e2e`), so the next file would talk to the old Host.
- Also: the temp data folder is never removed.
- Severity: medium. Confidence: confirmed (fixed port, health check without identity). Plausible (child process).
- Fix (one PR): take a free port (listen on port 0 first), fail when the spawned process exits, start the Host in its own process group and kill the group, remove the data folder.

### M6. Saving a Claude token queues old `Done` recordings again

- Where: `src/Tatl.Adapters/Postgres/PostgresRecordingRepository.cs:149-151` (every `Done` recording with no `correct` step record), called from `src/Tatl.Host/Program.cs:116`.
- Consequence: with Correct off, no recording has a `correct` record. Each token save sets all `Done` recordings to `Queued`. Each job hashes the original and the WAV again. Steps that became applicable since then run: Speakers pays one Claude call per recording and stops it in `AwaitingSpeakers` (see H1).
- The `Done` branch is a leftover of the time when Correct was skipped without a token. Now a missing token gives `BlockedAuth`.
- Severity: medium. Confidence: confirmed by reading.
- Fix (one PR): requeue only `BlockedAuth`. Update `PostgresTests.cs:390` and the interface comment in `Recordings.cs:74`.

### M7. `DESIGN.md` and `README.md` describe a pipeline that the code no longer has

- Where: `DESIGN.md:56` (Decided: code steps `convert`, `transcribe`, `correct`, `summarize`, `finalize`), `:65-90` (state diagram with `Summarizing`, `summary.draft.md`, `summary.md`), `:94` (`SummarizeStep.TypeHash`, `summaryOutdated`), `:118-122` (artifact table with `summarize.state.json`, `summary.md`), `README.md:5`.
- The Speakers step and `AwaitingSpeakers` are in the code and the default settings. `DESIGN.md` names them only in the filter list (`:156`). No Decided row covers the step, its artifacts or its place in the diagram.
- Consequence: `CLAUDE.md` tells each worker to read `DESIGN.md` first and to follow Decided rows. A worker that follows the Decided row writes `summarize` names again. The Speakers step has no written decision to check against (H3 and M1 are design gaps, not only code bugs).
- Severity: medium (it steers many parallel workers). Confidence: confirmed by reading.
- Assumption: the Speakers decision can be in an issue. I did not read issues.
- Fix (one PR, docs only): update the Decided row, diagram and artifact table to `output`, `Writing`, `output.draft.md`, `output.md`, and add Speakers with its four artifacts.

## Low

### L1. Rename leftovers in names and API fields

- API field `artifacts.summary`: `src/Tatl.Host/TatlRecordings.cs:375`, read by `web/lib/status.js:83` and `:98` (`noSummary`, `showSummary`), used in `web/lib/recording-page.js:45-64`.
- `SummaryOutdated` at `TatlRecordings.cs:348`, next to the field `outputOutdated` at `:369`.
- `PipelineOptions.SummaryTimeout` at `src/Tatl.Pipeline/ConvertStep.cs:28`. `PipelineOptions` lives in `ConvertStep.cs`, which is hard to find.
- Classes `SummaryText`, `SummaryPrompts`, file `Prompts/summary-base.md`.
- Tests: `RecordingTypeTests.cs:127` (`SummaryOutdated_...`), `QuestionsApiTests.cs:56` and `:158-171` seed only the legacy names, so the new `output.draft.md` path has no Host test.
- Deliberate, keep: `LegacyDraftArtifact`, `LegacyOutputArtifact`, the status line "Summarizing" (`TatlTypes.cs:19`), and "summary" inside prompt texts.
- Consequence: a search for "output" misses half of the feature. Workers copy the old term.
- Confidence: confirmed. Fix: one mechanical rename PR. Accept `artifacts.summary` in the web for one release if an old cached page matters.

### L2. The `rerun` flag repeats steps whose artifact is valid

- Where: `src/Tatl.Core/Pipeline/Pipeline.cs:91` and `:99`.
- Consequence: after any step runs, all later steps run, even with an equal fingerprint. Output is cheap then (its state file matches). Finalize has no state file: it pays the integrate call again and replaces `output.md` with a new wording for the same draft and answers.
- This is against the `CLAUDE.md` rule "never repeat a step whose artifact is still valid". The fingerprints already cover the inputs.
- `PipelineTests.cs:220` pins the behavior.
- Confidence: confirmed by reading. Fix: remove the flag and adjust the test.

### L3. Fingerprints: one too wide, two too narrow

- Too wide: `SpeakersStep.cs:49-51` includes the model and the prompt. `transcript.named.txt` depends only on the transcript and the map. A model change marks a valid artifact invalid.
- Too narrow: `OutputStep.cs:43` and `FinalizeStep.cs:46-47` use a hand-set `PromptVersion`. `CorrectStep.cs:52` hashes the prompt text. An edit of `summary-base.md` without a version bump leaves old drafts "valid".
- Confidence: confirmed by reading. Fix: hash the prompt texts in Output and Finalize. Split the Speakers proposal inputs from the apply inputs.

### L4. Copied rules

- "Newest transcript": `TranscriptChain.cs:9`, `SpeakersStep.cs:133`, `TatlRecordings.cs:202`, `TatlRecordings.cs:150` and `:391` (corrected only), `web/lib/recording-page.js:163`. H2 comes from this.
- Process start, timeout and kill: `ConvertStep.cs:39-68` (`ProcessRunner`) and `ClaudeCli.cs:71-131`. The copies differ: `ConvertStep.cs:59` calls `Kill` with no guard, `ClaudeCli.cs:121` guards it. `Kill` throws `InvalidOperationException` when ffmpeg exits at the same moment, and the recording then fails as `internal`.
- Step setting rules: `TatlSettings.cs:35-44` and `StepSettings.cs:19-36`.
- Locale split: `RecordingPatch.cs:15` (comma) and `TranscribeStep.cs:58` (comma, semicolon, space).
- Token lookup block: `CorrectStep.cs:57-59`, `SpeakersStep.cs:93-94`, `OutputStep.cs:50-51`, `FinalizeStep.cs:74-75`.
- Test fakes: six `IArtifactStore` fakes, five `IClaudeConnectionStore` fakes, three `IRecordingRepository` fakes. `MemoryRecordings.TryMarkQueuedForRetry` (`tests/Tatl.Host.Tests/UploadTests.cs:66-72`) is a simpler rule than the SQL, so Host tests pass on a rule production does not have.
- Confidence: confirmed. Fix: one PR per group. Start with the transcript helper.

### L5. Dead code

- `IJobQueue.Enqueue` (`Pipeline.cs:52`): no production caller. The Host registers `IJobQueue` (`TatlRecordings.cs:28`) and never resolves it.
- `ClaudeConnection.Model` (`Claude.cs:5`, `Program.cs:103` and `:115`): stored and returned, but no step reads it since the step settings.
- `Suggestions.Of` (`Recordings.cs:15`): its comment says it is for the fake repository. It is test code in Core.
- `ConvertStep.cs:113`: a second cut to 500 characters. `ProcessRunner` already cuts.
- `FinalizeStep.cs:43`, `:53`: the legacy draft fallback (see M4).
- `TatlRecordings.cs:60`: a new `JsonSerializerOptions` per request. `WebJson` at `:53` exists.
- Confidence: confirmed by grep. Fix: one cleanup PR.

### L6. A wait state can be set after the owner already acted

- Where: `Pipeline.cs:88-105` (the runner reads the recording, computes the fingerprint, then sets the wait state with no condition), `PostgresRecordingRepository.cs:129-130` (confirm queues only in `AwaitingDetails`), `TatlRecordings.cs:122` (type pick queues only in `AwaitingType`).
- Consequence, details: the owner presses Save while Transcribe computes its fingerprint (it hashes the whole WAV, seconds on a long recording). The confirm sets the flag and queues nothing. The runner then sets `AwaitingDetails`. The sweeper repairs it after 10 minutes. The page says it waits for the owner meanwhile.
- Consequence, type: the same for `AwaitingType`. The window is milliseconds. No sweeper repairs it. The owner must pick the type again.
- Confidence: plausible. Fix: after the runner sets a wait state, it reads the recording again and loops when the wait condition is gone.

### L7. A lost lease is not noticed

- Where: `Worker.cs:84` ignores the row count of `Renew` (`PipelineStores.cs:86-93`). `PostgresRecordingRepository.cs:115` hands an expired lease to a new job run.
- Consequence: with two workers, or after renewals fail for 30 minutes, two runs work on one recording. Both pay Claude and write the same state files. Only `Complete` is guarded by the token.
- Also: `Worker.cs:48` and `:60-63`: when `Complete` throws, the job is marked `Failed` while the recording is `Done`.
- Confidence: plausible. One worker is deployed today. Fix: `Renew` returns bool. On false, cancel the pipeline token.

### L8. Full-file hashes on common paths

- `TatlRecordings.cs:342-344` hashes the whole WAV for each `GET` and `PATCH` of a `Done` recording. `ConvertStep.cs:82-84` and `TranscribeStep.cs:23` hash the original and the WAV on each job run. A recording passes up to five job runs (details, speakers, type, answers).
- `DESIGN.md` gives 1.9 MB per minute of WAV, so 4 hours is about 460 MB per hash.
- `ConvertStep.cs:117-118` also copies the finished WAV a second time through `Write`.
- Confidence: confirmed by reading. Cost not measured. Fix: Convert writes the WAV hash to a small file, and the fingerprints read it.

### L9. Web state details

- `web/lib/status.js:1`: `FINAL` has no `AwaitingSpeakers`, `AwaitingType` or `AwaitingDetails`. The page shows the busy style and polls every 5 or 30 seconds while it waits for the owner (`recording-page.js:39`, `:44`, `:78`). Assumption: polling in `AwaitingDetails` is wanted, because the sweeper can move it.
- `SpeakersStep.cs:42`: the running state is `Correcting`. During the speaker proposal the page says "Fixing the names the machine got wrong".
- `TranscriptAcceptance.cs:26`: Accept sets `Done`, but Correct, Speakers and Output did not run. The owner must press a second button, "Write output" (`status.js:83`, `:91`). Assumption: this is a leftover of slice 1, not a choice.
- Confidence: confirmed by reading. Fix: one small PR each.

### L10. Host loops that one bad item can stall

- `TatlLive.cs:130`: `SendAsync` has no timeout and runs inside the one loop for all tenants. One stalled socket delays live updates for all. `TatlLive.cs:20`: `last` keeps deleted recordings while any socket is open.
- `TatlUploads.cs:150`: `Recover` catches three exception types. Any other exception from one upload ends the sweep before `ConfirmStale` (`:137`), each minute. The 10-minute rule then stops for all tenants.
- `PipelineFailure.cs:19`: each `OperationCanceledException` becomes `speech-unavailable`, also when a Claude step is the source.
- Confidence: plausible. Fix: a send timeout, a per-upload catch-all with a log line, and a reason by step.

### L11. Tests that depend on timing, and the known flaky test

- `tests/Tatl.Adapters.Tests/PostgresTests.cs:210-211`: leases for 50 ms, then expects the next `Lease` to return null. `Lease` is two SQL statements. On a loaded machine they take more than 50 ms, and the assert fails. The same style is at `:299`, `:325-327` and `:491`.
- Known: `The_migration_confirms_the_details_of_existing_recordings` (`:444`) fails only in the full run. I ran the Adapters project alone: 49 passed. So the cause is not test order inside this class. I did not find the cause. The test has no timing code. Assumption: load from the other test projects that run at the same time (each test starts its own Postgres container). The failure message is needed to go further.
- Fix (one PR): expire leases with SQL (`UPDATE pipeline_jobs SET lease_expires_at = now() - interval '1 second'`) in place of `Task.Delay`. Share one container per class with a fresh database per test, which also cuts the 2-minute run time.

## Migrations

- Order is correct: `20261205125654_StepSettings`, `20261205130000_RenameSummarizeToOutput`, `20261205140000_OutputTypeStatusLine`.
- The last two are hand-written and have no `.Designer.cs` file. They carry the `[DbContext]` and `[Migration]` attributes, and the snapshot has `status_line`. They apply (the test run shows it).
- Each `Down` reverses its `Up`. The `StepSettings` `Down` drops the saved settings, which is expected.
- Data risk: only M4.

## Missing tests on risky paths

- Questions and answers with Correct off (H2).
- Transcribe again with an old corrected or named transcript on disk (H3).
- Reopen, ask, then save a map, through the real runner (M1).
- Real `transcript.corrections.json` into `correctionRows` (M2).
- Delete while a step runs, with a check of the folder (M3).
- A recording with attendees in the e2e flow (H1). `EndToEndTests.cs` has two tests, both without attendees.

## In good shape

- Each step writes its artifact before the runner stores the step record or changes the state. Writes are temp file plus rename (`DiskArtifactStore.cs:9-27`).
- Correct and Output keep finished chunks and stages in a state file with the fingerprint, so a stop or a usage limit does not pay twice.
- The job queue: `FOR UPDATE SKIP LOCKED`, a lease token on every finish call, a partial unique index for one live job per recording, and a row lock for concurrent retries. Postgres tests cover these.
- Tenant scope: the tenant comes from the login in every endpoint, and repository reads filter on provider and user id.
- Secrets: the Claude CLI gets a cleared environment and a temp home. Failure details never hold CLI output. No secret is in a file I read.
- The artifact download endpoint serves only names from a fixed list.
- Failure reasons are one enum, one mapping, and a test keeps the web texts and the README in step.
- The upload path: the recording id comes from the upload id, so a repeat finishes the same recording. The sweeper recovers complete uploads.
- Web modules are small and take their dependencies as arguments (`connectLive`, `syncPending`), so the node tests run without a browser.
