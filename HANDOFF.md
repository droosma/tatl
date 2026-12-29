# Handoff: Tatl — self-hosted meeting transcription and output

> **Last updated:** 2026-12-26
> **Iteration:** 1
> **Written by:** Claude Code

---

## Next action

Run the smoke runbook below with a real phone and a real Azure Speech key (issues #31 and #36). Check that Correct works with a real Claude token. Then resolve the open questions in `DESIGN.md` and design the group flow and context correction. Do a real install with the setup in the browser. For the Obsidian inbox: register the app at Microsoft (`deploy/proxmox/README.md`, "OneDrive") and run the test with the real Microsoft (see "Obsidian inbox" below).

---

## Goal & success criteria

**Original ask (summary of the owner's words, 2026-12-02):**
> Build self-hosted software in the spirit of Squirrel. A PWA on Android to share a recording to. It uploads the recording and saves it as "to process", with editable metadata (time stamp from the file name, attendees). It queues transcription when the upload is done. Use the identity to call Azure AI Foundry transcription, with ffmpeg to WAV. Make it a state machine to save extra work. Then an "improve transcription" step that a tag (for example the customer "vertimart") can steer with context from an Obsidian vault. Then a summary step, as the current tool does, to expand later with the vault and agentic actions. It asks clarifying questions, and the task page shows only those questions. The end result is a cleaned transcript and a summary Markdown file to copy to the vault or download. Sign-in with GitHub like Squirrel. Multi-tenancy, with instructions and settings tied to the GitHub user, and the AI Foundry identity connected there.

**Success criteria for v1 (proposed, not confirmed by the owner):**
- [ ] Share an audio file from Android to the installed PWA. The upload survives a lost connection.
- [ ] Edit recorded-at (parsed from the file name), title, attendees and tags.
- [ ] The worker runs Convert → Transcribe → Correct → Output without a manual step.
- [ ] A failed or rerun job skips steps whose artifacts are still valid.
- [ ] The task page shows the clarification questions. Answers go into the final output.
- [ ] Download or copy `transcript.md` and `output.md`.
- [ ] GitHub login. Data, prompts, tags and the Azure connection are per GitHub user.

**Out of scope now:** live recording in the PWA, voice-based speaker ID, team tenants, agentic actions on the vault.

---

## Current state

- **Repo:** https://github.com/droosma/tatl (public), branch `main`.
- **People and access (#567):** done in code. The people who may enter are in the table `users`; `Auth:AllowedUsers` only fills a table without active or blocked people, and a Tatl set up in the browser gets its first admin from the setup. An admin manages them on the Users page (`web/users.html`) and answers access requests in the profile menu, without a restart. A person without access has "Ask for access". The last active admin stays. Details: `DESIGN.md`, "Login". Audit (#578): the seed ignored the setting when an access request came first; fixed. No endpoint gives an admin the recordings of another person. Open: "Let in again" during a running Clear data is not refused (suggestion filed).
- **Output types:** done in code (2026-12-04). Prompt layers: base layer plus the owner's type text, joined by `OutputPrompts.Compose`. `AwaitingType` is the wait for a type (none chosen, or the type was deleted). A type in use before Writing cannot be deleted. Finished recordings keep their output and show `typeDeleted`. `outputOutdated` compares the hash of the stored `type.md` with the current type text. Details: `DESIGN.md`, "Pipeline as a state machine". The live Claude test (`Backend=Claude`) did not run in the audit: no token in that environment.
- **Slice 3 (Output):** done in code. The pipeline is Convert, Transcribe, Correct, Output, Finalize, then `Done` (owner, 2026-12-04). `AwaitingAnswers` is a pause between Output and Finalize. The running state of Output is `Writing`. The recording page shows the questions and then the output (download and copy). The output model is the `output` step setting, default `sonnet` (#230 audit; the worker setting `Pipeline:SummaryModel` no longer exists). This replaces for now the 2026-12-03 decision that the output moves to groups. The Correct step (slice 2) uses the per-user token and model. Missing or rejected token gives `BlockedAuth`. A usage limit gives `BlockedQuota` and the job is deferred one hour. The deploy scripts for a Proxmox LXC are in `deploy/proxmox/`. Live tests: see `README.md`, "Live Claude tests".
- **Setup in the browser (slice #808):** done in code and audited (#817). The guided install asks four questions and ends with a link. The browser asks the address and the proxy, GitHub, a check that the public address arrives, and the sign-in that makes the admin. `tatl-setup` in the container makes a new link or opens the setup again. An install with the five variables, and an install that exists, work as before. The tests use a fake GitHub and Docker containers; no run on a real Proxmox host with a real proxy and GitHub app is recorded. The audit ran a real host against a throwaway Postgres: the attacks before, during and after the setup were refused, and the key, the client secret and the ticket were in no log and no database dump. It added the WebSocket headers to the nginx examples; its other findings are filed as suggestions. Code: `src/Tatl.Host/Setup/`, `web/lib/setup-page.js`, `deploy/proxmox/`. Details: `DESIGN.md`, "Setup in the browser".
- **Deploy (#507, docs #512):** one pasted line installs Tatl on a Proxmox VE host: `bash -c "$(curl -fsSL https://raw.githubusercontent.com/droosma/tatl/main/deploy/proxmox/ct/tatl.sh)"`. The script downloads the newest signed release from the public repository, checks the checksum and the build provenance, and asks four questions; the rest is set up in the browser (#808). It never changes a container that exists: install on the host, update in the container (owner, 2026-12-26, #798). Releases up to v0.2.2 carry no signature bundle: `--skip-provenance` lets a download of such a tag go on without it, and an older release also installs from a local tarball with `--skip-provenance`. Owner decision of 2026-12-21: `DESIGN.md`, "Hosting and stack". Docs: `deploy/proxmox/README.md`. In the container, `update` installs the newest release with the same checks, a quiet wait and a backup, and switches back when the new release is not healthy. Nothing makes a snapshot (#797, #798).
- **Deploy audit (#513, PR #521):** the audit of the one-line install and update is complete. It checked: no host change before `Continue?`, no write to a container that is not Tatl's, no secret in arguments or output, checksum and provenance on every install and update path, and a cut-off script download runs nothing. The review findings of #514 to #517 and the PVE 9.3.1 output check are fixed in the same PR. No finding is open and no follow-up issue was needed. The details are in the PR description.
- **Web (look, #138 audit and One light):** the pages have the colors, controls, header and ground of One light (#618 to #621). Tokens and page components live in `web/app.css`, the shared controls in `web/css/parts.css`. Details: `DESIGN.md`, "Look and voice", "Built from One light". The component state color is `--state`/`--state-bg`, because `--tone` is now a token. `docs/design/components.css` is behind `app.css` and `build.py` fails on a missing icon (both before #618). `docs/design/tokens.css` and `components.css` copy the two blocks of `app.css` (`python3 docs/design/build.py`). Icons live in `web/icons` (SVG as in `docs/design/icons`, plus PNG). State texts live only in `stateView` and `reasonView` (`web/lib/status.js`). `formatWhen` is the one date format. All art is original. Do not add game quotes or Nintendo art.
- **The fairy of One light (#622 to #624):** `web/lib/light.js` is the one fairy of a page (`seat`, `act`, `hear`, `moment`). The sign-in and no access views have their own (`web/lib/gate.js`). The old fairy and the old look are removed (#661). A new seat is an empty `data-perch` element. The calls, the rule for a seat and the seats of each page: `DESIGN.md`, "Built from One light".
- **Recording pages (slice #637):** done in code and audited (#650). The two larger findings of the audit are fixed on main (#750, #764). While work runs the page shows a line of five steps, then one notice when the recording stands still. A finished recording starts with its text. Under 700 px each tab has its own bar at the bottom. Voices, questions and possible errors are answered one after the other, each with its own seat for the fairy. Code: `web/lib/recording-view.js` and `web/lib/recording/`. Details: `DESIGN.md`, "Output", "Clarification questions" and "Built from One light".
- **Home list (slice #627):** done in code. From 1024 px the work area opens the next recording by itself after the first load (not on a live update; Escape writes `open=none`). The Start card is a strip with the number that needs the owner. `BlockedQuota` is its own group `paused` and is not in that number. Rows, the phone header, the filter panel, the selection bar and the empty and failed list states are new. Details: `DESIGN.md`, "Home list filters" and "Home list date groups".
- **Other pages (slice #651):** built: the add page and drop frame, the upload label in the header, Settings with one section at a time, the Users page, the profile menu, the sign-in show and the no access view, and one form for dates, messages and errors. The slice audit (#663) is not done. Details: `DESIGN.md`, "Pipeline as a state machine" (adding files), "Settings page", "Login" and "Built from One light".
- **Home page views (#556):** `web/index.html` starts with `data-view="wait"`. `web/lib/gate.js` chooses the view: 401 gives the sign-in view, 403 of `/api/recordings` gives the no access view, anything else (also offline) the app. The styles are in `web/css/signin.css` (always the night look). A signed-in user's page shows with the first list answer. After 3 seconds without one, a waiting view shows the top bar with the files on this device; a dropped file is kept in the outbox and opens the sheet with the app. No request for recordings goes out before the session is known. The other pages still go to the login.
- **Add, install and offline (#158 audit):** the add page is `web/add.html`, one sheet for many files (#455). `AwaitingDetails` holds a recording until the owner presses Start in the add sheet, or Start all for many files (PATCH, then confirm). After 10 minutes the sweeper confirms it without details (`UploadSweeper.StaleAfter`). The page (`web/lib/upload.js`) and the service worker (`web/sw.js`) send details through one function, `sendMetadata` in `web/lib/sync.js`. `SHELL_FILES` in `web/sw.js` must list every page; `web/lib/sw-shell.test.js` checks it.
- **Live updates (#171 audit):** `GET /api/live` is a WebSocket (`src/Tatl.Host/TatlLive.cs`, `LiveHub`). It needs a signed-in, active user (`UserAccess`) and a same-origin `Origin`. One loop reads recording states each second and sends `{type:"state",id,state,step}` to the sockets of the same tenant only for changes after the first read. It closes a socket whose user lost access. The browser side is `web/lib/live.js` (`connectLive`: backoff, sleeps while the page is hidden). The home list and recording page poll as a fallback: `pollDelay` gives 30 s with an open socket and 5 s without. The step table is `RecordingSteps.Of` and the `step` column of `stateView` in `web/lib/status.js`; `LiveTests` keeps them equal. Sign-out posts a form, the page unloads and the browser closes the socket. The proxy (Nginx Proxy Manager) must have "Websockets Support" on for the live host. The audit could not reach the proxy; the CoS must confirm it.
- **Details and identity (#177 audit):** `GET /api/tags` and `GET /api/attendees` return `{tags:[{value,count,lastUsedAt}]}` and `{attendees:[...]}` for the signed-in tenant (`MapSuggestions` in `src/Tatl.Host/TatlRecordings.cs`). Tags are case-exact on the server, which rejects untrimmed or upper-case tags; attendees merge by case. The client matches this: `normalizeTag` (trim, lower-case) and `normalizeAttendee` (trim, collapse spaces) in `web/lib/chips.js`. One chip editor, `createChipEditor`/`formEditors` in `web/lib/chip-editor.js`, serves the add and recording pages. All five pages carry the same profile menu markup (picture, access requests and Users for an admin, Settings, Export and import, Sign out), started by `initProfileMenu`. No page has the old Settings link or Sign out button.
- **Code (slice 1):** slice 1 and its hardening (#38, audit #50) are complete. The end-to-end smoke run is pending the operator. The Host has GitHub login, tus upload, recording list and edit API, per-user Speech key, a PWA with a task page, and a raw transcript download. The Worker runs Convert then Transcribe through `PipelineRunner`.
- **Speaker naming (#237 audit):** done in code. Details: `DESIGN.md`, "Pipeline as a state machine". Order: convert, transcribe, correct, speakers, output, finalize. `Speakers.Pick` in Core is the one excerpt picker (worker and Host). The Host makes no Claude call. The carousel (`web/lib/speakers.js`) has its own small `nav` helper; `questions.js` has `slideState` with a different shape. Not merged: the two differ in shape and merging gains little. The step fingerprint includes `speakers.ask.json`, so Ask Claude again after a reopen is not skipped as valid (review M1). The live proposal test (`Speakers_step_reply_parses`, `Backend=Claude`) did not run in the audit: `TATL_LIVE_CLAUDE` is not set here.
- **Joined recordings (#421, slice #490):** done in code. The owner selects recordings in the home list and presses Join (`POST /api/recordings/join`). The relation is in the table `recording_joins`, the new recording holds `join.json`, and the Speakers step takes names from the parts by time overlap. The parts are hidden in the list, and deleting the joined recording un-joins them. Details: `DESIGN.md`, "Pipeline as a state machine", "Joined recordings". Audit (#498): no large finding. The real join run (two recordings to `Done` with names from the parts) did not run: the environment had no ffmpeg, Speech key or Claude token.
- **Obsidian inbox (slice #818):** done in code. Settings, Connections has a OneDrive card (device code sign-in, permission `Files.ReadWrite.AppFolder` and `offline_access`, folder of the inbox). A finished recording of a person who connected OneDrive has **Save to OneDrive**, which puts one note with properties in the inbox. Without `OneDrive:ClientId` neither shows. A release takes the id from the repository variable `ONEDRIVE_CLIENT_ID`. Code: `TatlOneDrive`, `OneDriveClient`, `InboxNote`, `web/lib/settings-onedrive.js`, `web/lib/recording/inbox.js`. The tests use a fake Microsoft (`FakeMicrosoft`); no run against the real Microsoft is recorded. The slice audit (#827) is done: the note name is kept out of the spans; three suggestions are filed (undocumented overwrite protection of the small upload, a second note after a lost answer, tags and names that Obsidian does not accept). Details: `DESIGN.md`, "Obsidian inbox". The test with the real Microsoft must show:
  1. The sign-in with a code works for a personal account, asks only for the app folder and offline access, and the card shows the account name.
  2. The first save makes `Apps/Tatl` and one note; a second press and a press on another device keep one note.
  3. A note changed in Obsidian stays, and Save again makes a second file. A file that Tatl did not write stays when a note has its name.
  4. A save right after a save, with no change, does not say that the earlier note changed (the eTag stays the same).
  5. A renamed, moved or deleted note gives a new note, also after a move out of the folder of Tatl.
  6. A chosen folder works; after a move of `Tatl` or of that folder into the vault, the card shows the place and notes arrive.
  7. The note opens in Obsidian with valid properties, for a title with quotes, `:`, `#` and an emoji.
  8. The sign-in still works after more than one hour and after a restart. After access is removed at Microsoft, the card asks to sign in again.
- **Export and import (slice #799):** done in code. A person takes all their own data as one zip (`GET /api/export`) and adds such a zip to this or another Tatl (`/api/import/upload`, `/api/import`). The import only adds. The keys are not in the file. The pages: the profile menu line **Export and import** and the section `data` of Settings. Code: `ExportFormat`, `TatlExport`, `TatlImport`, `PostgresImport`, `web/lib/settings-data.js`. The slice audit (#807) is done; its open findings are filed as suggestions. Details: `DESIGN.md`, "Export and import".
- **Update from the app (slice #924):** done in code. An admin updates in Settings, Version (`GET` and `POST /api/update`, `TatlUpdate`, `web/lib/settings-version.js`). The web host leaves an empty file in `/var/lib/tatl/requests`, and the root service `tatl-requests` runs `update`. A Tatl from an earlier release needs `update` in the container once. Details: `deploy/proxmox/README.md`, "Update and rollback".
- **Step names:** `convert`, `transcribe`, `correct`, `speakers`, `output` and `finalize`. Steps with settings (model, enabled): `correct`, `speakers`, `output`, from `PipelineStepCatalog`. `TranscriptChain` picks the newest transcript: named, corrected, raw (#230 audit). **Artifact names:** `original.<ext>`, `audio.wav`, `transcript.raw.txt`, `correct.state.json`, `transcript.corrections.json`, `transcript.corrected.txt`, `transcript.named.txt`, `output.state.json`, `output.draft.md`, `answers.json`, `output.md`. Legacy names `summary.draft.md` and `summary.md` are still read. The download name is `<date> - <title> - <type>.md`. An output type has an optional status line, shown as `writingLine` in state `Writing` (#222). The rename audit is #223: `git grep -i summar` lists only the allowed leftovers.
- **Smoke runbook** (owner):
  1. Follow `README.md`: `.env`, `docker compose up -d`, a Data Protection PFX, `Storage__DataRoot`, GitHub OAuth app with the tunnel callback URL. Before the first start, set `Auth__AllowedUsers=github:<your numeric id>`: that person becomes the first admin.
  2. Start the host once (it migrates in Development), then the worker. Both need the same PFX and data root.
  3. Open the tunnel (`devtunnel host -p 5023 --allow-anonymous`). The fake login does not work through it. Sign in with GitHub.
  4. In Settings, save the Speech endpoint and key.
  5. Share an audio file from Android to Tatl. Check the upload resumes after you switch the network off and on.
  6. Check the recording reaches `Done` and `transcript.raw.txt` downloads.
  7. Check a failure: remove the key and retry. The recording page shows `speech-not-configured` or `speech-auth` with the Settings link. Fix it and Retry.
  8. Check the database dump holds no readable Speech key or cookie key.
  Report any reason `internal`: the worker log has the detail.
- **Not done:** tag context from the vault (how Tatl reads the vault is open). A real-phone and real-Azure smoke run needs the owner's key and ffmpeg. The tests cover it with a fake HTTP handler and a fake process runner, plus the `Ffmpeg` and `Postgres` suites.
- **Files:**
  - `src/Tatl.Core`: records, ports and `PipelineRunner`. `src/Tatl.Adapters`: Postgres and disk. `src/Tatl.Pipeline`: steps. `src/Tatl.Host`, `src/Tatl.Worker`, `web/`.
  - `DESIGN.md`: the design draft, the pipeline state machine, options per open question.
  - `CLAUDE.md`: agent rules.
  - `factory.toml`, `.factory/`, `apm.yml`, `apm.lock.yaml`: xms-factory setup, copied from Squirrel's values.

---

## Decisions & rejected approaches

### Decisions made

- **Name:** Tatl.
- **Repo:** public, under `droosma`, like Squirrel. It was private at the start; the one-line install (#507) needs it public, so release assets download without a login.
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

Correction, output, questions, tags and the vault follow in later slices.

---

## Environment & references

- **Current CLI:** `/mnt/d/vibecode/transcription` (`droosma/vibe-transcription`). Pipeline code in `src/transcribe_tool/`. Read its `HANDOFF.md`.
- **Pattern source:** `~/vibecode/squirrel` (`droosma/squirrel`). Read its `DESIGN.md` (D24–D28 hosts, D26 and D35 login, D54–D55 installer) and `factory.toml`.
- **Factory:** https://github.com/xebia/xms-factory. Start the Chief of Staff from a herdr pane: `claude --agent chief-of-staff`.

---

## User preferences observed

- Wants less manual work between the phone and the vault.
- Wants steps that can be tweaked (correction and output prompts) and reruns that do not repeat expensive work.
- Wants clarification questions on a web page, not in a terminal.
