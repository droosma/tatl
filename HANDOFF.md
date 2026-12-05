# Handoff: Tatl — self-hosted meeting transcription and summary

> **Last updated:** 2026-12-03
> **Iteration:** 2
> **Written by:** Claude Code (Chief of Staff session)

---

## Next action

1. Owner: run the smoke runbook below (#36). The factory must never claim #36.
2. Chief of Staff: `.factory/plans/slice-2-correct.toml` is written and `factory plan check` passes (1 feature, 11 tasks + audit, 13 issues). It is not applied and not committed. First get the owner's answer on the 9 plan-writer calls below. Then show `factory plan apply --dry-run` and get approval before you apply it.
   Plan-writer calls the owner has not confirmed:
   1. Per-tenant purpose: old Speech keys stop working; the owner saves the Speech key again (no data migration).
   2. The model replies in plain `L0001:` text, as in the CLI, not `--json-schema`.
   3. Patch limits: at most `2 × original + 40` characters; reject a reply that changes more than half the lines of a chunk of 10 or more lines; halving stops at depth 4.
   4. Truncation signal `stop_reason == "max_tokens"`, forced in the live test with `CLAUDE_CODE_MAX_OUTPUT_TOKENS=20`. Assumptions, checked by `corr.live`.
   5. CLI version pin is a placeholder. The owner picks it (2.1.335 on this PC, 2.1.332 in Squirrel).
   6. Token format: 20 to 512 printable ASCII characters, no white space. No `sk-ant-` prefix check.
   7. Auth block: the job is marked failed. Saving a token or Retry queues it again.
   8. `BlockedQuota` and `BlockedAuth` pages stop polling.
   9. A model change does not rerun Correct on recordings that are already corrected (out of scope).
   The installed `factory` rejects the `type` and `scope` fields, so issue titles have no Conventional Commit prefix.
3. Ask the owner the pending upstream question (see "Pending owner questions").

---

## Session 2026-12-03: state for resume

### Factory state at 17:40 UTC
- No sessions, no open PRs, 3 free slots. `factory select` offers only #36 (owner task).
- #38 (hardening feature) is open with all tasks closed. The owner closes it.
- `.factory/plans/slice-1-hardening.toml` is not committed. Commit it only when the owner says so.
- No supervision tick is scheduled. Schedule one (every 5 minutes) when a worker is dispatched.
- Local `main` was fast-forwarded to `e2098da` (it was 26 commits behind). Always `git fetch` before you read code.
- Upstream xebia/xms-factory #500, #501, #502, #503 are closed. Fix PR #504 is merged.

### Slice 2 design: base Correct (all decided by the owner, 2026-12-03)
- Pipeline per recording: Convert → Transcribe → Correct → `Done`. Correct runs by itself after Transcribe.
- Correct has two parts. Base correction is in this slice. Context correction (known-mistake registry, vault notes by tag/category/type, owner feedback, confirmed fixes kept for later) is a later separate stage. Its input is the base-corrected transcript. Its output is a separate artifact. Open: does it run per recording or per group?
- Summary and profile processing move to groups of recordings (see "Profile feature" below). Not in this slice.
- Claude token: a per-tenant profile setting (tenant = GitHub user), stored encrypted like the Speech key. Settings page shows the last 4 characters and "expires about <saved date + 1 year>". The worker passes it as `CLAUDE_CODE_OAUTH_TOKEN` to that job's `claude` process only.
- Model: a per-tenant setting, default `haiku`. Validate with `^[a-z0-9][a-z0-9.-]{0,63}$`. Validate the token format too.
- Prompt: fixed in code, ported word for word from the CLI (`_TRANSCRIPT_CORRECTION_PROMPT`, `/mnt/d/vibecode/transcription/src/transcribe_tool/summarizer.py`). It becomes editable when the profile base-layer question is decided. The CLI has no request text for `claude -p` and `temperature` has no CLI flag: the port must add a request text.
- Artifacts: `transcript.corrected.txt` (written last) and `transcript.corrections.json` (`[{line, before, after}]`). Fingerprint: raw transcript hash + model + prompt version + chunk size and split rule.
- Per-chunk resume: required by the owner. Store finished chunks in a fingerprint-keyed resume-state artifact. Test: fail at chunk 2, rerun, chunk 1 makes no call.
- States: add `Correcting`, `BlockedAuth`, `BlockedQuota`. `PipelineRunner` needs a typed blocked outcome before its catch-all to `Failed`. No token → `BlockedAuth` before the process starts. Usage limit → `BlockedQuota`, the job is released with a "not before" time of 1 hour and resumes by itself. Retry accepts the blocked states.
- Saving a token queues all `BlockedAuth` recordings and all `Done` recordings with no corrected transcript (slice 1 recordings get their correction this way).
- Recording page: "Download corrected transcript" plus a read-only change list (line, before, after), rendered with `textContent`. "No corrections" when empty. "Corrected with gaps" plus the skipped lines when halving gave up. Artifact endpoint keeps a fixed allow-list of names. `status.js` handles the new states and shows the raw download whenever the raw artifact exists.
- Port from Squirrel only the generic parts: `IClaudeCli`, `ProcessClaudeCli` and its tests, auth/quota detection, and a new generic JSON result parser. Not the summary/tag logic and not the 60,000-character cut. `RunAsync` gets an environment map.
- Child process environment: a fixed list plus the tenant token only. Per-run `HOME` and `CLAUDE_CONFIG_DIR`. Squirrel's `ProcessClaudeCli` passes `HOME` and all `CLAUDE_CODE_*`/`ANTHROPIC_*` variables, so a tenant without a token would run on the host's Claude login.
- Patch rules beyond the CLI: reject a patch that empties a line or grows it far beyond the original. Cap the halving depth and record skipped lines.
- Errors: reason codes through `PipelineFailure`, never raw CLI output. Classify auth and quota by exit status first, because meeting text can contain the marker words.
- Lease: renew per chunk (`IJobQueue.Renew` exists). Per-call timeout.
- Startup check for the `claude` CLI and its pinned version, like `FfmpegCheck`.
- Decrypt (option A now): a per-tenant Data Protection purpose, for example `CreateProtector("Tatl.ClaudeToken.v1", tenant)`, for the new token and for the existing Speech key, with a one-time migration or re-save. Option B (Host can only encrypt, Worker holds the private key) only when Host and Worker run as different OS users. That depends on Open 6.
- Tests: workers use a fake `IClaudeCli`. PR proof: uploaded screenshots of the settings page and the recording page from the test server with a fake CLI.
- Live tests: group `Backend=Claude`. Add `Backend!=Claude` to the `factory verify` filter in `factory.toml` and to `dotnet test` in `.github/workflows/ci.yml` (it runs on `pull_request` with no filter today). The live group runs only when `TATL_LIVE_CLAUDE=1` and reports a visible skip otherwise. Local token file outside the repo: `~/.config/tatl/claude.env`. CI: `.github/workflows/claude-live.yml`, `workflow_dispatch` only, using a GitHub Environment secret limited to `main`. The owner creates the environment and secret. If GitHub refuses the branch limit, fall back to `workflow_dispatch` only. The live test pins how the Claude CLI reports truncated output, checks argument acceptance, auth, valid patches and unchanged speaker labels, and uploads the change list as a CI artifact.
- Docs task in the plan: update the `DESIGN.md` state machine, the tag section, and the decrypt decision. Approving the plan approves that edit.
- Planned shape: one feature, about 8 tasks plus an audit: port the CLI runner, token store, settings endpoints and page, new states and runner outcome, Correct step, recording page, live test workflow, DESIGN.md update.

### Adversarial review (fable), checked against `e2098da`
Blockers that hold: (1) a worker branch can add an `on: push` workflow that reads repo secrets, and `approval = "bypass_when_green"` merges worker code to `main` with no human; (2) workers run `claude --dangerously-skip-permissions` as the owner's OS user and can read local files; (3) the Squirrel env passthrough (above); (4) the runner has no blocked path. All fixes are in the design above. Already fixed on `main`: key ring encrypted with a certificate (#42), lease `Renew`/`Release`, column-scoped metadata writes, reason codes.

### Pending owner questions
- Upstream isolation: the owner wants workers as a separate OS user. xebia/xms-factory epic #534 (ACA sandboxes) already covers isolation for remote runs but keeps local slots "exactly as today". Choose: wait for #534 and use `--executor aca`, or file a smaller upstream issue for a local pool with a separate OS user that refers to #534. Strip all Tatl details from anything posted upstream.

### Profile feature (interview in progress, nothing written to DESIGN.md)
Decided: transcription stays per recording. Recordings are grouped when you share a later one with "related to"; the group exists at the processing step. You start the profile step by hand with "Process" on the group's task page. Prompts combine in layers: base, profile, reusable add-ons, run nuance. One group can have many outputs. The prompt sets each recording's role (no role field). Stage shape (one pass or three stages) depends on the profile. Skip consent/GDPR for TI profiles.
Open: is the sharable version a rewrite of a finished output or an add-on in a new run (asked, no answer); does each profile set the rule for a material question (proposed, not confirmed); how add-ons combine and in which order; can you edit the base layer; where profiles are stored (database per tenant or vault); how the share screen picks the recording for "related to".

### Holds, waivers and operating lessons
- #29 proof waived by the owner (smoke test moved to audit #18, closed). #57 used captured curl output and #60, #61, #62 used test output as proof (Chief of Staff calls for internal changes).
- Local `factory verify` skips `Backend=Postgres` and `Backend=Ffmpeg`. Worktrees have no ffmpeg; that test runs only in CI.
- Owner rules: after wave 3, start at most 2 new tasks at a time. Restart only the light status watcher. Check CI by hand, without background waits.
- Never post the private repo name, the user name, or Tatl details to xebia/xms-factory.
- Never close a pane that holds the owner's unsent text. Never relaunch while a pane is live; send fixes with `herdr pane send-text`.
- Never trust a "ready" verdict with no CI checks. Merge one PR at a time with a filtered shepherd plan; have the next worker rebase when files overlap.
- On WSL, SSH commit signing times out: local merges need `git -c commit.gpgsign=false`. Memory pressure has killed background waits.
- Workers never handle the Speech key or the Claude token, and never write either to a file.

---

## Goal & success criteria

**Original ask (summary of the owner's words, 2026-12-02):**
> Build self-hosted software in the spirit of Squirrel. A PWA on Android to share a recording to. It uploads the recording and saves it as "to process", with editable metadata (time stamp from the file name, attendees). It queues transcription when the upload is done. Use the identity to call Azure AI Foundry transcription, with ffmpeg to WAV. Make it a state machine to save extra work. Then an "improve transcription" step that a tag (for example the customer "vertimart") can steer with context from an Obsidian vault. Then a summary step, as the current tool does, to expand later with the vault and agentic actions. It asks clarifying questions, and the task page shows only those questions. The end result is a cleaned transcript and a summary Markdown file to copy to the vault or download. Sign-in with GitHub like Squirrel. Multi-tenancy, with instructions and settings tied to the GitHub user, and the AI Foundry identity connected there.

**Success criteria for v1 (proposed, not confirmed by the owner):**
- [ ] Share an audio file from Android to the installed PWA. The upload survives a lost connection.
- [ ] Edit recorded-at (parsed from the file name), title, attendees and tags.
- [ ] The worker runs Convert → Transcribe → Correct → Summarize without a manual step.
- [ ] A failed or rerun job skips steps whose artifacts are still valid.
- [ ] The task page shows the clarification questions. Answers go into the final summary.
- [ ] Download or copy `transcript.md` and `summary.md`.
- [ ] GitHub login. Data, prompts, tags and the Azure connection are per GitHub user.

**Out of scope now:** live recording in the PWA, voice-based speaker ID, team tenants, agentic actions on the vault.

---

## Current state

- **Repo:** https://github.com/droosma/tatl (private), branch `main`.
- **Code:** slice 1 and its hardening (#38, audit #50) are complete. The end-to-end smoke run is pending the operator. The Host has GitHub login, tus upload, recording list and edit API, per-user Speech key, a PWA with a task page, and a raw transcript download. The Worker runs Convert then Transcribe through `PipelineRunner`.
- **Step names:** `convert` and `transcribe`. **Artifact names:** `original.<ext>`, `audio.wav`, `transcript.raw.txt`.
- **Smoke runbook** (owner):
  1. Follow `README.md`: `.env`, `docker compose up -d`, a Data Protection PFX, `Storage__DataRoot`, GitHub OAuth app with the tunnel callback URL. Set `Auth__AllowedUsers=github:<your numeric id>`.
  2. Start the host once (it migrates in Development), then the worker. Both need the same PFX and data root.
  3. Open the tunnel (`devtunnel host -p 5023 --allow-anonymous`). The fake login does not work through it. Sign in with GitHub.
  4. In Settings, save the Speech endpoint and key.
  5. Share an audio file from Android to Tatl. Check the upload resumes after you switch the network off and on.
  6. Check the recording reaches `Done` and `transcript.raw.txt` downloads.
  7. Check a failure: remove the key and retry. The task page shows `speech-not-configured` or `speech-auth` with the Settings link. Fix it and Retry.
  8. Check the database dump holds no readable Speech key or cookie key.
  Report any reason `internal`: the worker log has the detail.
- **Not done in slice 1:** Correct, Summarize, questions, tags and the vault. A real-phone and real-Azure smoke run needs the owner's key and ffmpeg. The tests cover it with a fake HTTP handler and a fake process runner, plus the `Ffmpeg` and `Postgres` suites.
- **Files:**
  - `src/Tatl.Core`: records, ports and `PipelineRunner`. `src/Tatl.Adapters`: Postgres and disk. `src/Tatl.Pipeline`: steps. `src/Tatl.Host`, `src/Tatl.Worker`, `web/`.
  - `DESIGN.md`: the design draft, the pipeline state machine, options per open question.
  - `CLAUDE.md`: agent rules.
  - `factory.toml`, `.factory/`, `apm.yml`, `apm.lock.yaml`: xms-factory setup, copied from Squirrel's values.

---

## Decisions & rejected approaches

### Decisions made

- **Name:** Tatl.
- **Repo:** private, under `droosma`, like Squirrel.
- **Factory:** xms-factory with Claude Code workers, herdr launcher, `sonnet` model. Same settings as Squirrel.
- **WAV conversion stays** (owner, 2026-12-02).
- **LLM = Claude Code on the server**, as in Squirrel, with one token per tenant (owner, 2026-12-02). See `DESIGN.md`, "LLM provider".
- **Reuse Squirrel's Claude Code handler** (`ClaudeCodeHeadless`). This makes the worker .NET (owner, 2026-12-02).
- **Stack: .NET host and worker, port the pipeline to .NET** (owner, 2026-12-02).
- **Speech auth starts with option B, per-user key** (owner, 2026-12-02).
- **Upload: chunked with resume (tus)** (owner, 2026-12-02).
- **AI actions need owner approval and a danger check** before they run (owner, 2026-12-02). See `DESIGN.md`, "AI actions".

### Approaches tried and rejected

- None yet.

### Constraints known

- The pipeline must not lose the lessons in the CLI's `HANDOFF.md` (see `DESIGN.md`, "Prior art").
- Entra auth to Speech needs the custom `*.cognitiveservices.azure.com` endpoint (source: CLI `README.md`).
- Recordings are large. The sample file is about 80 MB.

---

## Open questions

See `DESIGN.md`, "Open questions". The ones that block code: stack, Azure identity for Speech.

---

## Proposed first slice

Not confirmed. A thin path through every layer, with the stack still to choose:

1. Host with GitHub login and allow-list (copy from Squirrel S1).
2. PWA with a file share target and a resumable upload.
3. Recording list and metadata form (file-name time stamp parser with tests for the two known patterns).
4. Worker with the state machine and artifact store. Steps Convert and Transcribe only, with key auth (option B) to start.
5. Task page with status and the raw transcript download.

Correction, summary, questions, tags and the vault follow in later slices.

---

## Environment & references

- **Current CLI:** `/mnt/d/vibecode/transcription` (`droosma/vibe-transcription`). Pipeline code in `src/transcribe_tool/`. Read its `HANDOFF.md`.
- **Pattern source:** `~/vibecode/squirrel` (`droosma/squirrel`). Read its `DESIGN.md` (D24–D28 hosts, D26 and D35 login, D54–D55 installer) and `factory.toml`.
- **Factory:** https://github.com/xebia/xms-factory. Start the Chief of Staff from a herdr pane: `claude --agent chief-of-staff`.

---

## User preferences observed

- Wants less manual work between the phone and the vault.
- Wants steps that can be tweaked (correction and summary prompts) and reruns that do not repeat expensive work.
- Wants clarification questions on a web page, not in a terminal.
